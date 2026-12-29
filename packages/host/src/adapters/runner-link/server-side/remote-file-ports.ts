import { Effect } from "effect";
import { posix, win32 } from "node:path";
import { repositoryFileRevisionOf } from "../../filesystem/repository-files-adapter";
import type { FilesystemPort } from "../../../ports/filesystem-port";
import {
  RepositoryFileConflictError,
  RepositoryFileError,
  type CheckoutFiles,
  type RepositoryFilesPort,
} from "../../../ports/repository-files-port";
import { HostPathAccessError, keepOr } from "../../../effect/host-errors";
import type { RunnerPort } from "../../../ports/runner-port";
import type { WorktreeFilePort } from "../../../ports/worktree-file-port";
import { runnerCaller } from "../link-caller";

// The machine file ports of the server. Each method that reads or changes the disk calls an
// operation of the runner. The methods that only compute path text or a content revision stay on
// the server, because they read no file.

export const createRemoteWorktreeFilePort = (runner: RunnerPort): WorktreeFilePort => {
  const operation = runnerCaller(runner, []);
  return {
    resolveWorktreeRemovalPath: (path) =>
      operation("worktreeFiles.resolveWorktreeRemovalPath", { path }),
  };
};

const repositoryFileError = (relativePath: string) =>
  keepOr(
    RepositoryFileError,
    (failure) =>
      new RepositoryFileError({
        path: relativePath,
        message: failure.message,
        nextAction: "Check that the runner of the workspace runs, then try again.",
        cause: failure,
      }),
  );

const saveError = (relativePath: string) =>
  keepOr(RepositoryFileConflictError, repositoryFileError(relativePath));

export const createRemoteRepositoryFilesPort = (runner: RunnerPort): RepositoryFilesPort => {
  const checkoutFiles = (root: string): CheckoutFiles => ({
    root,
    readFile: (relativePath) =>
      runner
        .invoke("repositoryFiles.readFile", { root, relativePath })
        .pipe(Effect.mapError(repositoryFileError(relativePath))),
    listFiles: (relativeDirectory, suffix) =>
      runner
        .invoke("repositoryFiles.listFiles", { root, relativeDirectory, suffix })
        .pipe(Effect.mapError(repositoryFileError(relativeDirectory))),
    publishFile: ({ relativePath, expectedRevision, text }) =>
      runner
        .invoke("repositoryFiles.publishFile", { root, relativePath, expectedRevision, text })
        .pipe(Effect.mapError(saveError(relativePath))),
    removeFile: ({ relativePath, expectedRevision }) =>
      runner
        .invoke("repositoryFiles.removeFile", { root, relativePath, expectedRevision })
        .pipe(Effect.asVoid, Effect.mapError(saveError(relativePath))),
  });
  return {
    openCheckout: (repoPath) =>
      runner.invoke("repositoryFiles.openCheckout", { repoPath }).pipe(
        Effect.mapError(repositoryFileError(".")),
        Effect.map(({ root }) => checkoutFiles(root)),
      ),
    revisionOf: (text) => repositoryFileRevisionOf(new TextEncoder().encode(text)),
  };
};

// A canonical checkout root uses the runner's path syntax, independent of the server OS.
const runnerPath = (root = "") =>
  !posix.isAbsolute(root) && win32.isAbsolute(root) ? win32 : posix;

/** The filesystem checks of the server. Each one is one runner operation. */
export const createRemoteFilesystemPort = (
  runner: RunnerPort,
): Pick<FilesystemPort, "canonicalize" | "exists" | "stat" | "join" | "relative"> &
  Pick<
    import("../../../application/session-directory/session-message-parts").SessionMessagePartsDependencies,
    "findEntry"
  > => ({
  findEntry: (workingDirectory, path) =>
    runnerCaller(runner, [])("filesystem.sessionEntry", { workingDirectory, path }),
  canonicalize: (path) => runnerCaller(runner, [])("filesystem.canonicalize", { path }),
  // A failed existence check is a path that the port cannot read.
  exists: (path) =>
    runner.invoke("filesystem.exists", { path }).pipe(
      Effect.mapError(
        keepOr(
          HostPathAccessError,
          (failure) =>
            new HostPathAccessError({
              operation: "filesystem.exists",
              path,
              message: failure.message,
              cause: failure,
            }),
        ),
      ),
    ),
  stat: (path, options) => runnerCaller(runner, [])("filesystem.stat", { path, ...options }),
  join: (...parts) => runnerPath(parts[0]).join(...parts),
  relative: (from, to) => runnerPath(from).relative(from, to),
});
