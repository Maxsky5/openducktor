import "@openducktor/frontend-core/queries/query-meta";
import type { LocalImageReadResult, RunnerId } from "@openducktor/contracts";
import { connectionHost } from "@openducktor/frontend-core/connection/client-connection";
import { recordCachedImageBytes } from "@openducktor/frontend-core/queries/image-cache-budget";
import {
  SKIPPED_QUERY_KEY_SEGMENT,
  skippedQueryOptions,
} from "@openducktor/frontend-core/queries/skipped-query";
import { type QueryClient, type QueryKey, queryOptions } from "@tanstack/react-query";
import {
  getCachedBase64ImageUrl,
  getCachedThumbnailImageUrl,
  warmCachedBase64Image,
} from "@/lib/image-object-url";

export type LocalImageDimensions = { readonly width: number; readonly height: number };

const MAX_KNOWN_DIMENSIONS = 512;
const knownDimensionsByPath = new Map<string, LocalImageDimensions>();

/** Remembers natural pixel dimensions of a local host image path to stabilize future placeholders. */
const rememberLocalImageDimensions = (path: string, width?: number, height?: number): void => {
  if (!width || !height || width <= 0 || height <= 0) return;
  if (knownDimensionsByPath.has(path)) {
    knownDimensionsByPath.delete(path);
  } else if (knownDimensionsByPath.size >= MAX_KNOWN_DIMENSIONS) {
    const oldest = knownDimensionsByPath.keys().next().value;
    if (oldest !== undefined) knownDimensionsByPath.delete(oldest);
  }
  knownDimensionsByPath.set(path, { width, height });
};

/** Last known natural pixel dimensions for a local host image path, if seen in this session. */
export const getKnownLocalImageDimensions = (path: string): LocalImageDimensions | undefined =>
  knownDimensionsByPath.get(path);

export const localImageQueryKeys = {
  image: (runnerId: RunnerId, path: string) => ["local-image", runnerId, path] as const,
  skipped: ["local-image", SKIPPED_QUERY_KEY_SEGMENT] as const,
};

/**
 * An image file of a runner, such as an agent screenshot that a reply, tool strip, or browser card
 * shows. Entries stay cached across session switches and scrolling under the shared 64 MiB inactive
 * LRU budget, and workspace refreshes invalidate entries under an edited directory.
 */
export const localImageQueryOptions = (runnerId: RunnerId | null, path: string) => {
  if (runnerId === null) {
    return skippedQueryOptions<LocalImageReadResult, QueryKey>({
      queryKey: localImageQueryKeys.skipped,
      staleTime: Infinity,
    });
  }
  const queryKey = localImageQueryKeys.image(runnerId, path);
  // A plain key type lets a view swap these options for the skipped options.
  return queryOptions<LocalImageReadResult, Error, LocalImageReadResult, QueryKey>({
    queryKey,
    // The signal aborts when the last user of the image leaves, so a closed chat cancels its reads.
    queryFn: async ({ client, signal }) => {
      const result = await connectionHost(client).localImageRead({ runnerId, path }, { signal });
      const existing = client.getQueryData<LocalImageReadResult>(queryKey);
      if (
        existing &&
        existing.mediaType === result.mediaType &&
        existing.bytesBase64 === result.bytesBase64 &&
        existing.width === result.width &&
        existing.height === result.height
      ) {
        return existing;
      }
      rememberLocalImageDimensions(path, result.width, result.height);
      recordCachedImageBytes(client, queryKey, Math.ceil((result.bytesBase64.length * 3) / 4));
      // Warm the decoded blob URL and downscaled strip thumbnail before settling so first paint
      // has zero blank-frame flicker and thumbnails stay lightweight in the GPU decode cache.
      await warmCachedBase64Image(result, result.mediaType, result.bytesBase64, {
        height: result.height,
        eviction: { client, queryKey },
      });
      return result;
    },
    // `queryFn` already returns `existing` when unchanged; keeping object identity preserves the
    // warmed blob and thumbnail URLs registered for `result`.
    structuralSharing: false,
    staleTime: Infinity,
    retryOnMount: false,
    meta: { localFile: { runnerId, path } },
  });
};

/**
 * Returns the shared `blob:` URL of a read local image, reusing one decoded URL across thumbnails,
 * Markdown blocks, lightbox slides, and filmstrips and revoking it when evicted from `QueryCache`.
 */
export const localImageUrl = (
  image: { mediaType: string; bytesBase64: string },
  eviction?: { client: QueryClient; runnerId: RunnerId; path: string },
): string =>
  getCachedBase64ImageUrl(
    image,
    image.mediaType,
    image.bytesBase64,
    eviction
      ? {
          client: eviction.client,
          queryKey: localImageQueryKeys.image(eviction.runnerId, eviction.path),
        }
      : undefined,
  );

/**
 * Returns the cached downscaled thumbnail `blob:` URL for a large local image when available, so
 * compact strips and filmstrips avoid uploading multi-megapixel textures while lightboxes stay sharp.
 */
export const localImageThumbnailUrl = (image: {
  mediaType: string;
  bytesBase64: string;
}): string | undefined => getCachedThumbnailImageUrl(image);
