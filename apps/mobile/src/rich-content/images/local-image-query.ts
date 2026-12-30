import { localImageRequest } from "@openducktor/frontend-core/queries/local-image-request";
import type { RunnerId } from "@openducktor/contracts";
import type { ClientConnection } from "@openducktor/frontend-core/connection/client-connection";
import {
  type Base64Resource,
  base64ResourceFileQueryOptions,
  type ResourceFiles,
} from "@/platform/resource-files";
import { keepAspectRatio } from "./image-aspect-ratio";

export const localImageRecyclingKey = (runnerId: RunnerId, path: string): string =>
  `local-image:${runnerId}:${path}`;

/**
 * Reads a host image file via `localImageRead` and writes the bytes straight to a device cache
 * file so raw base64 never stays in JavaScript memory. When the host returns natural pixel
 * dimensions, they are cached in `keepAspectRatio` before native image decoding begins.
 */
export const localImageResourceQueryOptions = (
  files: ResourceFiles,
  host: ClientConnection["host"],
  runnerId: RunnerId,
  path: string,
) => {
  const recyclingKey = localImageRecyclingKey(runnerId, path);
  const key = ["local-image", runnerId, path];
  return base64ResourceFileQueryOptions(
    files,
    key,
    async (signal): Promise<Base64Resource> => {
      const result = await host.client.localImageRead(localImageRequest(host, runnerId, path));
      signal.throwIfAborted();
      if (result.width !== undefined && result.height !== undefined) {
        keepAspectRatio(recyclingKey, result.width / result.height);
      }
      return { base64: result.bytesBase64, mediaType: result.mediaType };
    },
    { localFile: { runnerId, path } },
  );
};
