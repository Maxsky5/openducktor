import type { TaskWorkflow } from "@openducktor/workflows";
import { Effect } from "effect";
import { requireCheckout } from "../../../domain/workspace-checkout";
import { HostDependencyError } from "../../../effect/host-errors";
import type { TaskRecord } from "../../../ports/task-repository-ports";
import { requireShared } from "../../workspaces/shared-repo-settings-reads";
import { cleanupSettings } from "../../workspaces/shared-setting-needs";
import type { TaskServiceUseCaseInput } from "../task-service";
import { taskCleanupRunner } from "../worktrees/task-placement";
import { requireDependencies } from "./required-task-dependencies";
import { requireTaskDeleteDependencies } from "./task-cleanup-dependencies";
import { planTaskCleanup } from "./task-cleanup-plan";
import {
  stopTaskSessionsWithProgress,
  type TaskCleanupProgressState,
} from "./task-cleanup-progress";
import { cleanupSessionDirectories, taskCleanupRoles } from "./task-cleanup-roles";
import { loadTaskSessions } from "./task-sessions";

/** Delete and reset stop sessions only after the owner check. A task without a runner has no checkout to clean. */
export const prepareManagedTaskCleanup = (
  {
    gitPort,
    settingsConfig,
    workspaceSettingsService,
    taskStore,
    taskActivityGuard,
    taskCleanup,
    taskSessionLifecycleCoordinator,
    worktreeOwners,
  }: TaskServiceUseCaseInput,
  {
    workspaceId,
    task,
    workflow,
    operation,
    progress,
  }: {
    workspaceId: string;
    task: TaskRecord;
    workflow: TaskWorkflow;
    operation: "delete" | "reset";
    progress: TaskCleanupProgressState;
  },
) =>
  Effect.gen(function* () {
    if (!taskCleanupRunner(task)) {
      return {
        plan: null,
        workflowRoles: taskCleanupRoles(workflow, []),
        hasWorkflowSessions: false,
      };
    }
    const taskId = task.id;
    const dependencies = yield* requireDependencies(() =>
      requireTaskDeleteDependencies(gitPort, settingsConfig, workspaceSettingsService),
    );
    const sessions = yield* loadTaskSessions(taskStore, { workspaceId, taskId });
    const hasWorkflowSessions = sessions.length > 0;
    if (hasWorkflowSessions && !taskActivityGuard) {
      return yield* new HostDependencyError({
        dependency: "taskActivityGuard",
        operation: `task_${operation}`,
        message: `task_${operation} requires runtime session activity checks for tasks with workflow sessions.`,
        details: { workspaceId, taskId },
      });
    }
    const workflowRoles = taskCleanupRoles(workflow, sessions);
    const repoConfig = yield* requireShared(
      yield* dependencies.workspaceSettingsService.readRepoSettings({ workspaceId }),
      cleanupSettings([task]),
    );
    const { repoPath: checkoutRepoPath } = yield* requireCheckout(repoConfig);
    const branchOperationLabel = operation === "reset" ? "reset task" : "delete";
    const plan = yield* planTaskCleanup(
      { taskCleanup, lifecycle: taskSessionLifecycleCoordinator, worktreeOwners },
      {
        repoConfig,
        checkoutRepoPath,
        task,
        worktrees: {
          kind: "managed",
          operationLabel: branchOperationLabel,
          sessionDirectories: cleanupSessionDirectories(sessions, workflowRoles),
        },
        operationLabel: operation,
        branchOperationLabel,
      },
    );
    if (hasWorkflowSessions && taskActivityGuard) {
      yield* stopTaskSessionsWithProgress(
        progress,
        taskActivityGuard.cleanupTaskSessions({
          workspaceId,
          taskSessions: [{ taskId, sessions }],
        }),
      );
    }
    return { plan, workflowRoles, hasWorkflowSessions };
  });
