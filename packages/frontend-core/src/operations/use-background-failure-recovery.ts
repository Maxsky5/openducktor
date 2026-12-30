import { useClientConnection } from "../connection/client-connection-react";
import { useArchiveWorkspaceSessionKeepingWorktree } from "../workspace-sessions/use-archive-workspace-session";
import { backgroundFailureRecoveryAction } from "./background-operation-presentation";
import type { BackgroundAttempt } from "./background-operation-store";

export type BackgroundFailureRecovery = {
  readonly label: string;
  readonly disabled: boolean;
  readonly run: () => void;
};

/**
 * Resolves the single recovery action for a failed background operation dialog, keeping domain
 * recovery execution and running-target gating out of desktop and mobile dialog shells.
 */
export const useBackgroundFailureRecovery = (
  attempt: BackgroundAttempt | undefined,
  options: {
    readonly onFinishClose?: ((workspaceId: string, taskId: string) => void) | undefined;
  } = {},
): BackgroundFailureRecovery | null => {
  const { backgroundOperations } = useClientConnection();
  const archiveKeepingWorktree = useArchiveWorkspaceSessionKeepingWorktree();
  if (!attempt) return null;
  const action = backgroundFailureRecoveryAction(attempt);
  if (!action) return null;
  if (action.kind === "finish_close") {
    const { onFinishClose } = options;
    if (!onFinishClose || attempt.target.kind !== "task") return null;
    const { workspaceId } = attempt.workspace;
    const { taskId } = attempt.target;
    return {
      label: action.label,
      disabled: false,
      run: () => onFinishClose(workspaceId, taskId),
    };
  }
  return {
    label: action.label,
    disabled: backgroundOperations.isRunning(attempt.workspace, attempt.target),
    run: () => {
      void archiveKeepingWorktree(attempt);
    },
  };
};
