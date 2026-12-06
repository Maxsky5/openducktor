import type { AgentSessionRecord } from "@openducktor/contracts";
import type { TaskWorkflow } from "@openducktor/workflows";
import { Effect } from "effect";
import { normalizePathForComparison } from "../../../domain/path-comparison";
import { HostValidationError } from "../../../effect/host-errors";
import type { GitPort } from "../../../ports/git-port";
import type { SettingsConfigPort } from "../../../ports/settings-config-port";
import { classifyWorkspaceCheckout } from "../../git/workspace-checkout";

/**
 * The roles that a whole-task cleanup stops and removes: the roles of the task workflow and the
 * roles of the task sessions. A task that moved to a version without a role keeps the sessions of
 * that role, and the cleanup releases them too.
 */
export const taskCleanupRoles = (
  workflow: TaskWorkflow,
  sessions: readonly AgentSessionRecord[],
): Set<string> =>
  new Set([
    ...workflow.definition.roles.map(({ id }) => id),
    ...sessions.map(({ role }) => role.trim()),
  ]);
export type TaskSessionRecords = {
  taskId: string;
  sessions: AgentSessionRecord[];
};
/**
 * The sessions that a worktree reset stops: the sessions of the reset roles, and every session
 * that works in the canonical task worktree.
 */
export const collectSessionsUsingCanonicalWorktree = (
  gitPort: GitPort,
  settingsConfig: SettingsConfigPort,
  resetRoles: readonly string[],
  sessions: AgentSessionRecord[],
  canonicalWorktreePath: string,
) =>
  Effect.gen(function* () {
    const guarded: AgentSessionRecord[] = [];
    const canonicalExists = yield* settingsConfig.pathExists(canonicalWorktreePath);
    const canonical = canonicalExists
      ? normalizePathForComparison(yield* gitPort.canonicalizePath(canonicalWorktreePath))
      : null;
    for (const session of sessions) {
      if (resetRoles.includes(session.role.trim())) {
        guarded.push(session);
      } else if (
        canonical &&
        (yield* settingsConfig.pathExists(session.workingDirectory)) &&
        normalizePathForComparison(yield* gitPort.canonicalizePath(session.workingDirectory)) ===
          canonical
      ) {
        guarded.push(session);
      }
    }
    return { canonicalExists, guarded };
  });
export const validateExistingTaskWorktreeCandidate = (
  gitPort: GitPort,
  repoPath: string,
  worktreePath: string,
  taskId: string,
  operationLabel: string,
) =>
  Effect.gen(function* () {
    const canonicalRepoPath = yield* gitPort.canonicalizePath(repoPath);
    const canonicalWorktreePath = yield* gitPort.canonicalizePath(worktreePath);
    const checkout = yield* classifyWorkspaceCheckout(gitPort, {
      canonicalRepoPath,
      canonicalDirectory: canonicalWorktreePath,
    });
    if (checkout !== "local_worktree") {
      const reason = {
        local_repo_root: `worktree ${worktreePath} resolves to the repository root`,
        not_git_directory: `${worktreePath} is not a Git worktree owned by the repository`,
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
const collectManagedTaskWorktreePaths = (
  dependencies: {
    gitPort: GitPort;
    settingsConfig: SettingsConfigPort;
  },
  repoPath: string,
  managedWorktreeBasePath: string,
  targetTaskSessions: Array<TaskSessionRecords & { sessionRoles: Set<string> }>,
  operationLabel: "delete" | "reset implementation" | "reset task",
) =>
  Effect.gen(function* () {
    const normalizedRepo = normalizePathForComparison(repoPath);
    const seen = new Set<string>();
    const paths: string[] = [];
    for (const { taskId, sessions, sessionRoles } of targetTaskSessions) {
      const canonicalWorktree = dependencies.settingsConfig.join(managedWorktreeBasePath, taskId);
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
      if (yield* dependencies.settingsConfig.pathExists(canonicalWorktree)) {
        const validated = yield* validateExistingTaskWorktreeCandidate(
          dependencies.gitPort,
          repoPath,
          canonicalWorktree,
          taskId,
          operationLabel,
        );
        seen.add(normalizePathForComparison(validated));
        paths.push(validated);
      }
      for (const session of sessions) {
        if (!sessionRoles.has(session.role.trim())) {
          continue;
        }
        const workingDirectory = session.workingDirectory.trim();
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
        if (yield* dependencies.settingsConfig.pathExists(workingDirectory)) {
          const validated = yield* validateExistingTaskWorktreeCandidate(
            dependencies.gitPort,
            repoPath,
            workingDirectory,
            taskId,
            operationLabel,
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

export const collectDeleteWorktreePaths = (
  dependencies: {
    gitPort: GitPort;
    settingsConfig: SettingsConfigPort;
  },
  repoPath: string,
  managedWorktreeBasePath: string,
  targetTaskSessions: (TaskSessionRecords & { workflow: TaskWorkflow })[],
) =>
  collectManagedTaskWorktreePaths(
    dependencies,
    repoPath,
    managedWorktreeBasePath,
    targetTaskSessions.map(({ workflow, ...target }) => ({
      ...target,
      sessionRoles: taskCleanupRoles(workflow, target.sessions),
    })),
    "delete",
  );

export const collectResetWorktreePaths = (
  dependencies: {
    gitPort: GitPort;
    settingsConfig: SettingsConfigPort;
  },
  repoPath: string,
  managedWorktreeBasePath: string,
  taskId: string,
  sessions: AgentSessionRecord[],
  sessionRoles: Set<string>,
  operationLabel: "reset implementation" | "reset task",
) =>
  collectManagedTaskWorktreePaths(
    dependencies,
    repoPath,
    managedWorktreeBasePath,
    [{ taskId, sessions, sessionRoles }],
    operationLabel,
  );
