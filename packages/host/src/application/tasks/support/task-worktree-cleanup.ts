import type { GitPort } from "../../../ports/git-port";
import { mergedPullRequestHasBranch } from "../../pull-requests/merged-pull-request-branch";
import {
  checkoutForRunner,
  type AgentSessionRecord,
  type RepoConfig,
} from "@openducktor/contracts";
import { backgroundStep } from "../../operation-progress/background-operation-progress";
import { requireShared, type RepoSettingsRead } from "../../workspaces/shared-repo-settings-reads";
import { CLEANUP_COMMAND_SETTINGS } from "../../workspaces/shared-setting-needs";
import type { TaskWorkflowRole } from "@openducktor/workflows";
import { Effect } from "effect";
import { HostDependencyError, HostValidationError } from "../../../effect/host-errors";
import type { SettingsConfigPort } from "../../../ports/settings-config-port";
import type { TaskActivityGuardPort } from "../../../ports/task-activity-guard-port";
import type { TaskCleanupPort } from "../../../ports/task-cleanup-port";
import type { TaskStorePort } from "../../../ports/task-repository-ports";
import type { RuntimeDefinitionsService } from "../../runtimes/runtime-definitions-service";
import type { TaskTerminalCleanupPort } from "../task-service";
import type { TaskSessionLifecycleCoordinator } from "../worktrees/task-session-lifecycle-coordinator";
import { loadRemoveWorktreeOnClose } from "./task-workflow-helpers";
import { createTaskCleanupProgressState } from "./task-cleanup-progress";
import { runTaskRuntimeCleanup } from "./task-cleanup-support";
import type { TaskWorktreeOwnerReader } from "../../../ports/task-worktree-owner-port";
import { acquireRemovableWorktrees } from "./task-worktree-owner-guard";

/** The working directories of the task sessions, newest first. */
const newestSessionDirectories = (sessions: readonly AgentSessionRecord[]) =>
  [...sessions]
    .sort((left, right) => {
      const startedAtComparison = Date.parse(right.startedAt) - Date.parse(left.startedAt);
      return startedAtComparison === 0
        ? right.workingDirectory.localeCompare(left.workingDirectory)
        : startedAtComparison;
    })
    .map((session) => session.workingDirectory);

/**
 * Finds the worktree that a merged close removes: the newest task worktree or session folder that
 * is missing, that is the rest of an incomplete removal, or that has the source branch
 * checked out. The runner of the checkout reads the candidates in one call.
 */
export const findMergedCloseTarget = (
  dependencies: { taskCleanup: Pick<TaskCleanupPort, "findMergedCloseTarget"> },
  taskStore: Pick<TaskStorePort, "getTaskMetadata">,
  scope: { workspaceId: string; repoPath: string; taskId: string; sourceBranch: string },
  repoConfig: Pick<RepoConfig, "workspaceId" | "checkouts">,
) =>
  Effect.gen(function* () {
    const { workspaceId, taskId } = scope;
    const metadata = yield* taskStore.getTaskMetadata({ workspaceId, taskId });
    // Every agent session of the task runs in a task worktree, so each one is a candidate. The
    // runner resolves the task worktree of the task.
    return yield* dependencies.taskCleanup.findMergedCloseTarget({
      workspaceId,
      taskId,
      repoPath: scope.repoPath,
      checkoutRepoPath: checkoutForRunner(repoConfig)?.repoPath ?? null,
      sessionDirectories: newestSessionDirectories(metadata.agentSessions),
      sourceBranch: scope.sourceBranch,
    });
  });
type MergedTaskCleanupServices = {
  gitPort: Pick<GitPort, "isBranchIncluded">;
  settingsConfig: SettingsConfigPort;
  taskActivityGuard?: TaskActivityGuardPort | undefined;
  taskSessionLifecycleCoordinator: TaskSessionLifecycleCoordinator;
  terminalService: TaskTerminalCleanupPort;
  worktreeOwners: TaskWorktreeOwnerReader | undefined;
  /** Runs the Git and path steps of the cleanup on the runner of the checkout. */
  taskCleanup: TaskCleanupPort;
};
/**
 * A live session keeps its working directory, so a later runtime read of a removed worktree
 * reports a fault that blocks task cleanup. Close Task, Reset Task, and Delete release the task
 * sessions before they remove the worktree. A merged task does the same.
 */
