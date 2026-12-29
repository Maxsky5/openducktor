import { taskCleanupRunner } from "../worktrees/task-placement";
import { backgroundStep } from "../../operation-progress/background-operation-progress";
import { mapTaskMutationProgressErrors } from "../task-error-mapping";
import { loadTaskSessions } from "../support/task-sessions";
import { requireShared } from "../../workspaces/shared-repo-settings-reads";
import { cleanupSettings } from "../../workspaces/shared-setting-needs";
import { worktreeResetArtifacts } from "@openducktor/workflows";
import { Effect } from "effect";
import { workflowArtifactChange } from "../artifact-changes";
import { implementationResetSessions, sessionsAt } from "../support/implementation-reset-targets";
import { runTaskCleanup } from "../support/task-cleanup-plan";
import { acquireRemovableWorktrees } from "../support/task-worktree-owner-guard";
import {
  createTaskMutationProgressFailure,
  TaskMutationProgressFailure,
} from "../task-mutation-progress-failure";
import {
  appendTaskCleanupProgress,
  clearTaskResetDelivery,
  createTaskCleanupProgressState,
  planTaskResetSteps,
  stopTaskSessionsWithProgress,
} from "../support/task-cleanup-progress";
import type { TaskServiceUseCaseInput } from "../task-service";
import type { HostEffectHandler } from "./host-effect-registry";
import { requireCheckout } from "../../../domain/workspace-checkout";

/**
 * The `worktree.reset` host effect. It stops the sessions of the reset roles and the sessions in the
 * task worktree, removes the other worktrees and branches of the reset roles, and restores the task
 * worktree to its start point. Then it clears the sessions of the roles that the effect names
 * (`clearsSessionsOf`), the review artifacts, the pull request link, and the merge record.
 * A failure after the first store write reports the progress with the changed task.
 */
