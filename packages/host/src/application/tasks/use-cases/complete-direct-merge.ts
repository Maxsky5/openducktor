import { TASK_CLOSED_STATE } from "@openducktor/contracts";
import { requireShared } from "../../workspaces/shared-repo-settings-reads";
import { closeSettings } from "../../workspaces/shared-setting-needs";
import { Effect } from "effect";
import { canonicalTargetBranch, checkoutBranch } from "../../../domain/task";
import { HostOperationError, HostValidationError } from "../../../effect/host-errors";
import { enrichTask } from "../support/task-workflow-helpers";
import { canonicalCheckoutPath } from "../support/canonical-checkout-path";
import { createTaskMutationProgressFailure } from "../task-mutation-progress-failure";
import { closeMergedTask } from "../support/close-merged-task";
import type { TaskServiceUseCaseInput, TaskServiceWithMutationProgress } from "../task-service";

export const createTaskCompleteDirectMergeUseCase = ({
  taskWorkflows,
  gitPort,
  taskGit,
  taskCleanup,
  taskStore,
  taskActivityGuard,
  taskSessionLifecycleCoordinator,
  terminalService,
  workspaceSettingsService,
  worktreeOwners,
  completionState,
}: TaskServiceUseCaseInput): Pick<TaskServiceWithMutationProgress, "completeDirectMerge"> => ({
  completeDirectMerge(input) {
    return Effect.gen(function* () {
      const { workspaceId, taskId } = input;
      yield* taskSessionLifecycleCoordinator.acquireLifecycle(
        workspaceId,
        [taskId],
        "complete direct merge",
      );
      const current = yield* taskStore.getTask({ workspaceId, taskId });
      const metadata = yield* taskStore.getTaskMetadata({ workspaceId, taskId });
      const merge = metadata.directMerge;
      if (!merge)
        return yield* new HostValidationError({
          field: "taskId",
          message: `Task ${taskId} does not have a locally applied direct merge to complete.`,
          details: { workspaceId, taskId },
        });
      const state = completionState.ensure({ workspaceId, taskId });
      const workflow = taskWorkflows.forTask(current);
      // A completed publication closes the task. A closed task stays closed.
      if (current.status === TASK_CLOSED_STATE) {
        delete state.observation.failure;
        state.observation.taskClosed = true;
        state.observation.phase = "settled";
        yield* completionState.publish(state);
        return enrichTask(workflow, current);
      }
      yield* taskActivityGuard.ensureNoUnresolvedHandoff({ workspaceId, taskId });
      if (metadata.agentSessions.length) {
        const { liveSessionCount } = yield* taskActivityGuard.countLiveSessions({
          workspaceId,
          taskSessions: [{ taskId, sessions: metadata.agentSessions }],
        });
        if (liveSessionCount)
          return yield* new HostValidationError({
            field: "taskId",
            message: `Stop all running sessions for task ${taskId} before completing direct merge.`,
            details: { workspaceId, taskId },
          });
      }
      const repoConfig = yield* requireShared(
        yield* workspaceSettingsService.readRepoSettings({ workspaceId }),
        closeSettings(input.removeWorktree, merge),
      );
      const { remote } = merge.targetBranch;
      const { previousTargetOid, appliedTargetOid } = state;
      const branch = checkoutBranch(merge.targetBranch);
      // A destination that got the merge, or can have it, keeps it.
      const unpublished = !state.progress?.destinations.some(
        ({ outcome }) => outcome === "confirmed" || outcome === "uncertain",
      );
      const outdated =
        input.publicationConsent && remote && previousTargetOid && appliedTargetOid && unpublished
          ? yield* taskGit.undoOutdatedMerge({
              repoPath: yield* canonicalCheckoutPath(gitPort, repoConfig),
              remote,
              branch,
              previousTargetOid,
              appliedTargetOid,
            })
          : "kept";
      if (outdated === "undone") {
        yield* taskStore.setDirectMerge({ workspaceId, taskId, directMerge: null });
        yield* completionState.discard({ workspaceId, taskId });
        return yield* createTaskMutationProgressFailure(
          "complete-direct-merge",
          taskId,
          new HostOperationError({
            operation: "task.complete-direct-merge",
            message: `Nothing was pushed, because ${canonicalTargetBranch(merge.targetBranch)} got new commits after the merge. Your local ${branch} is back at its commit before the merge. Merge again to include the new commits.`,
          }),
        );
      }
      return yield* closeMergedTask(
        {
          gitPort,
          taskGit,
          taskCleanup,
          terminalService,
          taskStore,
          completionState,
          taskActivityGuard,
          taskSessionLifecycleCoordinator,
          worktreeOwners,
          workflow,
          taskWorkflows,
        },
        input,
        repoConfig,
        merge,
        current,
        state,
        "complete-direct-merge",
        outdated === "published",
      );
    }).pipe(Effect.scoped);
  },
});
