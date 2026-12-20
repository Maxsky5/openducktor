import {
  type AgentToolImage,
  type AgentToolResultContent,
  LOCAL_IMAGE_MEDIA_TYPES,
} from "@openducktor/contracts";

const MAX_TOOL_RESULT_IMAGES = 8;
const MAX_TOOL_RESULT_IMAGE_BYTES = 10 * 1024 * 1024;
const MAX_TOOL_RESULT_TOTAL_IMAGE_BYTES = 16 * 1024 * 1024;

const RASTER_IMAGE_MIMES = new Set<string>(LOCAL_IMAGE_MEDIA_TYPES);
const DATA_URL_PREFIX = /^data:[^,]*,/i;
const DATA_URI_MIME_PREFIX = /^data:([^;,\s]+);/i;
const SAVED_BROWSER_SCREENSHOT_MARKER = "Saved to file://";
const SAVED_BROWSER_SCREENSHOT_PATTERN = /Saved to (file:\/\/\S+?\.png)\./g;

export const isRasterToolImageMime = (mimeType: string): boolean =>
  RASTER_IMAGE_MIMES.has(mimeType.trim().toLowerCase());

/** Extracts the lowercase raster image MIME type from a `data:` URI, or null if not a raster image. */
export const extractRasterDataUriMime = (uri: string | undefined): string | null => {
  if (!uri) return null;
  const mime = DATA_URI_MIME_PREFIX.exec(uri)?.[1]?.trim().toLowerCase();
  return mime && isRasterToolImageMime(mime) ? mime : null;
};

/** Extracts `file://…png` URLs named by `odt_browser_*` screenshot output text. */
export const extractSavedBrowserScreenshotUrls = (text: string | null | undefined): string[] => {
  if (!text || !text.includes(SAVED_BROWSER_SCREENSHOT_MARKER)) return [];
  const urls: string[] = [];
  for (const match of text.matchAll(SAVED_BROWSER_SCREENSHOT_PATTERN)) {
    const url = match[1];
    if (url) urls.push(url);
  }
  return urls;
};

export const hasSavedBrowserScreenshotPath = (text: string | null | undefined): boolean =>
  extractSavedBrowserScreenshotUrls(text).length > 0;

const decodedBase64ByteLength = (base64: string): number => {
  let length = base64.length;
  let padding = 0;
  while (length > 0 && base64.charCodeAt(length - 1) === 0x3d) {
    length -= 1;
    padding += 1;
  }
  return Math.max(0, Math.floor((base64.length * 3) / 4) - padding);
};

export type BuildToolResultImageContentInput = {
  readonly text: string | null;
  readonly images: readonly AgentToolImage[];
  readonly isBrowserTool?: boolean | undefined;
};

/**
 * Converts raster image blocks returned by a tool call into bounded `AgentToolResultContent`
 * entries. Non-raster MIME types (such as SVG or HTML) are dropped so active markup cannot render
 * inline. Images above the byte or count guardrails keep an explicit `unavailableReason`.
 * File-backed `odt_browser_*` screenshots (`Saved to file://….png.`) skip inline base64 duplication.
 */
export const buildToolResultImageContent = ({
  text,
  images,
  isBrowserTool = false,
}: BuildToolResultImageContentInput): AgentToolResultContent[] | undefined => {
  if (images.length === 0 || (isBrowserTool && hasSavedBrowserScreenshotPath(text))) {
    return undefined;
  }

  const entries: AgentToolResultContent[] = [];
  let totalBytes = 0;
  let imageIndex = 0;

  for (const image of images) {
    const mime = image.mimeType.trim().toLowerCase();
    if (!RASTER_IMAGE_MIMES.has(mime)) continue;
    const dataBase64 = image.dataBase64.trim().replace(DATA_URL_PREFIX, "");
    if (dataBase64.length === 0) continue;

    imageIndex += 1;
    const name = `Image ${imageIndex}`;
    if (imageIndex > MAX_TOOL_RESULT_IMAGES) {
      entries.push({
        kind: "file",
        file: {
          mime,
          name,
          unavailableReason: `Only the first ${MAX_TOOL_RESULT_IMAGES} images from one tool call are shown inline.`,
        },
      });
      break;
    }

    const byteLength = decodedBase64ByteLength(dataBase64);
    if (byteLength > MAX_TOOL_RESULT_IMAGE_BYTES) {
      entries.push({
        kind: "file",
        file: {
          mime,
          name,
          unavailableReason: `Image exceeds the ${MAX_TOOL_RESULT_IMAGE_BYTES / (1024 * 1024)} MB inline preview limit.`,
        },
      });
      continue;
    }
    if (totalBytes + byteLength > MAX_TOOL_RESULT_TOTAL_IMAGE_BYTES) {
      entries.push({
        kind: "file",
        file: {
          mime,
          name,
          unavailableReason: `Tool call images exceed the ${MAX_TOOL_RESULT_TOTAL_IMAGE_BYTES / (1024 * 1024)} MB inline preview limit.`,
        },
      });
      continue;
    }

    totalBytes += byteLength;
    entries.push({
      kind: "file",
      file: {
        downloadUri: `data:${mime};base64,${dataBase64}`,
        mime,
        name,
      },
    });
  }

  if (entries.length === 0) return undefined;
  return [
    ...(text !== null && text.length > 0 ? [{ kind: "text" as const, text }] : []),
    ...entries,
  ];
};
