import type { AgentSessionRecord } from "@openducktor/contracts";
import { Effect } from "effect";
import { canonicalPathsEqual, normalizePathForComparison } from "../../../domain/path-comparison";
import { HostValidationError } from "../../../effect/host-errors";
import type { TaskRecord } from "../../../ports/task-repository-ports";
import type { MachineGitPort } from "../../../ports/git-port";
import type { FilesystemPort } from "../../../ports/filesystem-port";
import { classifyWorkspaceCheckout } from "../../git/workspace-checkout";
import { isWorktreeRemovalLeftover } from "../../git/worktree-removal";

// The path and Git reads of task cleanup on the machine of the checkout. Only the runner calls
// them, inside its `taskCleanup.*` operations: each one takes the Git port of the machine, which
// the server does not have.

/** The machine ports of the path reads of a task cleanup. */
type MachinePaths = {
  gitPort: MachineGitPort;
  filesystem: Pick<FilesystemPort, "exists" | "readDirectory">;
};

/**
 * The sessions that a worktree reset stops: the sessions of the reset roles, and every session
 * that works in the canonical task worktree. Returns the index of each one, in session order, and
 * the real path of the canonical task worktree when it exists.
 */
export const collectSessionsUsingCanonicalWorktree = (
  { gitPort, filesystem }: { gitPort: MachineGitPort; filesystem: Pick<FilesystemPort, "exists"> },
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

/** Fails when an existing directory is not a worktree that the cleanup can remove. */
const requireRemovableWorktree = (
  dependencies: MachinePaths,
  {
    repoPath,
    taskId,
    operationLabel,
    worktreePath,
    canonicalWorktreePath,
    acceptsLeftover,
  }: {
    repoPath: string;
    taskId: string;
    operationLabel: string;
    worktreePath: string;
    canonicalWorktreePath: string;
    /** True when the cleanup can remove the empty rest of an incomplete removal. */
    acceptsLeftover: boolean;
  },
) =>
  Effect.gen(function* () {
    const canonicalRepoPath = yield* dependencies.gitPort.canonicalizePath(repoPath);
    const checkout = yield* classifyWorkspaceCheckout(dependencies.gitPort, {
      canonicalRepoPath,
      canonicalDirectory: canonicalWorktreePath,
    });
    if (checkout === "local_worktree") return;
    if (
      acceptsLeftover &&
      checkout !== "local_repo_root" &&
      (yield* isWorktreeRemovalLeftover(dependencies, canonicalRepoPath, canonicalWorktreePath))
    ) {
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
type CloseWorktreeCandidate = {
  path: string;
  source: "task_worktree" | "session";
};

/** The working directories of every session of the task, also of a role that its version dropped. */
const collectCloseManagedSessionWorktreePaths = (
  sessions: ReadonlyArray<Pick<AgentSessionRecord, "workingDirectory">>,
): CloseWorktreeCandidate[] =>
  sessions.reduce<CloseWorktreeCandidate[]>((candidates, session) => {
    const workingDirectory = session.workingDirectory.trim();
    if (workingDirectory.length > 0) {
      candidates.push({ path: workingDirectory, source: "session" });
    }

    return candidates;
  }, []);

/**
 * Collects the task worktree and the session folders of a close. An existing one must be a worktree
 * of the repository. A missing one stays in the list, so the removal applies its missing-path
 * policy.
 */
export const collectCloseWorktreePaths = <E>(
  dependencies: MachinePaths,
  repoPath: string,
  task: Pick<TaskRecord, "id">,
  sessions: ReadonlyArray<Pick<AgentSessionRecord, "workingDirectory">>,
  /** Reads the task worktree: its path when it exists, or null. */
  readTaskWorktree: Effect.Effect<string | null, E>,
) =>
  Effect.gen(function* () {
    const normalizedRepo = normalizePathForComparison(repoPath);
    const taskWorktree = yield* readTaskWorktree;
    const candidatePaths: CloseWorktreeCandidate[] = [
      ...(taskWorktree ? [{ path: taskWorktree, source: "task_worktree" as const }] : []),
      ...collectCloseManagedSessionWorktreePaths(sessions),
    ];
    const seen = new Set<string>();
    const paths: string[] = [];

    for (const candidate of candidatePaths) {
      const worktreePath = candidate.path;
      const normalizedWorktree = normalizePathForComparison(worktreePath);
      if (normalizedWorktree === normalizedRepo) {
        if (candidate.source === "session") {
          continue;
        }

        return yield* Effect.fail(
          new HostValidationError({
            field: "taskId",
            message: `Cannot close task ${task.id} because worktree ${worktreePath} resolves to the repository root.`,
            details: { repoPath, taskId: task.id, worktreePath },
          }),
        );
      }
      if (seen.has(normalizedWorktree)) {
        continue;
      }
      seen.add(normalizedWorktree);
      if (yield* dependencies.filesystem.exists(worktreePath)) {
        const canonicalWorktreePath = yield* dependencies.gitPort.canonicalizePath(worktreePath);
        const normalizedCanonical = normalizePathForComparison(canonicalWorktreePath);
        if (normalizedCanonical !== normalizedWorktree && seen.has(normalizedCanonical)) {
          continue;
        }
        yield* requireRemovableWorktree(dependencies, {
          repoPath,
          taskId: task.id,
          operationLabel: "close",
          worktreePath,
          canonicalWorktreePath,
          // A session folder can be outside the managed base, where the cleanup deletes no folder.
          acceptsLeftover: candidate.source === "task_worktree",
        });
        seen.add(normalizedCanonical);
        paths.push(canonicalWorktreePath);
        continue;
      }
      // Missing candidates stay in the list so shared local cleanup can apply
      // its explicit missing-path policy while preserving dependency checks.
      paths.push(worktreePath);
    }

    return paths;
  });

/**
 * Collects the canonical task worktree and the session folders of each task. An existing one must
 * be a worktree of the repository. A missing one stays in the list, so the removal applies its
 * missing-path policy.
 */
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
    const seen = new Set<string>();
    const paths: string[] = [];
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
        const canonicalWorktreePath =
          yield* dependencies.gitPort.canonicalizePath(canonicalWorktree);
        yield* requireRemovableWorktree(dependencies, {
          repoPath,
          taskId,
          operationLabel,
          worktreePath: canonicalWorktree,
          canonicalWorktreePath,
          // Reset Implementation keeps the task worktree, so it needs a real one.
          acceptsLeftover: operationLabel !== "reset implementation",
        });
        seen.add(normalizePathForComparison(canonicalWorktreePath));
        paths.push(canonicalWorktreePath);
      }
      for (const sessionDirectory of sessionDirectories) {
        const workingDirectory = sessionDirectory.trim();
        if (!workingDirectory) {
          continue;
        }
        const normalizedWorktree = normalizePathForComparison(workingDirectory);
        if (normalizedWorktree === normalizedRepo) {
          continue;
        }
        if (seen.has(normalizedWorktree)) {
          continue;
        }
        if (yield* dependencies.filesystem.exists(workingDirectory)) {
          const canonicalWorktreePath =
            yield* dependencies.gitPort.canonicalizePath(workingDirectory);
          const normalizedCanonicalPath = normalizePathForComparison(canonicalWorktreePath);
          if (seen.has(normalizedCanonicalPath)) continue;
          yield* requireRemovableWorktree(dependencies, {
            repoPath,
            taskId,
            operationLabel,
            worktreePath: workingDirectory,
            canonicalWorktreePath,
            acceptsLeftover: false,
          });
          seen.add(normalizedCanonicalPath);
          paths.push(canonicalWorktreePath);
          continue;
        }
        seen.add(normalizedWorktree);
        paths.push(workingDirectory);
      }
    }
    return paths;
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
      if (yield* isWorktreeRemovalLeftover(dependencies, repoPath, workingDirectory)) {
        return workingDirectory;
      }
      const currentBranch = yield* dependencies.gitPort.getCurrentBranch(workingDirectory);
      const branchName = currentBranch.name?.trim();
      if (!branchName) {
        continue;
      }
      if (branchName !== preferredSourceBranch.trim()) {
        continue;
      }
      return workingDirectory;
    }
    return undefined;
  });

/** True when a merged close removes `target`: it exists and is not the repository checkout. */
export const removesCleanupTarget = (
  dependencies: { gitPort: MachineGitPort; filesystem: Pick<FilesystemPort, "exists"> },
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