export const releaseMergedTaskSessions = (
  dependencies: { taskActivityGuard?: TaskActivityGuardPort | undefined },
  taskStore: Pick<TaskStorePort, "getTaskMetadata">,
  taskId: string,
  workspaceId: string,
) =>
  Effect.gen(function* () {
    const metadata = yield* taskStore.getTaskMetadata({ workspaceId, taskId });
    // Every session of the task, also of a role that the task version no longer binds.
    const workflowSessions = metadata.agentSessions;
    if (workflowSessions.length === 0) {
      return;
    }
    if (!dependencies.taskActivityGuard) {
      return yield* new HostDependencyError({
        dependency: "taskActivityGuard",
        operation: "merged task cleanup",
        message:
          "Merged task cleanup requires runtime session activity checks for tasks with workflow role sessions.",
        details: { workspaceId, taskId },
      });
    }
    yield* backgroundStep(
      { id: "sessions", label: "Stop task sessions" },
      dependencies.taskActivityGuard.cleanupTaskSessions({
        workspaceId,
        taskSessions: [{ taskId, sessions: workflowSessions }],
      }),
      ({ stoppedSessionCount }) => stoppedSessionCount > 0 && {},
    );
  });
/**
 * Stops task terminals and releases saved sessions when a merge close runs without Git cleanup.
 */
export const cleanupKeptTaskWorktree = (
  dependencies: Parameters<typeof releaseMergedTaskSessions>[0] & {
    terminalService: TaskTerminalCleanupPort;
  },
  taskStore: Pick<TaskStorePort, "getTaskMetadata">,
  taskId: string,
  workspaceId: string,
  progress = createTaskCleanupProgressState(),
) =>
  Effect.gen(function* () {
    yield* runTaskRuntimeCleanup({
      workspaceId,
      progress,
      taskIds: [taskId],
      terminalService: dependencies.terminalService,
    });
    yield* releaseMergedTaskSessions(dependencies, taskStore, taskId, workspaceId);
  });

/** The cleanup choice and commands of a merged close, read before the close changes anything. */
type MergedCloseCleanup = {
  readonly removeWorktree: boolean;
  /** The target that `findMergedCloseTarget` finds, or null. */
  readonly cleanupTarget: string | null;
  readonly beforeWorktreeRemoval: readonly string[];
  readonly environment?: Record<string, string>;
};

/**
 * Reads the cleanup of a merged close: the task value, else the global setting, the worktree that
 * the close removes, and for that removal the cleanup commands. A broken shared file fails this
 * read only when a worktree goes, so the caller stops before it records the merge, publishes Git
 * changes, or stops terminals and sessions.
 */
export const readMergedCloseCleanup = (
  dependencies: Pick<MergedTaskCleanupServices, "settingsConfig" | "taskCleanup">,
  taskStore: TaskStorePort,
  scope: { workspaceId: string; repoPath: string; taskId: string; sourceBranch: string },
  removeWorktreeOnClose: boolean | null | undefined,
  repoSettings: RepoSettingsRead,
) =>
  Effect.gen(function* () {
    const { settingsConfig } = dependencies;
    const removeWorktree =
      removeWorktreeOnClose ?? (yield* loadRemoveWorktreeOnClose(settingsConfig));
    if (!removeWorktree) {
      const kept: MergedCloseCleanup = {
        removeWorktree,
        cleanupTarget: null,
        beforeWorktreeRemoval: [],
      };
      return kept;
    }
    const { cleanupTarget, removesTarget } = yield* findMergedCloseTarget(
      dependencies,
      taskStore,
      scope,
      repoSettings.local,
    );
    const commands = removesTarget
      ? yield* requireShared(repoSettings, CLEANUP_COMMAND_SETTINGS)
      : null;
    const removed: MergedCloseCleanup = {
      removeWorktree,
      cleanupTarget,
      beforeWorktreeRemoval: commands?.hooks.beforeWorktreeRemoval ?? [],
      ...(commands &&
        Object.keys(commands.environment).length > 0 && { environment: commands.environment }),
    };
    return removed;
  });

