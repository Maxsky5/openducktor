import { Effect } from "effect";
import { canonicalPathsEqual } from "../../domain/path-comparison";
import { HostOperationError, HostValidationError } from "../../effect/host-errors";
import type { MachineGitPort } from "../../ports/git-port";
import type { FilesystemPort } from "../../ports/filesystem-port";
import type { MachineWorktreeFilePort } from "../../ports/worktree-file-port";
import { validateWorktreePathSegments } from "./git-service-inputs";
export type RemoveWorktreeAndFilesystemPathInput = {
  force: boolean;
  managedWorktreeBasePath: string;
  missingOutsideManagedRootPathPolicy: "fail" | "skip";
  repoPath: string;
  worktreePath: string;
  onGitRemoved?: () => void;
};
export type RemoveWorktreeAndFilesystemPathDependencies = {
  gitPort: Pick<MachineGitPort, "isRegisteredWorktree" | "removeWorktree">;
  filesystem: Pick<FilesystemPort, "exists">;
  worktreeFiles: Pick<
    MachineWorktreeFilePort,
    "pathIsWithinRoot" | "removePathIfPresent" | "resolvePathWithinRoot" | "resolveWorktreePath"
  >;
};
const inspectFilesystemCleanup = (
  { filesystem, worktreeFiles }: RemoveWorktreeAndFilesystemPathDependencies,
  input: Pick<RemoveWorktreeAndFilesystemPathInput, "managedWorktreeBasePath">,
  effectiveWorktreePath: string,
) =>
  Effect.gen(function* () {
    const managedBase = input.managedWorktreeBasePath;
    const [targetExists, resolvedPath] = yield* Effect.all([
      filesystem.exists(effectiveWorktreePath),
      worktreeFiles.resolvePathWithinRoot(managedBase, effectiveWorktreePath),
    ]);
    return { ...resolvedPath, managedBasePath: managedBase, targetExists };
  });
const cleanupRefused = (effectiveWorktreePath: string, cause?: unknown): HostValidationError =>
  new HostValidationError({
    message: `Refusing worktree cleanup outside managed roots for ${effectiveWorktreePath}`,
    cause,
  });
const cleanupIdentityChanged = (effectiveWorktreePath: string): HostValidationError =>
  new HostValidationError({
    message: `Refusing worktree cleanup because its filesystem identity changed for ${effectiveWorktreePath}`,
  });
const canonicalPathPlatform = process.platform === "win32" ? "windows" : "posix";
const isStableManagedCleanupPath = (
  initial: { canonicalPath: string; cleanupPath: string; kind: "descendant" | "outside" },
  current: {
    canonicalPath: string;
    cleanupPath: string;
    kind: "descendant" | "outside";
    targetExists: boolean;
  },
) =>
  initial.kind === "descendant" &&
  current.kind === "descendant" &&
  canonicalPathsEqual(current.cleanupPath, initial.cleanupPath, canonicalPathPlatform) &&
  (!current.targetExists ||
    canonicalPathsEqual(current.canonicalPath, initial.canonicalPath, canonicalPathPlatform));

/**
 * Reads the rest of an incomplete worktree removal: an existing folder that Git no longer lists and
 * that is no other checkout. On Windows, a process that holds a file can keep the folder after Git
 * drops the worktree. Returns null when the folder is not such a rest.
 */
export const readWorktreeLeftover = (
  {
    gitPort,
    worktreeFiles,
  }: {
    gitPort: Pick<MachineGitPort, "canonicalizePath" | "isRegisteredWorktree">;
    worktreeFiles: Pick<MachineWorktreeFilePort, "countLeftoverFiles">;
  },
  repoPath: string,
  directory: string,
) =>
  Effect.gen(function* () {
    const fileCount = yield* worktreeFiles.countLeftoverFiles(directory);
    if (fileCount === null) return null;
    const canonicalPath = yield* gitPort.canonicalizePath(directory);
    return (yield* gitPort.isRegisteredWorktree(repoPath, canonicalPath)) ? null : { fileCount };
  });

const cleanupIncompleteMessage = (
  worktreePath: string,
  cleanupPath: string,
  error: { message: string },
): string => {
  const base = `git worktree removal left filesystem path cleanup incomplete for ${worktreePath} (canonical cleanup path: ${cleanupPath})`;
  const detail = error.message.trim();
  return detail ? `${base}: ${detail}` : base;
};

