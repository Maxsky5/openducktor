import {
  type CachedImageOwner,
  onCachedImageEvicted,
  onCachedImageOwnerEvicted,
} from "@openducktor/frontend-core/queries/image-cache-budget";
import type { QueryClient, QueryKey } from "@tanstack/react-query";

/** Max pixel height for downscaled strip and filmstrip thumbnails (~2.5x the 144px strip height). */
const THUMBNAIL_MAX_HEIGHT_PX = 360;

const DOWNSCALABLE_MEDIA_TYPES = new Set(["image/png", "image/jpeg", "image/webp"]);

const objectUrlByOwner = new WeakMap<CachedImageOwner, string>();
const blobByOwner = new WeakMap<CachedImageOwner, Blob>();
const decodePromiseByOwner = new WeakMap<CachedImageOwner, Promise<void>>();
const thumbnailUrlByOwner = new WeakMap<CachedImageOwner, string>();
const thumbnailPromiseByOwner = new WeakMap<CachedImageOwner, Promise<string | undefined>>();
const boundClientsByOwner = new WeakMap<CachedImageOwner, WeakSet<QueryClient>>();
const retainersByUrl = new Map<string, number>();
const pendingRevokes = new Set<string>();

const revokeObjectUrlWhenReleased = (url: string): void => {
  if ((retainersByUrl.get(url) ?? 0) > 0) {
    pendingRevokes.add(url);
    return;
  }
  URL.revokeObjectURL(url);
};

/**
 * Keeps a cached `blob:` URL alive until the returned release callback runs, so open modal
 * galleries that snapshot URLs stay readable if the underlying query refreshes or evicts.
 */
export const retainCachedImageUrl = (url: string): (() => void) => {
  if (!url.startsWith("blob:")) return () => {};
  retainersByUrl.set(url, (retainersByUrl.get(url) ?? 0) + 1);
  let released = false;
  return () => {
    if (released) return;
    released = true;
    const remaining = (retainersByUrl.get(url) ?? 0) - 1;
    if (remaining > 0) {
      retainersByUrl.set(url, remaining);
      return;
    }
    retainersByUrl.delete(url);
    if (pendingRevokes.delete(url)) {
      URL.revokeObjectURL(url);
    }
  };
};

export type ImageUrlEvictionBinding = {
  client: QueryClient;
  queryKey?: QueryKey | undefined;
};

/** Decodes a base64 payload into raw bytes inside a Blob without building giant DOM `data:` URIs. */
export const base64ToBlob = (mediaType: string, base64: string): Blob => {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }
  return new Blob([bytes], { type: mediaType });
};

/**
 * Pre-decodes a `blob:` image so its first paint in a strip, Markdown block, panel preview, or
 * lightbox renders from the browser's decoded image cache without a blank flash.
 */
export const warmDecodedImage = (url: string): Promise<void> => {
  if (!globalThis.Image) return Promise.resolve();
  const probe = new globalThis.Image();
  probe.decoding = "sync";
  probe.src = url;
  return probe.decode ? probe.decode().catch(() => {}) : Promise.resolve();
};

const encodeThumbnailBlob = async (canvas: OffscreenCanvas): Promise<Blob | null> => {
  try {
    return await canvas.convertToBlob({ type: "image/webp", quality: 0.85 });
  } catch {
    try {
      return await canvas.convertToBlob({ type: "image/png" });
    } catch {
      return null;
    }
  }
};

const buildThumbnailUrl = async (
  owner: CachedImageOwner,
  mediaType: string,
  height: number | undefined,
): Promise<string | undefined> => {
  if (!DOWNSCALABLE_MEDIA_TYPES.has(mediaType)) return undefined;
  if (height === undefined || height <= THUMBNAIL_MAX_HEIGHT_PX) return undefined;
  if (!globalThis.createImageBitmap || !globalThis.OffscreenCanvas) {
    return undefined;
  }
  const blob = blobByOwner.get(owner);
  if (!blob) return undefined;

  let bitmap: ImageBitmap | null = null;
  try {
    bitmap = await globalThis.createImageBitmap(blob, {
      resizeHeight: THUMBNAIL_MAX_HEIGHT_PX,
      resizeQuality: "medium",
    });
    if (bitmap.width <= 0 || bitmap.height <= 0) return undefined;
    const canvas = new globalThis.OffscreenCanvas(bitmap.width, bitmap.height);
    const context = canvas.getContext("2d");
    if (!context) return undefined;
    context.drawImage(bitmap, 0, 0);
    const thumbBlob = await encodeThumbnailBlob(canvas);
    if (!thumbBlob) return undefined;
    // If the owning query was evicted while downscaling ran, discard the thumbnail immediately.
    if (!objectUrlByOwner.has(owner)) return undefined;
    // Revoked together with `objectUrlByOwner` via the owner's QueryCache eviction callback.
    // react-doctor-disable-next-line react-doctor/no-create-object-url-without-revoke
    const thumbUrl = URL.createObjectURL(thumbBlob);
    thumbnailUrlByOwner.set(owner, thumbUrl);
    await warmDecodedImage(thumbUrl);
    return thumbUrl;
  } catch {
    return undefined;
  } finally {
    bitmap?.close();
  }
};