/** A task that a pull request sync closes, because its linked pull request merged. */
export type SyncedMergedTaskClose = {
  workspaceId: string;
  repoPath: string;
  taskId: string;
  sourceBranch: string;
  targetBranch: string;
  /** The last commit of the merged pull request, or null when it is unknown. */
  mergedHeadOid: string | null;
  /** Read before the sync recorded the merge. */
  cleanup: MergedCloseCleanup;
};

/**
 * The cleanup of a pull request sync that closes a merged task. No user confirms it, so it follows
 * the task value, else the global setting. It removes only the task worktree that has the source
 * branch checked out, or the rest of its incomplete removal, and that branch. It keeps both when the branch has a commit that the merged
 * pull request does not have. A dirty worktree fails the close. A confirmed merge close uses
 * `cleanupConfirmedMergeClose` instead.
 */
export const cleanupMergedTaskState = (
  dependencies: MergedTaskCleanupServices & { taskStore: TaskStorePort },
  input: SyncedMergedTaskClose,
) =>
  Effect.gen(function* () {
    const { taskStore } = dependencies;
    const { workspaceId, repoPath, taskId, sourceBranch, targetBranch, cleanup } = input;
    if (!cleanup.removeWorktree) {
      return yield* cleanupKeptTaskWorktree(dependencies, taskStore, taskId, workspaceId);
    }
    const { cleanupTarget } = cleanup;
    // Runtime reads of the worktree wait until the cleanup ends, so none restores a released
    // session. No user confirms this close, so the owner check also blocks on native history.
    const [checkedTarget] = yield* acquireRemovableWorktrees(
      {
        lifecycle: dependencies.taskSessionLifecycleCoordinator,
        worktreeOwners: dependencies.worktreeOwners,
      },
      {
        workspaceId,
        repoPath,
        taskId,
        operationLabel: "close",
        lockedPaths: cleanupTarget ? [cleanupTarget] : [],
        confirmed: false,
      },
    );
    yield* runTaskRuntimeCleanup({
      workspaceId,
      progress: createTaskCleanupProgressState(),
      taskIds: [taskId],
      terminalService: dependencies.terminalService,
    });
    yield* releaseMergedTaskSessions(dependencies, taskStore, taskId, workspaceId);
    // The agents are stopped, so the branch gets no new commit after this check.
    const safe = yield* mergedPullRequestHasBranch(
      dependencies.gitPort,
      repoPath,
      sourceBranch,
      input.mergedHeadOid,
    );
    if (!safe) return;
    yield* dependencies.taskCleanup.removeMergedCloseState({
      workspaceId,
      repoPath,
      worktreePath: checkedTarget ?? null,
      beforeWorktreeRemoval: [...cleanup.beforeWorktreeRemoval],
      ...(cleanup.environment && { environment: cleanup.environment }),
      sourceBranch,
      targetBranch,
    });
  });
export const resolveRuntimeDescriptorForTaskSession = (
  runtimeDefinitionsService: RuntimeDefinitionsService,
  runtimeKind: string,
  workflowRole: TaskWorkflowRole,
) =>
  Effect.gen(function* () {
    const role = workflowRole.id;
    const descriptor = runtimeDefinitionsService
      .listRuntimeDefinitions()
      .find((definition) => definition.kind === runtimeKind);
    if (!descriptor) {
      return yield* Effect.fail(
        new HostValidationError({
          field: "runtimeKind",
          message: `Unsupported runtime kind: ${runtimeKind}`,
          details: { runtimeKind, role },
        }),
      );
    }
    if (!descriptor.capabilities.workflow.supportsOdtWorkflowTools) {
      return yield* Effect.fail(
        new HostValidationError({
          field: "runtimeKind",
          message: `${runtimeKind} runtime does not support OpenDucktor workflow tools.`,
          details: { runtimeKind, role },
        }),
      );
    }
    const requiredScopes = workflowRole.runtimeScopes;
    const supportedScopes = descriptor.capabilities.workflow.supportedScopes;
    const missingScopes = requiredScopes.filter((scope) => !supportedScopes.includes(scope));
    if (missingScopes.length > 0) {
      return yield* Effect.fail(
        new HostValidationError({
          field: "runtimeKind",
          message: `${runtimeKind} runtime is missing required workflow scopes for ${role}: ${missingScopes.join(", ")}`,
          details: { runtimeKind, role, missingScopes },
        }),
      );
    }
    return descriptor;
  });
