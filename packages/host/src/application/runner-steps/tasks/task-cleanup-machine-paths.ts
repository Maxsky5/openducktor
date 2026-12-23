import type { AgentSessionRecord } from "@openducktor/contracts";
import { Effect } from "effect";
import { canonicalPathsEqual, normalizePathForComparison } from "../../../domain/path-comparison";
import { HostValidationError } from "../../../effect/host-errors";
import type { TaskRecord } from "../../../ports/task-repository-ports";
import type { MachineGitPort } from "../../../ports/git-port";
import type { FilesystemPort } from "../../../ports/filesystem-port";
import { classifyWorkspaceCheckout } from "../../git/workspace-checkout";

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

const includesPath = (paths: readonly string[], path: string) => {
  const normalized = normalizePathForComparison(path);
  return paths.some((candidate) => normalizePathForComparison(candidate) === normalized);
};

/**
 * True when an existing directory is the rest of an incomplete worktree removal: it is empty and
 * Git no longer lists it. On Windows, a process that holds the directory can keep it after Git
 * removes the worktree. A cleanup removes this directory, so a retry can finish.
 */
export const isWorktreeRemovalLeftover = (
  { gitPort, filesystem }: MachinePaths,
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

const validateExistingTaskWorktreeCandidate = (
  dependencies: MachinePaths,
  repoPath: string,
  worktreePath: string,
  taskId: string,
  operationLabel: string,
  /** True when the cleanup can remove the rest of an incomplete removal at this canonical path. */
  acceptsLeftover: (canonicalPath: string) => boolean,
) =>
  Effect.gen(function* () {
    const { gitPort } = dependencies;
    const canonicalRepoPath = yield* gitPort.canonicalizePath(repoPath);
    const canonicalWorktreePath = yield* gitPort.canonicalizePath(worktreePath);
    const checkout = yield* classifyWorkspaceCheckout(gitPort, {
      canonicalRepoPath,
      canonicalDirectory: canonicalWorktreePath,
    });
    if (checkout !== "local_worktree") {
      if (
        checkout !== "local_repo_root" &&
        acceptsLeftover(canonicalWorktreePath) &&
        (yield* isWorktreeRemovalLeftover(dependencies, canonicalRepoPath, canonicalWorktreePath))
      ) {
        return canonicalWorktreePath;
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
    }
    return canonicalWorktreePath;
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
    const isCollected = (path: string) => includesPath(paths, path);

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
        const validated = yield* validateExistingTaskWorktreeCandidate(
          dependencies,
          repoPath,
          worktreePath,
          task.id,
          "close",
          // Only the task worktree is always in the managed base. A session folder can be its alias.
          candidate.source === "task_worktree" ? () => true : isCollected,
        );
        const normalizedValidated = normalizePathForComparison(validated);
        if (seen.has(normalizedValidated) && normalizedValidated !== normalizedWorktree) {
          continue;
        }
        seen.add(normalizedValidated);
        paths.push(validated);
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
    const isCollected = (path: string) => includesPath(paths, path);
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
        const validated = yield* validateExistingTaskWorktreeCandidate(
          dependencies,
          repoPath,
          canonicalWorktree,
          taskId,
          operationLabel,
          // Reset Implementation keeps the task worktree, so it needs a real one.
          () => operationLabel !== "reset implementation",
        );
        seen.add(normalizePathForComparison(validated));
        paths.push(validated);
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
          const validated = yield* validateExistingTaskWorktreeCandidate(
            dependencies,
            repoPath,
            workingDirectory,
            taskId,
            operationLabel,
            isCollected,
          );
          const normalizedValidated = normalizePathForComparison(validated);
          if (seen.has(normalizedValidated)) continue;
          seen.add(normalizedValidated);
          paths.push(validated);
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