export const createWorktreeResetEffect = ({
  taskStore,
  taskWorkflows,
  taskActivityGuard,
  reconcileForReset,
  taskCleanup,
  terminalService,
  workspaceSettingsService,
  worktreeOwners,
  taskSessionLifecycleCoordinator: coordinator,
  completionState,
}: TaskServiceUseCaseInput): HostEffectHandler => {
  const reset: HostEffectHandler = ({ input, effect, artifactChanges }, commit) =>
    Effect.gen(function* () {
      const { taskId } = input;
      yield* coordinator.acquireLifecycle(input.workspaceId, [taskId], "reset the worktree");
      const current = yield* taskStore.getTask(input);
      const workflow = taskWorkflows.forTask(current);
      const currentSessions = yield* loadTaskSessions(taskStore, input);
      const hasAffectedSessions = currentSessions.some((session) =>
        effect.clearsSessionsOf.includes(session.role),
      );
      const resetArtifacts = worktreeResetArtifacts(workflow, current.artifactSummary);
      const hasReviewArtifacts = resetArtifacts.present.length > 0;
      yield* planTaskResetSteps(current, [
        hasAffectedSessions && { id: "session-records", label: "Unlink affected sessions" },
        hasReviewArtifacts && { id: "artifacts", label: "Clear review artifacts" },
      ]);
      const cleanupProgress = createTaskCleanupProgressState();
      const resetCheckout = Effect.gen(function* () {
        if (!taskCleanupRunner(current)) return;
        if (current.pendingRunnerId)
          yield* reconcileForReset({ ...input, runnerId: current.pendingRunnerId });
        const repoConfig = yield* requireShared(
          yield* workspaceSettingsService.readRepoSettings(input),
          cleanupSettings([current]),
        );
        const { repoPath: checkoutRepoPath } = yield* requireCheckout(repoConfig);
        // The runner reads the sessions, the worktrees, and the branches of the reset in one call.
        const inspection = yield* taskCleanup.inspectImplementationReset({
          ...implementationResetSessions(
            input.workspaceId,
            taskId,
            effect.clearsSessionsOf,
            currentSessions,
          ),
          checkoutRepoPath,
          branchPrefix: repoConfig.branchPrefix,
          task: {
            id: current.id,
            targetBranch: current.targetBranch,
            targetBranchError: current.targetBranchError,
          },
          defaultTargetBranch: repoConfig.defaultTargetBranch,
        });
        const {
          repoPath: effectiveRepoPath,
          worktreePaths,
          canonicalTarget,
          branchNames,
        } = inspection;
        const stoppedSessions = sessionsAt(currentSessions, inspection.stoppedSessions);
        // The canonical worktree stays, so only the removed worktrees count.
        const removedWorktreePaths = yield* acquireRemovableWorktrees(
          { lifecycle: coordinator, worktreeOwners },
          {
            workspaceId: input.workspaceId,
            repoPath: effectiveRepoPath,
            taskId,
            operationLabel: "reset the implementation of",
            lockedPaths: worktreePaths,
            removedPaths: inspection.removedWorktreePaths,
            confirmed: true,
          },
        );
        // Without a session to stop, this still refuses a task with an unresolved handoff.
        yield* stopTaskSessionsWithProgress(
          cleanupProgress,
          taskActivityGuard.cleanupTaskSessions({
            workspaceId: input.workspaceId,
            taskSessions: [{ taskId, sessions: stoppedSessions }],
          }),
        );

        yield* runTaskCleanup(
          { taskCleanup, terminalService },
          {
            plan: {
              workspaceId: input.workspaceId,
              taskId,
              removal: {
                targets: {
                  repoPath: effectiveRepoPath,
                  worktreePaths: removedWorktreePaths,
                  branchNames,
                },
                beforeWorktreeRemoval: repoConfig.hooks.beforeWorktreeRemoval,
                environment: repoConfig.environment,
                force: true,
              },
            },
            progress: cleanupProgress,
            operation: "worktree_reset",
          },
        );
        if (canonicalTarget) {
          const restored = yield* backgroundStep(
            { id: "restore", label: "Restore main task worktree" },
            taskCleanup.restoreTaskWorktree({
              worktreePath: canonicalTarget.worktreePath,
              reference: canonicalTarget.restoreReference,
            }),
            (changed) => changed && {},
          );
          if (restored)
            cleanupProgress.completedSteps.push(
              `restored the main task worktree to ${canonicalTarget.restoreReference}`,
            );
        }
      });
      let taskStoreWriteCompleted = false;
      return yield* Effect.gen(function* () {
        yield* resetCheckout;
        yield* backgroundStep(
          { id: "session-records", label: "Unlink affected sessions" },
          taskStore.clearAgentSessionsByRoles({
            ...input,
            roles: [...effect.clearsSessionsOf],
          }),
          () => hasAffectedSessions && {},
        );
        taskStoreWriteCompleted = true;
        if (hasAffectedSessions) cleanupProgress.completedSteps.push("unlinked affected sessions");
        yield* backgroundStep(
          { id: "artifacts", label: "Clear review artifacts" },
          taskStore.clearWorkflowArtifacts({
            ...input,
            codes: resetArtifacts.codes,
          }),
          () => hasReviewArtifacts && {},
        );
        for (const code of resetArtifacts.codes)
          artifactChanges.push(workflowArtifactChange(taskId, code, true));
        if (hasReviewArtifacts) cleanupProgress.completedSteps.push("cleared review artifacts");
        yield* clearTaskResetDelivery(taskStore, completionState, input, current, cleanupProgress);
        return yield* commit;
      }).pipe(
        Effect.catch((error) => {
          // A later effect already reports its own progress.
          if (error instanceof TaskMutationProgressFailure) return Effect.fail(error);
          const decoratedFailure = appendTaskCleanupProgress(error, {
            operation: "worktree_reset",
            ...cleanupProgress,
          });
          const failure = taskStoreWriteCompleted
            ? createTaskMutationProgressFailure(
                "apply-task-event",
                taskId,
                decoratedFailure,
                artifactChanges,
              )
            : decoratedFailure;
          return Effect.fail(failure);
        }),
      );
    }).pipe(mapTaskMutationProgressErrors);
  return reset;
};
