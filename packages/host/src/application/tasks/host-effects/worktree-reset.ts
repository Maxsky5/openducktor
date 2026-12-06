import { backgroundStep } from "../../operation-progress/background-operation-progress";
import { mapTaskMutationProgressErrors } from "../task-error-mapping";
import { loadTaskSessions } from "../support/task-sessions";
import { requireShared } from "../../workspaces/shared-repo-settings-reads";
import { cleanupSettings } from "../../workspaces/shared-setting-needs";
import { worktreeResetArtifacts } from "@openducktor/workflows";
import { Effect } from "effect";
import { workflowArtifactChange } from "../artifact-changes";
import {
  appendImplementationResetCleanupProgress,
  cleanupImplementationResetActivity as cleanupActivity,
  collectImplementationResetSessionState,
  collectImplementationResetTargets,
  requireImplementationResetActivityGuard as requireActivityGuard,
} from "../support/implementation-reset-targets";
import { requireDependencies } from "../support/required-task-dependencies";
import {
  requireImplementationResetStoreDependencies,
  requireTaskDeleteDependencies,
} from "../support/task-cleanup-dependencies";
import { runTaskLocalCleanup } from "../support/task-cleanup-support";
import { acquireRemovableWorktrees } from "../support/task-worktree-owner-guard";
import {
  createTaskMutationProgressFailure,
  TaskMutationProgressFailure,
} from "../task-mutation-progress-failure";
import {
  clearTaskResetDelivery,
  createTaskCleanupProgressState,
  planTaskResetSteps,
} from "../support/task-cleanup-progress";
import type { TaskServiceUseCaseInput } from "../task-service";
import type { HostEffectHandler } from "./host-effect-registry";

/**
 * The `worktree.reset` host effect. It stops the sessions of the reset roles and the sessions in the
 * task worktree, removes the other worktrees and branches of the reset roles, and restores the task
 * worktree to its start point. Then it clears the sessions of the roles that the effect names
 * (`clearsSessionsOf`), the review artifacts, the pull request link, and the merge record.
 * A failure after the first store write reports the progress with the changed task.
 */
