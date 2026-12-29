import type { TaskWorktreeOwnersRead } from "../../queries/use-task-worktree-owners";

/** What a task confirmation shows about the cleanup that its action runs. */
export type TaskConfirmImpact = {
  isLoading: boolean;
  managedWorktreeCount: number;
  /** The files that the action deletes in task folders that Git no longer tracks. */
  leftoverFileCount: number;
  terminalCount: number;
  activeSessionCount: number | null;
  activeSessionCountError: string | null;
  /** The others that need a removed worktree. */
  worktreeOwners: TaskWorktreeOwnersRead;
  error: string | null;
};

/** The confirmed action: whether it runs, and the reason of its last failure. */
type TaskConfirmOperation = {
  isPending: boolean;
  error: string | null;
};

/** The state and handlers that each task confirmation dialog takes. */
export type TaskConfirmDialogState = {
  open: boolean;
  onOpenChange: (nextOpen: boolean) => void;
  onCancel: () => void;
  onConfirm: () => void;
  impact: TaskConfirmImpact;
  operation: TaskConfirmOperation;
};
