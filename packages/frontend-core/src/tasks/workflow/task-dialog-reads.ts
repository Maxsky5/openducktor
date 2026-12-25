import type { ResolvedTaskCard as TaskCard } from "@openducktor/workflows";
import { type QueryClient, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useActiveWorkspaceContext } from "../../app-state/app-state-contexts";
import { agentSessionListQueryOptions } from "../../queries/agent-sessions";
import { taskWorktreeQueryOptions } from "../../queries/build-runtime";
import { hasEarlyDialogRead, startEarlyDialogRead } from "../../queries/early-dialog-read";
import { repositoryGitProviderContextQueryOptions } from "../../queries/git-provider-context";
import {
  localGitProviderQueryOptions,
  taskApprovalContextQueryOptions,
} from "../../queries/task-approval";
import { taskMergeStatusQueryOptions } from "../../queries/task-merge-status";
import { taskStopImpactQueryOptions } from "../../queries/task-stop-impact";
import { taskWorktreeCleanupImpactQueryOptions } from "../../queries/task-worktree-cleanup-impact";
import { taskWorktreeOwnersQueryOptions } from "../../queries/task-worktree-owners";
import { terminalListByFilterQueryOptions } from "../../queries/terminals";
import type { ActiveWorkspace } from "../../types/session-slices";
import { taskRunnerId } from "../../workspaces/workspace-runner";
import type { CoreTaskAction } from "./core-task-actions";
import type { TaskConfirmAction } from "./task-confirm-actions";

/** A task action of a control: a workflow action, a core action, or Delete Task. */
export type TaskActionTarget =
  | { kind: "workflow"; action: string }
  | { kind: "core"; action: Pick<CoreTaskAction, "confirmation"> }
  | { kind: "delete" };

/** A dialog of a task action that can use early reads. */
export type TaskDialog =
  | { kind: "approval" }
  | { kind: "close" }
  | { kind: "confirm"; action: TaskConfirmAction }
  | { kind: "reset_implementation"; eventId: string };

type TaskDialogTask = Pick<TaskCard, "id" | "runnerId">;

/** One step for each read of a dialog. */
type ReadStep = typeof startEarlyDialogRead | typeof hasEarlyDialogRead;

/** Starts the reads of the dialog that a task action opens, before the user runs the action. */
export function startTaskDialogReads(
  queryClient: QueryClient,
  workspace: ActiveWorkspace,
  task: TaskCard,
  target: TaskActionTarget,
): void {
  const dialog = targetDialog(task, target);
  if (dialog) runTaskDialogReads(queryClient, workspace, task, dialog, startEarlyDialogRead);
}

/** Whether each read of the dialog has an early result that the dialog can show when it opens. */
export const hasTaskDialogReads = (
  queryClient: QueryClient,
  workspace: ActiveWorkspace,
  task: TaskDialogTask,
  dialog: TaskDialog,
): boolean => {
  const results = runTaskDialogReads(queryClient, workspace, task, dialog, hasEarlyDialogRead);
  return results.length > 0 && results.every((result) => result === true);
};

/**
 * Whether an open confirmation shows its content while its reads run. The early reads at the
 * opening decide it, and it stays until the dialog closes, so no loader replaces shown content.
 */
export function useShowsEarlyReads(
  isOpen: boolean,
  task: TaskDialogTask | null,
  dialog: TaskDialog | null,
): boolean {
  const queryClient = useQueryClient();
  const { activeWorkspace } = useActiveWorkspaceContext();
  const [opening, setOpening] = useState<{ showsEarlyReads: boolean } | null>(null);
  if (!isOpen) {
    if (opening) setOpening(null);
    return false;
  }
  if (opening) return opening.showsEarlyReads;
  const showsEarlyReads =
    activeWorkspace !== null &&
    task !== null &&
    dialog !== null &&
    hasTaskDialogReads(queryClient, activeWorkspace, task, dialog);
  setOpening({ showsEarlyReads });
  return showsEarlyReads;
}

/** An action without a dialog that can use early reads gives null. */
function targetDialog(task: TaskCard, target: TaskActionTarget): TaskDialog | null {
  if (target.kind === "delete") return { kind: "confirm", action: "delete" };
  if (target.kind === "core") {
    const { confirmation } = target.action;
    return confirmation === "close" ? { kind: "close" } : { kind: "confirm", action: confirmation };
  }
  const action = task.taskWorkflow.action(target.action);
  if (action.kind === "approval") return { kind: "approval" };
  return action.kind === "event" && task.taskWorkflow.worktreeReset(action.eventId)
    ? { kind: "reset_implementation", eventId: action.eventId }
    : null;
}

/** Runs one step for each read that the open dialog makes. */
function runTaskDialogReads(
  queryClient: QueryClient,
  workspace: ActiveWorkspace,
  task: TaskDialogTask,
  dialog: TaskDialog,
  step: ReadStep,
): (boolean | void)[] {
  const { workspaceId } = workspace;
  const taskIds = [task.id];
  const terminals = terminalListByFilterQueryOptions({
    runnerId: taskRunnerId(task, workspace),
    filter: { kind: "task", workspaceId, taskId: task.id },
  });
  if (dialog.kind === "confirm" || dialog.kind === "reset_implementation") {
    const preview =
      dialog.kind === "confirm"
        ? { operation: dialog.action }
        : { operation: dialog.kind, eventId: dialog.eventId };
    return [
      step(queryClient, agentSessionListQueryOptions({ workspaceId }, task.id)),
      step(queryClient, taskWorktreeQueryOptions({ workspaceId, taskId: task.id })),
      step(queryClient, terminals),
      step(queryClient, taskStopImpactQueryOptions({ workspaceId, taskIds, preview })),
      step(queryClient, taskWorktreeOwnersQueryOptions({ workspaceId, taskIds, preview })),
    ];
  }
  // A check of a configured Git provider can call the provider. The approval waits for that check
  // with its loader, so early reads help only a workspace without a provider.
  const provider = repositoryGitProviderContextQueryOptions({ workspaceId });
  if (dialog.kind === "approval" && queryClient.getQueryData(provider.queryKey) !== null) return [];
  const preview = { operation: "close" as const };
  return [
    step(queryClient, taskWorktreeCleanupImpactQueryOptions({ workspaceId, taskId: task.id })),
    step(queryClient, terminals),
    step(queryClient, taskWorktreeOwnersQueryOptions({ workspaceId, taskIds, preview })),
    step(queryClient, taskStopImpactQueryOptions({ workspaceId, taskIds, preview })),
    step(queryClient, taskMergeStatusQueryOptions({ workspaceId })),
    ...(dialog.kind === "approval"
      ? [
          step(queryClient, taskApprovalContextQueryOptions({ workspaceId }, task.id)),
          step(queryClient, localGitProviderQueryOptions({ workspaceId })),
        ]
      : []),
  ];
}
