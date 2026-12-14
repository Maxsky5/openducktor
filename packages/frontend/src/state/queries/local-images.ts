import type { LocalImageReadResult, RunnerId } from "@openducktor/contracts";
import { type QueryKey, queryOptions } from "@tanstack/react-query";
import { connectionHost } from "@openducktor/frontend-core/connection/client-connection";
import {
  SKIPPED_QUERY_KEY_SEGMENT,
  skippedQueryOptions,
} from "@openducktor/frontend-core/queries/skipped-query";

const localImageQueryKeys = {
  image: (runnerId: RunnerId, path: string, revision?: string) =>
    revision
      ? (["local-image", runnerId, path, revision] as const)
      : (["local-image", runnerId, path] as const),
  skipped: ["local-image", SKIPPED_QUERY_KEY_SEGMENT] as const,
};

/**
 * An image file of a runner, such as an agent screenshot that a reply or a browser card shows.
 * The bytes stay only while a view shows them. A null runner reads nothing.
 */
export const localImageQueryOptions = (
  runnerId: RunnerId | null,
  path: string,
  revision?: string,
) =>
  runnerId === null
    ? skippedQueryOptions<LocalImageReadResult, QueryKey>({
        queryKey: localImageQueryKeys.skipped,
        staleTime: Infinity,
      })
    : // A plain key type lets a view swap these options for the skipped options.
      queryOptions<LocalImageReadResult, Error, LocalImageReadResult, QueryKey>({
        queryKey: localImageQueryKeys.image(runnerId, path, revision),
        queryFn: ({ client }) => connectionHost(client).localImageRead({ runnerId, path }),
        staleTime: Infinity,
        gcTime: 0,
      });

const localImageDataUrlCache = new WeakMap<object, string>();

/** The data URL of a read image, cached per result object to avoid rebuilding multi-MB strings. */
export const localImageDataUrl = (image: { mediaType: string; bytesBase64: string }): string => {
  const cached = localImageDataUrlCache.get(image);
  if (cached !== undefined) return cached;
  const dataUrl = `data:${image.mediaType};base64,${image.bytesBase64}`;
  localImageDataUrlCache.set(image, dataUrl);
  return dataUrl;
};
