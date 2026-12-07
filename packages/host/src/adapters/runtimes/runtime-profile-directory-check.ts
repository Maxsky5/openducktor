import { stat } from "node:fs/promises";
import { Effect } from "effect";
import type { DirectoryCheck } from "../../ports/runtime-profile-launch-port";
import { HostOperationError, isPathNotFoundError } from "../../effect/host-errors";

export const createRuntimeProfileDirectoryCheck = (): DirectoryCheck => (directoryPath) =>
  Effect.tryPromise({
    try: async () => {
      try {
        const info = await stat(directoryPath);
        return { exists: true, isDirectory: info.isDirectory() };
      } catch (cause) {
        if (isPathNotFoundError(cause)) {
          return { exists: false, isDirectory: false };
        }
        throw cause;
      }
    },
    catch: (cause) =>
      new HostOperationError({
        operation: "runtimeProfiles.checkLoginFolder",
        message: `Cannot check login folder "${directoryPath}".`,
        cause,
      }),
  });
