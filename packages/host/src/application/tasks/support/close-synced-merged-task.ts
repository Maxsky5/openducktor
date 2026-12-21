import type { PullRequest } from "@openducktor/contracts";
import { Effect } from "effect";
import { HostOperationError } from "../../../effect/host-errors";
import type { TaskActivityGuardPort } from "../../../ports/task-activity-guard-port";
import type { TaskCleanupPort } from "../../../ports/task-cleanup-port";
import type { TaskStorePort } from "../../../ports/task-repository-ports";
import type { TaskWorkflowResolver } from "../../../ports/task-workflow-port";
import type { TaskWorktreeOwnerReader } from "../../../ports/task-worktree-owner-port";
import type { TaskServiceError } from "../task-service";
import type { TaskSessionLifecycleCoordinator } from "../worktrees/task-session-lifecycle-coordinator";
import type { requireMergedTaskCleanupDependencies } from "./required-task-dependencies";
import { completeTaskClosure } from "./task-closure";
import type { RepoSettingsRead } from "../../workspaces/shared-repo-settings-reads";
import { coreTaskTransition, decideCoreTaskAction } from "./task-workflow-events";
import {
  cleanupMergedTaskState,
  readMergedCloseCleanup,
  type MergedCloseCleanup,
} from "./task-worktree-cleanup";

/**
 * Closes a task whose linked pull request merged. The close is an OpenDucktor rule, so no workflow
 * event controls it. No user confirms this close, so its cleanup follows the task value, else the
 * global setting.
 */
export const closeSyncedMergedTask = (
  services: ReturnType<typeof requireMergedTaskCleanupDependencies> & {
    taskStore: TaskStorePort;
    taskWorkflows: TaskWorkflowResolver;
    taskActivityGuard: TaskActivityGuardPort | undefined;
    taskSessionLifecycleCoordinator: TaskSessionLifecycleCoordinator;
    worktreeOwners: TaskWorktreeOwnerReader | undefined;
    taskCleanup: TaskCleanupPort;
  },
  input: {
    workspaceId: string;
    repoPath: string;
    taskId: string;
    sourceBranch: string;
    targetBranch: string;
    /** The last commit of the merged pull request, or null when it is unknown. */
    mergedHeadOid: string | null;
    /** Read before the sync recorded the merge. */
    cleanup: MergedCloseCleanup;
  },
) =>
  Effect.gen(function* () {
    const { taskStore, taskWorkflows, taskSessionLifecycleCoordinator } = services;
    const { workspaceId, repoPath, taskId } = input;
    const current = yield* taskStore.getTask({ workspaceId, taskId });
    const decision = yield* Effect.fromResult(decideCoreTaskAction("close", current));
    if (decision.kind === "unchanged") return;
    yield* completeTaskClosure({
      workspaceId,
      cleanup: cleanupMergedTaskState(
        services,
        taskStore,
        repoPath,
        taskId,
        input.sourceBranch,
        input.targetBranch,
        input.mergedHeadOid,
        input.cleanup,
        workspaceId,
      ),
      operation: "sync merged pull request",
      decide: coreTaskTransition(taskWorkflows, "close"),
      taskId,
      taskActivityGuard: services.taskActivityGuard,
      taskSessionLifecycleCoordinator,
      taskStore,
    });
  });

/**
 * Records the merged pull request of a task, then closes the task. A close that removes the
 * worktree first checks that it can read its cleanup commands, so a broken shared file stops the
 * task before its pull request record or sessions change.
 */
export const syncMergedPullRequest = (
  services: Parameters<typeof closeSyncedMergedTask>[0],
  input: Omit<Parameters<typeof closeSyncedMergedTask>[1], "cleanup"> & {
    removeWorktreeOnClose: boolean | null | undefined;
    pullRequest: PullRequest;
    /** The settings that the sync read once for its workspace. */
    repoSettings: RepoSettingsRead;
  },
  onRecorded: () => void,
) =>
  Effect.gen(function* () {
    const cleanup = yield* readMergedCloseCleanup(
      services,
      services.taskStore,
      input,
      input.removeWorktreeOnClose,
      input.repoSettings,
    );
    yield* services.taskStore.setPullRequest({
      workspaceId: input.workspaceId,
      taskId: input.taskId,
      pullRequest: input.pullRequest,
    });
    onRecorded();
    yield* closeSyncedMergedTask(services, { ...input, cleanup });
  });

/**
 * The failure of a sync that could not close one or more merged tasks. A sync tries every task, so
 * one blocked task cannot stop the updates of the others.
 */
export const syncedMergedTaskFailure = (
  failures: ReadonlyArray<{ taskId: string; failure: TaskServiceError }>,
): TaskServiceError | null => {
  const [first, ...others] = failures;
  if (!first) return null;
  if (others.length === 0) return first.failure;
  return new HostOperationError({
    operation: "repo_pull_request_sync",
    message: `Cannot close ${failures.length} merged tasks. ${failures.map(({ taskId, failure }) => `Task ${taskId}: ${failure.message}`).join(" ")}`,
    cause: failures.map(({ failure }) => failure),
    details: { taskIds: failures.map(({ taskId }) => taskId) },
  });
};