export const createWorktreeResetEffect = ({
  gitPort,
  taskStore,
  taskWorkflows,
  taskActivityGuard,
  settingsConfig,
  systemCommands,
  terminalService,
  worktreeFiles,
  workspaceSettingsService,
  worktreeOwners,
  taskSessionLifecycleCoordinator: coordinator,
  completionState,
}: TaskServiceUseCaseInput): HostEffectHandler => {
  const reset: HostEffectHandler = ({ input, effect, artifactChanges }, commit) =>
    Effect.gen(function* () {
      const { repoPath, taskId } = input;
      const dependencies = yield* requireDependencies(() =>
        requireTaskDeleteDependencies(gitPort, settingsConfig, workspaceSettingsService),
      );
      const storeDependencies = requireImplementationResetStoreDependencies(taskStore);
      const canonicalInputRepo = yield* dependencies.gitPort.canonicalizePath(repoPath);
      yield* coordinator.acquireLifecycle(canonicalInputRepo, [taskId], "reset the worktree");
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
      const repoConfig = yield* requireShared(
        yield* dependencies.workspaceSettingsService.readRepoSettings(input),
        cleanupSettings([current]),
      );
      const effectiveRepoPath = yield* dependencies.gitPort.canonicalizePath(repoConfig.repoPath);
      const {
        managedWorktreeBasePath,
        canonicalWorktree,
        sessionState: canonicalSessionState,
      } = yield* collectImplementationResetSessionState(
        dependencies,
        effect.clearsSessionsOf,
        repoConfig,
        taskId,
        currentSessions,
      );
      const activity = {
        taskActivityGuard,
        workspaceId: input.workspaceId,
        repoPath: effectiveRepoPath,
        taskId,
        sessions: canonicalSessionState.guarded,
      };
      yield* requireActivityGuard(activity);
      const { worktreePaths, canonicalTarget, cleanupTargets } =
        yield* collectImplementationResetTargets(
          { ...dependencies, taskStore },
          {
            workspaceId: input.workspaceId,
            repoPath: effectiveRepoPath,
            repoConfig,
            managedWorktreeBasePath,
            canonicalWorktree: canonicalSessionState.canonicalExists ? canonicalWorktree : null,
            task: current,
            sessions: currentSessions,
            resetRoles: effect.clearsSessionsOf,
          },
        );
      // The canonical worktree stays, so only the removed worktrees count.
      const removedWorktreePaths = yield* acquireRemovableWorktrees(
        { lifecycle: coordinator, worktreeOwners },
        {
          workspaceId: input.workspaceId,
          repoPath: effectiveRepoPath,
          taskId,
          operationLabel: "reset the implementation of",
          lockedPaths: worktreePaths,
          removedPaths: cleanupTargets.worktreePaths,
          confirmed: true,
        },
      );
      const cleanupProgress = createTaskCleanupProgressState();
      yield* cleanupActivity(activity, cleanupProgress);
      let taskStoreWriteCompleted = false;
      return yield* Effect.gen(function* () {
        yield* runTaskLocalCleanup({
          taskStore,
          beforeWorktreeRemoval: {
            commands: repoConfig.hooks.beforeWorktreeRemoval,
            systemCommands,
          },
          workspaceId: input.workspaceId,
          branchNames: cleanupTargets.branchNames,
          gitPort: dependencies.gitPort,
          managedWorktreeBasePath,
          progress: cleanupProgress,
          repoPath: effectiveRepoPath,
          settingsConfig: dependencies.settingsConfig,
          taskIds: [taskId],
          terminalService,
          worktreeCleanupOperation: "worktree_reset",
          worktreeFiles,
          worktreePaths: removedWorktreePaths,
        });
        if (canonicalTarget) {
          const restored = yield* backgroundStep(
            { id: "restore", label: "Restore main task worktree" },
            dependencies.gitPort.restoreWorktreeToReference(
              canonicalTarget.worktreePath,
              canonicalTarget.restoreReference,
            ),
            (changed) => changed && {},
          );
          if (restored)
            cleanupProgress.completedSteps.push(
              `Restored canonical worktree ${canonicalWorktree} to ${canonicalTarget.restoreReference}.`,
            );
        }
        yield* backgroundStep(
          { id: "session-records", label: "Unlink affected sessions" },
          storeDependencies.clearAgentSessionsByRoles({
            ...input,
            repoPath: effectiveRepoPath,
            roles: [...effect.clearsSessionsOf],
          }),
          () => hasAffectedSessions && {},
        );
        taskStoreWriteCompleted = true;
        if (hasAffectedSessions)
          cleanupProgress.completedSteps.push("Cleared the session records of the reset roles.");
        yield* backgroundStep(
          { id: "artifacts", label: "Clear review artifacts" },
          storeDependencies.clearWorkflowArtifacts({
            ...input,
            repoPath: effectiveRepoPath,
            codes: resetArtifacts.codes,
          }),
          () => hasReviewArtifacts && {},
        );
        for (const code of resetArtifacts.codes)
          artifactChanges.push(workflowArtifactChange(taskId, code, true));
        if (hasReviewArtifacts)
          cleanupProgress.completedSteps.push("Cleared the review artifacts.");
        yield* clearTaskResetDelivery(
          storeDependencies,
          completionState,
          { ...input, repoPath: effectiveRepoPath },
          current,
          cleanupProgress,
        );
        return yield* commit;
      }).pipe(
        Effect.catch((error) => {
          // A later effect already reports its own progress.
          if (error instanceof TaskMutationProgressFailure) return Effect.fail(error);
          const decoratedFailure = appendImplementationResetCleanupProgress(error, cleanupProgress);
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