export const removeWorktreeAndFilesystemPath = (
  dependencies: RemoveWorktreeAndFilesystemPathDependencies,
  input: RemoveWorktreeAndFilesystemPathInput,
) =>
  Effect.gen(function* () {
    const { gitPort, worktreeFiles } = dependencies;
    const { repoPath, worktreePath, force } = input;
    yield* validateWorktreePathSegments(worktreePath);
    const effectiveWorktreePath = worktreeFiles.resolveWorktreePath(repoPath, worktreePath);
    if (yield* worktreeFiles.pathIsWithinRoot(effectiveWorktreePath, repoPath)) {
      return yield* Effect.fail(
        new HostValidationError({
          message: "worktree path cannot be the repository root",
        }),
      );
    }
    const initialCleanup = yield* inspectFilesystemCleanup(
      dependencies,
      input,
      effectiveWorktreePath,
    );
    if (
      yield* worktreeFiles.pathIsWithinRoot(effectiveWorktreePath, initialCleanup.managedBasePath)
    ) {
      return yield* Effect.fail(cleanupRefused(effectiveWorktreePath));
    }
    if (initialCleanup.isSymlink) {
      return yield* Effect.fail(cleanupRefused(effectiveWorktreePath));
    }
    const isExistingOutside = initialCleanup.kind === "outside" && initialCleanup.targetExists;
    const wasRegistered =
      initialCleanup.targetExists &&
      (isExistingOutside || !force) &&
      (yield* gitPort.isRegisteredWorktree(repoPath, initialCleanup.canonicalPath));
    if (isExistingOutside && !wasRegistered) {
      return yield* Effect.fail(cleanupRefused(effectiveWorktreePath));
    }
    const gitWorktreePath = isExistingOutside ? initialCleanup.canonicalPath : worktreePath;
    const removalResult = yield* Effect.result(
      gitPort.removeWorktree(repoPath, gitWorktreePath, force),
    );
    // Git checks for uncommitted files before it drops a worktree. Without force, only a worktree
    // that Git drops in this removal passed that check, so only then can the cleanup finish.
    if (removalResult._tag === "Failure" && !force && !wasRegistered) {
      return yield* Effect.fail(removalResult.failure);
    }
    if (removalResult._tag === "Success") input.onGitRemoved?.();
    const currentCleanup = yield* inspectFilesystemCleanup(
      dependencies,
      input,
      effectiveWorktreePath,
    );
    const cleanupIdentityIsStable = isStableManagedCleanupPath(initialCleanup, currentCleanup);
    const missingOutsideCleanup =
      !currentCleanup.targetExists &&
      (initialCleanup.kind === "outside" || currentCleanup.kind === "outside");
    if (
      removalResult._tag === "Success" &&
      initialCleanup.kind === "outside" &&
      !currentCleanup.targetExists
    ) {
      return true;
    }
    if (removalResult._tag === "Failure") {
      const registered = yield* gitPort.isRegisteredWorktree(
        repoPath,
        initialCleanup.canonicalPath,
      );
      if (registered) {
        return yield* Effect.fail(removalResult.failure);
      }
      if (input.missingOutsideManagedRootPathPolicy === "skip" && missingOutsideCleanup) {
        return false;
      }
      if (initialCleanup.kind === "outside") {
        return yield* Effect.fail(
          initialCleanup.targetExists
            ? cleanupRefused(effectiveWorktreePath, removalResult.failure)
            : removalResult.failure,
        );
      }
      if (!cleanupIdentityIsStable) {
        return yield* Effect.fail(removalResult.failure);
      }
    }
    if (!cleanupIdentityIsStable) {
      if (input.missingOutsideManagedRootPathPolicy === "skip" && missingOutsideCleanup) {
        return removalResult._tag === "Success";
      }
      return yield* Effect.fail(
        initialCleanup.kind === "outside" || currentCleanup.kind === "outside"
          ? cleanupRefused(effectiveWorktreePath)
          : cleanupIdentityChanged(effectiveWorktreePath),
      );
    }
    yield* worktreeFiles.removePathIfPresent(currentCleanup.cleanupPath).pipe(
      Effect.mapError(
        (error) =>
          new HostOperationError({
            operation: "git.remove_worktree.cleanup_path",
            message: cleanupIncompleteMessage(worktreePath, currentCleanup.cleanupPath, error),
            cause: error,
            details: {
              canonicalPath: currentCleanup.canonicalPath,
              cleanupPath: currentCleanup.cleanupPath,
              worktreePath,
            },
          }),
      ),
    );
    return removalResult._tag === "Success" || currentCleanup.targetExists;
  });
