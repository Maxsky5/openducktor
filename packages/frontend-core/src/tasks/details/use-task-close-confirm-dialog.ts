import type { TaskCard as WireTaskCard } from "@openducktor/contracts";
import type { OnTaskCommitted } from "../workflow/task-workflow-continuation";
import type { ResolvedTaskCard as TaskCard } from "@openducktor/workflows";
import type { CloseTaskOptions } from "../../types/task-close";
import type { TaskConfirmDialogState } from "./task-confirm-dialog-types";
import { useTaskAsyncConfirmDialog } from "./use-task-async-confirm-dialog";
import {
  closeChoiceState,
  type TaskCloseImpact,
  useTaskCloseChoice,
  useTaskCloseImpact,
  useTaskCloseLoader,
} from "./use-task-close-impact";
import { useConfirmedImpact } from "./use-confirmed-impact";

type CloseTaskRun = (taskId: string, options: CloseTaskOptions) => Promise<WireTaskCard>;

export type TaskCloseConfirmDialogModel = Omit<TaskConfirmDialogState, "impact"> & {
  impact: TaskCloseImpact;
  /** The reads still run, so the dialog shows its one loader in place of the content. */
  isPreparing: boolean;
  /** Null while the default choice loads. */
  removeWorktree: boolean | null;
  onRemoveWorktreeChange: (removeWorktree: boolean) => void;
  confirmDisabled: boolean;
  /** Confirm waits only for reads that run behind the shown content. */
  isRefreshing: boolean;
};

export type UseTaskCloseConfirmDialogResult = {
  openDialog: (onCommitted?: OnTaskCommitted) => void;
  dialog: TaskCloseConfirmDialogModel;
};

type UseTaskCloseConfirmDialogOptions = {
  task: Pick<TaskCard, "id" | "title" | "removeWorktreeOnClose" | "runnerId">;
  /** The dialog can open only while this is true. The details sheet passes its open state. */
  enabled: boolean;
  initiallyOpen?: boolean;
  /** The close. Without it, Confirm does nothing. */
  run: CloseTaskRun | undefined;
  onSucceeded: () => void;
  onCommitted?: OnTaskCommitted | undefined;
};

/** The shared close confirmation of a task, with its cleanup choice. */
export function useTaskCloseConfirmDialog({
  task,
  enabled,
  initiallyOpen = false,
  run,
  onSucceeded,
  onCommitted,
}: UseTaskCloseConfirmDialogOptions): UseTaskCloseConfirmDialogResult {
  const { removeWorktree, onRemoveWorktreeChange, resetChoice } = useTaskCloseChoice(
    task.removeWorktreeOnClose,
  );
  const { openDialog, dialog } = useTaskAsyncConfirmDialog({
    enabled,
    initiallyOpen,
    scopeKey: task.id,
    run: run && removeWorktree !== null ? () => run(task.id, { removeWorktree }) : undefined,
    onSucceeded,
    onCommitted,
  });
  const impact = useConfirmedImpact(useTaskCloseImpact({ task, enabled: dialog.open }), dialog);
  const isPreparing = useTaskCloseLoader(impact, removeWorktree);
  const choice = closeChoiceState(impact, removeWorktree);
  return {
    openDialog: (onCommitted) => {
      resetChoice();
      openDialog(onCommitted);
    },
    dialog: {
      ...dialog,
      impact,
      isPreparing,
      removeWorktree,
      onRemoveWorktreeChange,
      // Confirm waits for the loader, so the user sees what the close does first.
      confirmDisabled: isPreparing || dialog.operation.isPending || choice.blocked,
      isRefreshing: !isPreparing && !dialog.operation.isPending && choice.isRefreshing,
    },
  };
}
