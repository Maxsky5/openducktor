import type { ResolvedTaskCard as TaskCard } from "@openducktor/workflows";
import { useQueryClient } from "@tanstack/react-query";
import { useMemo } from "react";
import { useActiveWorkspaceContext } from "../../app-state/app-state-contexts";
import { useEarlyDialogContent } from "../../queries/early-dialog-read";
import { useTaskStopImpact } from "../../queries/use-task-stop-impact";
import { useTaskWorktreeOwners } from "../../queries/use-task-worktree-owners";
import type { TaskConfirmAction } from "../workflow/task-confirm-actions";
import { type EarlyConfirmReads, earlyConfirmReads } from "../workflow/task-dialog-reads";
import { buildTaskConfirmImpact } from "./task-cleanup-impact-model";
import { useConfirmedImpact } from "./use-confirmed-impact";
import { useTaskCleanupImpact } from "./use-task-cleanup-impact";
import type { TaskConfirmDialogState, TaskConfirmImpact } from "./task-confirm-dialog-types";
import { useTaskAsyncConfirmDialog } from "./use-task-async-confirm-dialog";

type UseTaskConfirmDialogOptions<Result> = {
  action: TaskConfirmAction;
  task: TaskCard | null;
  /** The dialog can open only while this is true. The details sheet passes its open state. */
  enabled: boolean;
  initiallyOpen?: boolean;
  /** The action. Without it, Confirm does nothing. */
  run: ((taskId: string) => Promise<Result>) | undefined;
  onSucceeded: () => void;
  onCommitted?: ((result: Result) => Promise<void>) | undefined;
  taskCleanupImpactHook?: typeof useTaskCleanupImpact;
  taskStopImpactHook?: typeof useTaskStopImpact;
  taskWorktreeOwnersHook?: typeof useTaskWorktreeOwners;
};

export type TaskConfirmDialog<Result = unknown> = {
  openDialog: (onCommitted?: (result: Result) => Promise<void>) => void;
  dialog: TaskConfirmDialogState;
};

/** One confirmation of a task action, with the cleanup that the action runs. */
export function useTaskConfirmDialog<Result>({
  action,
  task,
  enabled,
  initiallyOpen = false,
  run,
  onSucceeded,
  onCommitted,
  taskCleanupImpactHook = useTaskCleanupImpact,
  taskStopImpactHook = useTaskStopImpact,
  taskWorktreeOwnersHook = useTaskWorktreeOwners,
}: UseTaskConfirmDialogOptions<Result>): TaskConfirmDialog<Result> {
  const taskId = task?.id ?? null;
  const impactTasks = useMemo(() => (task ? [task] : []), [task]);
  const impactTaskIds = useMemo(() => impactTasks.map(({ id }) => id), [impactTasks]);
  const { openDialog, dialog } = useTaskAsyncConfirmDialog({
    enabled,
    initiallyOpen,
    scopeKey: taskId,
    run: taskId && run ? () => run(taskId) : undefined,
    onSucceeded,
    onCommitted,
  });
  const loadImpact = dialog.open && run !== undefined;
  const cleanup = taskCleanupImpactHook(impactTasks, loadImpact);
  const stop = taskStopImpactHook({
    taskIds: impactTaskIds,
    preview: { operation: action },
    enabled: loadImpact,
  });
  const owners = taskWorktreeOwnersHook({
    taskIds: impactTaskIds,
    preview: { operation: action },
    enabled: loadImpact,
  });

  const current = buildTaskConfirmImpact(cleanup, stop, owners);
  const queryClient = useQueryClient();
  const { activeWorkspace } = useActiveWorkspaceContext();
  const early = useEarlyDialogContent(loadImpact, current.isLoading, () =>
    earlyConfirmReads(queryClient, activeWorkspace, task, { operation: action }),
  );
  const impact = useConfirmedImpact(early ? earlyImpactOf(early) : current, dialog);

  return { openDialog, dialog: { ...dialog, impact } };
}

/** The early content of the dialog. Confirm waits for the reads that run behind it. */
const earlyImpactOf = ({ cleanup, stop, owners }: EarlyConfirmReads): TaskConfirmImpact => ({
  ...buildTaskConfirmImpact(cleanup, stop, owners),
  isLoading: false,
  isRefreshing: true,
  isLoadingStopImpact: false,
});
