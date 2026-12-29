import type { AgentSessionRecord } from "@openducktor/contracts";
import { Effect } from "effect";
import { canonicalPathsEqual, normalizePathForComparison } from "../../../domain/path-comparison";
import { HostValidationError } from "../../../effect/host-errors";
import type { MachineGitPort } from "../../../ports/git-port";
import type { FilesystemPort } from "../../../ports/filesystem-port";
import type { MachineWorktreeFilePort } from "../../../ports/worktree-file-port";
import { classifyWorkspaceCheckout } from "../../git/workspace-checkout";
import { readWorktreeLeftover } from "../../git/worktree-removal";

// The path and Git reads of task cleanup on the machine of the checkout. Only the runner calls
// them, inside its `taskCleanup.*` operations: each one takes the Git port of the machine, which
// the server does not have.

/** The machine ports of the path reads of a task cleanup. */
type MachinePaths = {
  gitPort: MachineGitPort;
  filesystem: Pick<FilesystemPort, "exists">;
  worktreeFiles: Pick<MachineWorktreeFilePort, "countLeftoverFiles">;
};

/**
 * The sessions that a worktree reset stops: the sessions of the reset roles, and every session
 * that works in the canonical task worktree. Returns the index of each one, in session order, and
 * the real path of the canonical task worktree when it exists.
 */
export const collectSessionsUsingCanonicalWorktree = (
  { gitPort, filesystem }: MachinePaths,
  resetRoles: readonly string[],
  sessions: ReadonlyArray<Pick<AgentSessionRecord, "role" | "workingDirectory">>,
  canonicalWorktreePath: string,
) =>
  Effect.gen(function* () {
    const stoppedSessions: number[] = [];
    const canonicalRealPath = (yield* filesystem.exists(canonicalWorktreePath))
      ? yield* gitPort.canonicalizePath(canonicalWorktreePath)
      : null;
    const canonical =
      canonicalRealPath === null ? null : normalizePathForComparison(canonicalRealPath);
    for (const [index, session] of sessions.entries()) {
      if (resetRoles.includes(session.role.trim())) {
        stoppedSessions.push(index);
      } else if (
        canonical &&
        (yield* filesystem.exists(session.workingDirectory)) &&
        normalizePathForComparison(yield* gitPort.canonicalizePath(session.workingDirectory)) ===
          canonical
      ) {
        stoppedSessions.push(index);
      }
    }
    return { canonicalRealPath, stoppedSessions };
  });

/** The paths that a cleanup removes, and their normalized form, which finds duplicates. */
type CollectedPaths = { seen: Set<string>; paths: string[] };

/**
 * Adds the real path of an existing directory. Skips an alias of a collected path before the check,
 * and fails when the cleanup cannot remove the directory.
 */
const collectExistingWorktree = (
  dependencies: MachinePaths,
  { seen, paths }: CollectedPaths,
  {
    repoPath,
    taskId,
    operationLabel,
    worktreePath,
    acceptsLeftover,
  }: {
    repoPath: string;
    taskId: string;
    operationLabel: string;
    worktreePath: string;
    /** True when the cleanup can remove the rest of an incomplete removal. */
    acceptsLeftover: boolean;
  },
) =>
  Effect.gen(function* () {
    const canonicalWorktreePath = yield* dependencies.gitPort.canonicalizePath(worktreePath);
    const normalizedWorktree = normalizePathForComparison(canonicalWorktreePath);
    if (seen.has(normalizedWorktree)) return;
    const canonicalRepoPath = yield* dependencies.gitPort.canonicalizePath(repoPath);
    const checkout = yield* classifyWorkspaceCheckout(dependencies.gitPort, {
      canonicalRepoPath,
      canonicalDirectory: canonicalWorktreePath,
    });
    if (
      checkout === "local_worktree" ||
      (acceptsLeftover &&
        checkout !== "local_repo_root" &&
        (yield* readWorktreeLeftover(dependencies, canonicalRepoPath, canonicalWorktreePath)) !==
          null)
    ) {
      seen.add(normalizedWorktree);
      paths.push(canonicalWorktreePath);
      return;
    }
    const reason = {
      local_repo_root: `worktree ${worktreePath} resolves to the repository root`,
      not_git_directory: `${worktreePath} is not a Git worktree owned by the repository. Move or delete this folder, then try again`,
      outside_workspace: `${worktreePath} is not a registered worktree of ${canonicalRepoPath}`,
    }[checkout];
    return yield* Effect.fail(
      new HostValidationError({
        field: "taskId",
        message: `Cannot ${operationLabel} task ${taskId} because ${reason}.`,
        details: { repoPath: canonicalRepoPath, taskId, worktreePath: canonicalWorktreePath },
      }),
    );
  });

/**
 * Adds the session folders of a task, except the repository. An existing one must be a worktree of
 * the repository. A missing one stays in the list, so the removal applies its missing-path policy.
 */