/**
 * Returns the cached downscaled thumbnail `blob:` URL for a large local raster image when one has
 * been prepared, or `undefined` when the full-resolution URL should be rendered directly.
 */
export const getCachedThumbnailImageUrl = (owner: CachedImageOwner): string | undefined =>
  thumbnailUrlByOwner.get(owner);

/**
 * Returns a stable `blob:` object URL for a cached base64 image payload. The URL is created once
 * per result object, reused across thumbnails, Markdown, lightbox, filmstrip, and panel previews,
 * and revoked automatically when its TanStack Query entry is evicted or replaced.
 */
export const getCachedBase64ImageUrl = (
  owner: CachedImageOwner,
  mediaType: string,
  base64: string,
  eviction?: ImageUrlEvictionBinding,
): string => {
  let url = objectUrlByOwner.get(owner);
  if (url === undefined) {
    const blob = base64ToBlob(mediaType, base64);
    // Revoked via `onCachedImageEvicted` when the owning QueryCache entry leaves cache.
    // react-doctor-disable-next-line react-doctor/no-create-object-url-without-revoke
    url = URL.createObjectURL(blob);
    blobByOwner.set(owner, blob);
    objectUrlByOwner.set(owner, url);
    decodePromiseByOwner.set(owner, warmDecodedImage(url));
  }
  if (eviction) {
    let clients = boundClientsByOwner.get(owner);
    if (!clients) {
      clients = new WeakSet();
      boundClientsByOwner.set(owner, clients);
    }
    if (!clients.has(eviction.client)) {
      clients.add(eviction.client);
      const boundUrl = url;
      const boundClients = clients;
      const boundClient = eviction.client;
      const revoke = () => {
        boundClients.delete(boundClient);
        if (objectUrlByOwner.get(owner) === boundUrl) {
          objectUrlByOwner.delete(owner);
          blobByOwner.delete(owner);
          decodePromiseByOwner.delete(owner);
          revokeObjectUrlWhenReleased(boundUrl);
          const thumbUrl = thumbnailUrlByOwner.get(owner);
          if (thumbUrl !== undefined) {
            thumbnailUrlByOwner.delete(owner);
            revokeObjectUrlWhenReleased(thumbUrl);
          }
          thumbnailPromiseByOwner.delete(owner);
        }
      };
      if (eviction.queryKey) {
        onCachedImageEvicted(eviction.client, eviction.queryKey, revoke, owner);
      } else {
        onCachedImageOwnerEvicted(eviction.client, owner, revoke);
      }
    }
  }
  return url;
};

/**
 * Creates the shared `blob:` URL, pre-decodes it off the paint path, and prepares a downscaled
 * thumbnail URL for large raster images so strips and filmstrips stay within Chromium's GPU
 * decode cache while lightboxes keep full resolution.
 */
export const warmCachedBase64Image = async (
  owner: CachedImageOwner,
  mediaType: string,
  base64: string,
  options?: {
    height?: number | undefined;
    eviction?: ImageUrlEvictionBinding | undefined;
  },
): Promise<string> => {
  const fullUrl = getCachedBase64ImageUrl(owner, mediaType, base64, options?.eviction);
  let thumbPromise = thumbnailPromiseByOwner.get(owner);
  if (thumbPromise === undefined) {
    thumbPromise = buildThumbnailUrl(owner, mediaType, options?.height);
    thumbnailPromiseByOwner.set(owner, thumbPromise);
  }
  await Promise.all([decodePromiseByOwner.get(owner) ?? Promise.resolve(), thumbPromise]);
  return fullUrl;
};
