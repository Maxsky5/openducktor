import { isAbsolutePath, normalizePathSeparators } from "@openducktor/path-support";
import type {
  FILESYSTEM_OPERATIONS,
  REPOSITORY_FILE_OPERATIONS,
  WORKTREE_FILE_OPERATIONS,
} from "@openducktor/contracts/runner-link";
import { Effect } from "effect";
import type { OperationHandlers } from "../runner-link-operations";
import type { FilesystemPort } from "../../../ports/filesystem-port";
import type { MachineRepositoryFilesPort } from "../../../ports/repository-files-port";
import type { WorktreeFilePort } from "../../../ports/worktree-file-port";

/** Runs the `worktreeFiles.*` operations with the worktree file port of the runner. */
export const createWorktreeFileOperationHandlers = (
  worktreeFiles: WorktreeFilePort,
): OperationHandlers<typeof WORKTREE_FILE_OPERATIONS> => ({
  "worktreeFiles.resolveWorktreeRemovalPath": ({ path }) =>
    worktreeFiles.resolveWorktreeRemovalPath(path),
});

/**
 * Runs the `repositoryFiles.*` operations with the repository files port of the runner. Each file
 * operation uses the canonical root that `repositoryFiles.openCheckout` gave the server.
 */
export const createRepositoryFileOperationHandlers = (
  repositoryFiles: MachineRepositoryFilesPort,
): OperationHandlers<typeof REPOSITORY_FILE_OPERATIONS> => ({
  "repositoryFiles.openCheckout": ({ repoPath }) =>
    repositoryFiles.openCheckout(repoPath).pipe(Effect.map(({ root }) => ({ root }))),
  "repositoryFiles.readFile": ({ root, relativePath }) =>
    repositoryFiles.checkoutAt(root).readFile(relativePath),
  "repositoryFiles.listFiles": ({ root, relativeDirectory, suffix }) =>
    repositoryFiles.checkoutAt(root).listFiles(relativeDirectory, suffix),
  "repositoryFiles.publishFile": ({ root, relativePath, expectedRevision, text }) =>
    repositoryFiles.checkoutAt(root).publishFile({ relativePath, expectedRevision, text }),
  "repositoryFiles.removeFile": ({ root, relativePath, expectedRevision }) =>
    repositoryFiles.checkoutAt(root).removeFile({ relativePath, expectedRevision }),
});

/** Runs the `filesystem.*` operations with the filesystem port of the runner. */
export const createFilesystemOperationHandlers = (
  filesystem: FilesystemPort,
): OperationHandlers<typeof FILESYSTEM_OPERATIONS> => ({
  // A path names an entry of the working directory: a path that leaves it, also through a link,
  // names nothing.
  "filesystem.sessionEntry": ({ workingDirectory, path }) =>
    Effect.gen(function* () {
      const root = yield* filesystem.canonicalize(workingDirectory);
      const candidate = isAbsolutePath(path) ? path : filesystem.join(root, path);
      if (!(yield* filesystem.exists(candidate))) return null;
      const resolved = yield* filesystem.canonicalize(candidate);
      const entryPath = normalizePathSeparators(filesystem.relative(root, resolved));
      if (
        entryPath === "" ||
        entryPath === ".." ||
        entryPath.startsWith("../") ||
        isAbsolutePath(entryPath)
      )
        return null;
      const stats = yield* filesystem.stat(resolved);
      return { path: entryPath, directory: stats.isDirectory };
    }),
  "filesystem.canonicalize": ({ path }) => filesystem.canonicalize(path),
  "filesystem.exists": ({ path }) => filesystem.exists(path),
  "filesystem.stat": ({ path, ...options }) => filesystem.stat(path, options),
});