const collectSessionDirectories = (
  dependencies: MachinePaths,
  collected: CollectedPaths,
  {
    sessionDirectories,
    ...task
  }: {
    repoPath: string;
    taskId: string;
    operationLabel: string;
    sessionDirectories: readonly string[];
  },
) =>
  Effect.gen(function* () {
    const normalizedRepo = normalizePathForComparison(task.repoPath);
    for (const sessionDirectory of sessionDirectories) {
      const worktreePath = sessionDirectory.trim();
      if (!worktreePath) continue;
      const normalizedWorktree = normalizePathForComparison(worktreePath);
      if (normalizedWorktree === normalizedRepo || collected.seen.has(normalizedWorktree)) continue;
      if (yield* dependencies.filesystem.exists(worktreePath)) {
        yield* collectExistingWorktree(dependencies, collected, {
          ...task,
          worktreePath,
          // A session folder can be outside the managed base, where the cleanup deletes no folder.
          acceptsLeftover: false,
        });
        continue;
      }
      collected.seen.add(normalizedWorktree);
      collected.paths.push(worktreePath);
    }
  });

/**
 * Collects the task worktree and the folders of every session of a close, also of a role that its
 * version dropped.
 */
export const collectCloseWorktreePaths = <E>(
  dependencies: MachinePaths,
  repoPath: string,
  { taskId, sessionDirectories }: { taskId: string; sessionDirectories: readonly string[] },
  /** Reads the task worktree: its path when it exists, or null. */
  readTaskWorktree: Effect.Effect<string | null, E>,
) =>
  Effect.gen(function* () {
    const collected: CollectedPaths = { seen: new Set(), paths: [] };
    const task = { repoPath, taskId, operationLabel: "close" };
    const worktreePath = yield* readTaskWorktree;
    if (worktreePath !== null) {
      if (normalizePathForComparison(worktreePath) === normalizePathForComparison(repoPath))
        return yield* Effect.fail(
          new HostValidationError({
            field: "taskId",
            message: `Cannot close task ${taskId} because worktree ${worktreePath} resolves to the repository root.`,
            details: { repoPath, taskId, worktreePath },
          }),
        );
      yield* collectExistingWorktree(dependencies, collected, {
        ...task,
        worktreePath,
        acceptsLeftover: true,
      });
    }
    yield* collectSessionDirectories(dependencies, collected, { ...task, sessionDirectories });
    return collected.paths;
  });

/** Collects the canonical task worktree and the session folders of each task. */
export const collectManagedTaskWorktreePaths = (
  dependencies: MachinePaths,
  repoPath: string,
  targets: ReadonlyArray<{
    taskId: string;
    /** The task worktree in the managed worktree base. */
    taskWorktreePath: string;
    sessionDirectories: readonly string[];
  }>,
  operationLabel: "delete" | "reset implementation" | "reset task",
) =>
  Effect.gen(function* () {
    const normalizedRepo = normalizePathForComparison(repoPath);
    const collected: CollectedPaths = { seen: new Set(), paths: [] };
    for (const { taskId, taskWorktreePath: canonicalWorktree, sessionDirectories } of targets) {
      const normalizedCanonical = normalizePathForComparison(canonicalWorktree);
      if (normalizedCanonical === normalizedRepo) {
        return yield* Effect.fail(
          new HostValidationError({
            field: "taskId",
            message: `Cannot ${operationLabel} task ${taskId} because its canonical worktree resolves to the repository root.`,
            details: { repoPath, taskId, canonicalWorktree },
          }),
        );
      }
      if (yield* dependencies.filesystem.exists(canonicalWorktree)) {
        yield* collectExistingWorktree(dependencies, collected, {
          repoPath,
          taskId,
          operationLabel,
          worktreePath: canonicalWorktree,
          // Reset Implementation keeps the task worktree, so it needs a real one.
          acceptsLeftover: operationLabel !== "reset implementation",
        });
      }
      yield* collectSessionDirectories(dependencies, collected, {
        repoPath,
        taskId,
        operationLabel,
        sessionDirectories,
      });
    }
    return collected.paths;
  });

const canonicalPathPlatform = process.platform === "win32" ? "windows" : "posix";

/**
 * Finds the worktree that a merged close removes: the first candidate that is missing, that is the
 * rest of an incomplete removal, or that has the source branch checked out. The repository checkout
 * is never a candidate.
 */
export const findCleanupTargetIn = (
  dependencies: MachinePaths,
  repoPath: string,
  candidateDirectories: readonly string[],
  preferredSourceBranch: string,
) =>
  Effect.gen(function* () {
    for (const candidate of candidateDirectories) {
      const workingDirectory = candidate.trim();
      if (
        !workingDirectory ||
        canonicalPathsEqual(workingDirectory, repoPath, canonicalPathPlatform)
      ) {
        continue;
      }
      if (!(yield* dependencies.filesystem.exists(workingDirectory))) {
        return workingDirectory;
      }
      if ((yield* readWorktreeLeftover(dependencies, repoPath, workingDirectory)) !== null) {
        return workingDirectory;
      }
      const currentBranch = yield* dependencies.gitPort.getCurrentBranch(workingDirectory);
      if (currentBranch.name?.trim() === preferredSourceBranch.trim()) return workingDirectory;
    }
    return undefined;
  });

/** True when a merged close removes `target`: it exists and is not the repository checkout. */
export const removesCleanupTarget = (
  dependencies: MachinePaths,
  repoPath: string,
  target: string | null,
) =>
  Effect.gen(function* () {
    if (!target || !(yield* dependencies.filesystem.exists(target))) return false;
    const [canonicalTarget, canonicalRepoPath] = yield* Effect.all([
      dependencies.gitPort.canonicalizePath(target),
      dependencies.gitPort.canonicalizePath(repoPath),
    ]);
    return !canonicalPathsEqual(canonicalTarget, canonicalRepoPath, canonicalPathPlatform);
  });
