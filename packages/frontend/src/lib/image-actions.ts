import { basenameForPath } from "@openducktor/path-support";

const EXTENSION_BY_MIME = new Map<string, string>([
  ["image/png", "png"],
  ["image/jpeg", "jpg"],
  ["image/gif", "gif"],
  ["image/webp", "webp"],
]);

const DATA_URL_HEADER = /^data:([^;,]+)?(?:;charset=[^;,]+)?(;base64)?,/i;

/**
 * Decodes a data URL directly into a Blob so copying an inline image does not depend on `fetch`
 * permissions or CSP `connect-src` rules.
 */
const dataUrlToBlob = (dataUrl: string): Blob | null => {
  const match = DATA_URL_HEADER.exec(dataUrl);
  if (!match) return null;
  const mediaType = match[1]?.toLowerCase() ?? "application/octet-stream";
  const isBase64 = Boolean(match[2]);
  const payload = dataUrl.slice(match[0].length);
  if (!isBase64) {
    return new Blob([decodeURIComponent(payload)], { type: mediaType });
  }
  const binary = atob(payload);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }
  return new Blob([bytes], { type: mediaType });
};

const readBlobAsDataUrl = (blob: Blob): Promise<string> =>
  new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (reader.result && !(reader.result instanceof ArrayBuffer)) resolve(reader.result);
      else reject(new Error("Could not encode image blob as data URL."));
    };
    reader.onerror = () => reject(new Error("Could not read image blob."));
    reader.readAsDataURL(blob);
  });

/**
 * Converts a non-PNG image Blob to PNG using a canvas because Chromium and WebKit clipboards
 * reliably accept `image/png` while often rejecting JPEG or WebP.
 */
const convertImageBlobToPng = async (blob: Blob): Promise<Blob> => {
  if (blob.type === "image/png") {
    return blob;
  }
  try {
    const dataUrl = await readBlobAsDataUrl(blob);
    const image = await new Promise<HTMLImageElement>((resolve, reject) => {
      const element = new Image();
      element.onload = () => resolve(element);
      element.onerror = () => reject(new Error("Could not decode image for PNG conversion."));
      element.src = dataUrl;
    });
    const width = image.naturalWidth || image.width;
    const height = image.naturalHeight || image.height;
    if (width <= 0 || height <= 0) return blob;
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext("2d");
    if (!context) return blob;
    context.drawImage(image, 0, 0);
    const converted = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob((result) => resolve(result), "image/png"),
    );
    return converted ?? blob;
  } catch {
    return blob;
  }
};

/** Loads an image source into a Blob suitable for `ClipboardItem`. */
export const resolveImageClipboardBlob = async (src: string): Promise<Blob> => {
  const blob = src.startsWith("data:")
    ? dataUrlToBlob(src)
    : await fetch(src).then(async (response) => {
        if (!response.ok) {
          throw new Error(`Could not fetch image (${response.status}).`);
        }
        return response.blob();
      });
  if (!blob) {
    throw new Error("Unsupported image data URL.");
  }
  return convertImageBlobToPng(blob);
};

const mimeFromDataUrl = (src: string): string | undefined => {
  const match = DATA_URL_HEADER.exec(src);
  return match?.[1]?.toLowerCase();
};

/**
 * True when an `<a download>` element can save `src` directly without browser navigation.
 * Browsers ignore `download` on cross-origin `http(s):` URLs, navigating the tab instead.
 */
export const isDirectDownloadUrl = (src: string): boolean => {
  if (src.startsWith("data:") || src.startsWith("blob:")) return true;
  const baseHref = globalThis.location?.href;
  const pageOrigin = globalThis.location?.origin;
  if (!baseHref || !pageOrigin || pageOrigin === "null") return false;
  try {
    return new URL(src, baseHref).origin === pageOrigin;
  } catch {
    return false;
  }
};

/** Fetches a cross-origin media URL into a temporary `blob:` URL so downloading never navigates away. */
export const downloadCrossOriginMedia = async (src: string, filename: string): Promise<void> => {
  const response = await fetch(src);
  if (!response.ok) {
    throw new Error(`Could not fetch media (${response.status}).`);
  }
  const blob = await response.blob();
  const objectUrl = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = objectUrl;
  link.download = filename;
  link.click();
  globalThis.setTimeout(() => URL.revokeObjectURL(objectUrl), 0);
};

/** Derives a clean filename for downloading a previewed image or video. */
export const suggestMediaDownloadName = (item: {
  downloadName?: string | undefined;
  filePath?: string | undefined;
  title?: string | undefined;
  alt?: string | undefined;
  mediaType?: string | undefined;
  src: string;
}): string => {
  const explicit = item.downloadName?.trim();
  if (explicit) return explicit;
  if (item.filePath) {
    const base = basenameForPath(item.filePath).trim();
    if (base) return base;
  }
  const mime = item.mediaType?.toLowerCase() ?? mimeFromDataUrl(item.src);
  const ext = (mime ? EXTENSION_BY_MIME.get(mime) : undefined) ?? "png";
  const rawLabel = (item.title ?? item.alt ?? "image")
    .trim()
    .replace(/[^a-zA-Z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64);
  const stem = rawLabel || "image";
  if (/\.[a-z0-9]{2,5}$/i.test(stem)) return stem;
  return `${stem}.${ext}`;
};
