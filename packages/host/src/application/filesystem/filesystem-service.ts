import {
  type DirectoryListing,
  directoryListingSchema,
  type FilesystemListDirectoryInput,
} from "@openducktor/contracts";
import { normalizeUserPathInput, resolveNormalizedUserPath } from "@openducktor/path-support";
import { Data, Effect, Result } from "effect";
import { hasNestedNodeErrorCode, type HostOperationErrorAggregate } from "../../effect/host-errors";
import type { FilesystemPort } from "../../ports/filesystem-port";
export class FilesystemListDirectoryError extends Data.TaggedError("FilesystemListDirectoryError")<{
  readonly message: string;
  readonly cause?: unknown | undefined;
}> {}
export type FilesystemService = {
  /** Return the canonical path, or null when a recorded directory no longer exists. */
  resolvePath(path: string): Effect.Effect<string | null, HostOperationErrorAggregate>;
  listDirectory(
    input?: FilesystemListDirectoryInput,
  ): Effect.Effect<DirectoryListing, FilesystemListDirectoryError>;
};
const resolveHome = (filesystem: FilesystemPort): string => {
  const home = filesystem.homeDirectory();
  if (home) {
    return home;
  }
  throw new FilesystemListDirectoryError({ message: "Unable to resolve the user home directory." });
};
const resolveUserPath = (filesystem: FilesystemPort, rawPath: string): string => {
  const normalizedPath = normalizeUserPathInput(rawPath);
  if (!normalizedPath) {
    throw new FilesystemListDirectoryError({ message: "Path is empty; provide a valid path" });
  }
  return resolveNormalizedUserPath(normalizedPath, {
    resolveHomeDir: () => resolveHome(filesystem),
    joinHomePath: (homeDir, relativePath) => filesystem.join(homeDir, relativePath),
  });
};
const resolveRequestedPath = (filesystem: FilesystemPort, rawPath: string | undefined): string => {
  if (rawPath !== undefined) {
    return resolveUserPath(filesystem, rawPath);
  }
  return resolveHome(filesystem);
};
const canonicalizeDirectoryEffect = (
  filesystem: FilesystemPort,
  requestedPath: string,
): Effect.Effect<string, FilesystemListDirectoryError> =>
  Effect.gen(function* () {
    const currentPath = yield* filesystem.canonicalize(requestedPath).pipe(
      Effect.mapError((error) => {
        if (hasNestedNodeErrorCode(error, "ENOENT")) {
          return new FilesystemListDirectoryError({
            message: `Directory does not exist: ${requestedPath}`,
            cause: error,
          });
        }
        return new FilesystemListDirectoryError({
          message: `Failed to read directory '${requestedPath}': ${String(error)}`,
          cause: error,
        });
      }),
    );
    const metadata = yield* filesystem.stat(currentPath).pipe(
      Effect.mapError(
        (error) =>
          new FilesystemListDirectoryError({
            message: `Failed to read directory '${currentPath}': ${String(error)}`,
            cause: error,
          }),
      ),
    );
    if (!metadata.isDirectory) {
      return yield* Effect.fail(
        new FilesystemListDirectoryError({ message: `Path is not a directory: ${currentPath}` }),
      );
    }
    return currentPath;
  });
const pathExistsEffect = (filesystem: FilesystemPort, inputPath: string) =>
  filesystem.exists(inputPath).pipe(
    Effect.mapError(
      (error) =>
        new FilesystemListDirectoryError({
          message: `Failed to inspect '${inputPath}': ${error.message}`,
          cause: error,
        }),
    ),
  );
const readDirectoryEntriesEffect = (
  filesystem: FilesystemPort,
  currentPath: string,
  includeFiles: boolean,
) =>
  Effect.gen(function* () {
    const entries = yield* filesystem.readDirectory(currentPath).pipe(
      Effect.mapError(
        (error) =>
          new FilesystemListDirectoryError({
            message: `Failed to read directory '${currentPath}': ${String(error)}`,
            cause: error,
          }),
      ),
    );
    const visibleEntries = [];
    for (const entry of entries) {
      const metadataResult = yield* Effect.result(filesystem.stat(entry.path));
      if (Result.isFailure(metadataResult)) {
        if (hasNestedNodeErrorCode(metadataResult.failure, "ENOENT")) {
          continue;
        }
        return yield* Effect.fail(
          new FilesystemListDirectoryError({
            message: `Failed to read directory '${currentPath}': ${String(metadataResult.failure)}`,
            cause: metadataResult.failure,
          }),
        );
      }
      const metadata = metadataResult.success;
      if (!metadata.isDirectory && !includeFiles) {
        continue;
      }
      visibleEntries.push({
        name: entry.name,
        path: entry.path,
        isDirectory: metadata.isDirectory,
        isGitRepo: metadata.isDirectory
          ? yield* pathExistsEffect(filesystem, filesystem.join(entry.path, ".git"))
          : false,
      });
    }
    visibleEntries.sort((left, right) => {
      if (left.isDirectory !== right.isDirectory) return left.isDirectory ? -1 : 1;
      const insensitive = left.name.toLowerCase().localeCompare(right.name.toLowerCase());
      return insensitive === 0 ? left.name.localeCompare(right.name) : insensitive;
    });
    return visibleEntries;
  });
export const createFilesystemService = (filesystem: FilesystemPort): FilesystemService => ({
  resolvePath(path) {
    return filesystem
      .canonicalize(path)
      .pipe(
        Effect.catchTag("HostOperationError", (error) =>
          hasNestedNodeErrorCode(error, "ENOENT") || hasNestedNodeErrorCode(error, "ENOTDIR")
            ? Effect.succeed(null)
            : Effect.fail(error),
        ),
      );
  },
  listDirectory(input) {
    return Effect.gen(function* () {
      const requestedPath = yield* Effect.try({
        try: () => resolveRequestedPath(filesystem, input?.path),
        catch: (error) =>
          error instanceof FilesystemListDirectoryError
            ? error
            : new FilesystemListDirectoryError({ message: String(error), cause: error }),
      });
      const currentPath = yield* canonicalizeDirectoryEffect(filesystem, requestedPath);
      const home = filesystem.homeDirectory();
      const homePath = home
        ? yield* filesystem.canonicalize(home).pipe(
            Effect.mapError(
              (error) =>
                new FilesystemListDirectoryError({
                  message: `Failed to resolve home directory '${home}': ${String(error)}`,
                  cause: error,
                }),
            ),
          )
        : null;
      const listing = {
        currentPath,
        currentPathIsGitRepo: yield* pathExistsEffect(
          filesystem,
          filesystem.join(currentPath, ".git"),
        ),
        parentPath: filesystem.parent(currentPath),
        homePath,
        entries: yield* readDirectoryEntriesEffect(
          filesystem,
          currentPath,
          input?.includeFiles === true,
        ),
      };
      return directoryListingSchema.parse(listing);
    });
  },
});
