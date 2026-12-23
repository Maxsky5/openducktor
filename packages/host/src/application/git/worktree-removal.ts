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
type RemovalPathPorts = Pick<
  RemoveWorktreeAndFilesystemPathDependencies,
  "filesystem" | "worktreeFiles"
>;
type RemovalTarget = Pick<
  RemoveWorktreeAndFilesystemPathInput,
  "managedWorktreeBasePath" | "repoPath" | "worktreePath"
>;
const inspectFilesystemCleanup = (
  { filesystem, worktreeFiles }: RemovalPathPorts,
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
const cleanupIdentityChanged = (
  effectiveWorktreePath: string,
  cause?: unknown,
): HostValidationError =>
  new HostValidationError({
    message: `Refusing worktree cleanup because its filesystem identity changed for ${effectiveWorktreePath}`,
    cause,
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
 * Resolves the path of a removal. Refuses the repository root, the managed base and its parents, and
 * a symbolic link.
 */
const inspectRemovalTarget = (dependencies: RemovalPathPorts, input: RemovalTarget) =>
  Effect.gen(function* () {
    const { worktreeFiles } = dependencies;
    const { repoPath, worktreePath } = input;
    yield* validateWorktreePathSegments(worktreePath);
    const effectiveWorktreePath = worktreeFiles.resolveWorktreePath(repoPath, worktreePath);
    if (yield* worktreeFiles.pathIsWithinRoot(effectiveWorktreePath, repoPath)) {
      return yield* Effect.fail(
        new HostValidationError({
          message: "worktree path cannot be the repository root",
        }),
      );
    }
    const cleanup = yield* inspectFilesystemCleanup(dependencies, input, effectiveWorktreePath);
    if (
      cleanup.isSymlink ||
      (yield* worktreeFiles.pathIsWithinRoot(effectiveWorktreePath, cleanup.managedBasePath))
    ) {
      return yield* Effect.fail(cleanupRefused(effectiveWorktreePath));
    }
    return { cleanup, effectiveWorktreePath };
  });

const removeCleanupPath = (
  worktreeFiles: Pick<MachineWorktreeFilePort, "removePathIfPresent">,
  worktreePath: string,
  { canonicalPath, cleanupPath }: { canonicalPath: string; cleanupPath: string },
) =>
  worktreeFiles.removePathIfPresent(cleanupPath).pipe(
    Effect.mapError(
      (error) =>
        new HostOperationError({
          operation: "git.remove_worktree.cleanup_path",
          message: `git worktree removal left filesystem path cleanup incomplete for ${worktreePath} (canonical cleanup path: ${cleanupPath})`,
          cause: error,
          details: { canonicalPath, cleanupPath, worktreePath },
        }),
    ),
  );

/**
 * True when an existing directory is the rest of an incomplete worktree removal: it is empty and
 * Git no longer lists it. On Windows, a process that holds the directory can keep it after Git
 * drops the worktree.
 */
export const isWorktreeRemovalLeftover = (
  {
    gitPort,
    filesystem,
  }: {
    gitPort: Pick<MachineGitPort, "canonicalizePath" | "isRegisteredWorktree">;
    filesystem: Pick<FilesystemPort, "readDirectory">;
  },
  repoPath: string,
  directory: string,
) =>
  Effect.gen(function* () {
    if ((yield* filesystem.readDirectory(directory)).length > 0) return false;
    return !(yield* gitPort.isRegisteredWorktree(
      repoPath,
      yield* gitPort.canonicalizePath(directory),
    ));
  });

/** Removes a directory that `isWorktreeRemovalLeftover` accepts. Git has nothing to remove. */
export const removeWorktreeLeftover = (dependencies: RemovalPathPorts, input: RemovalTarget) =>
  Effect.gen(function* () {
    const { cleanup, effectiveWorktreePath } = yield* inspectRemovalTarget(dependencies, input);
    if (cleanup.kind === "outside") {
      return yield* Effect.fail(cleanupRefused(effectiveWorktreePath));
    }
    yield* removeCleanupPath(dependencies.worktreeFiles, input.worktreePath, cleanup);
    return cleanup.targetExists;
  });

export const removeWorktreeAndFilesystemPath = (
  dependencies: RemoveWorktreeAndFilesystemPathDependencies,
  input: RemoveWorktreeAndFilesystemPathInput,
) =>
  Effect.gen(function* () {
    const { gitPort, worktreeFiles } = dependencies;
    const { repoPath, worktreePath, force } = input;
    const { cleanup: initialCleanup, effectiveWorktreePath } = yield* inspectRemovalTarget(
      dependencies,
      input,
    );
    if (initialCleanup.kind === "outside" && initialCleanup.targetExists) {
      const registered = yield* gitPort.isRegisteredWorktree(
        repoPath,
        initialCleanup.canonicalPath,
      );
      if (!registered) {
        return yield* Effect.fail(cleanupRefused(effectiveWorktreePath));
      }
    }
    const gitWorktreePath =
      initialCleanup.kind === "outside" && initialCleanup.targetExists
        ? initialCleanup.canonicalPath
        : worktreePath;
    // Git checks for uncommitted files before it drops a worktree. Without force, only a worktree
    // that Git drops in this removal passed that check, so only then can the cleanup finish.
    const canFinishAfterFailure =
      force ||
      (initialCleanup.targetExists &&
        (yield* gitPort.isRegisteredWorktree(repoPath, initialCleanup.canonicalPath)));
    const removalResult = yield* Effect.result(
      gitPort.removeWorktree(repoPath, gitWorktreePath, force),
    );
    if (removalResult._tag === "Failure" && !canFinishAfterFailure) {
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
    yield* removeCleanupPath(worktreeFiles, worktreePath, currentCleanup);
    return removalResult._tag === "Success" || currentCleanup.targetExists;
  });
