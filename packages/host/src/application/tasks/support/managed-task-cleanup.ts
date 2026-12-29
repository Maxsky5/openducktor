import type { TaskWorkflow } from "@openducktor/workflows";
import { Effect } from "effect";
import { requireCheckout } from "../../../domain/workspace-checkout";
import type { TaskRecord } from "../../../ports/task-repository-ports";
import { requireShared } from "../../workspaces/shared-repo-settings-reads";
import { cleanupSettings } from "../../workspaces/shared-setting-needs";
import type { TaskServiceUseCaseInput } from "../task-service";
import { taskCleanupRunner } from "../worktrees/task-placement";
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
    const sessions = yield* loadTaskSessions(taskStore, { workspaceId, taskId });
    const hasWorkflowSessions = sessions.length > 0;
    const workflowRoles = taskCleanupRoles(workflow, sessions);
    const repoConfig = yield* requireShared(
      yield* workspaceSettingsService.readRepoSettings({ workspaceId }),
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
    if (hasWorkflowSessions) {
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
