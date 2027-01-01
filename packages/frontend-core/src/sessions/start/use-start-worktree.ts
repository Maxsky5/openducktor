import {
  TASK_WORKTREE_RESTORE_CAPABILITY,
  type TaskWorktreeRecoveryInput,
} from "@openducktor/contracts";
import { useCallback } from "react";
import { useClientConnection } from "../../connection/client-connection-react";
import { useHostCapability } from "../../connection/use-host-capability";
import { restoreSourceName, useWorktreeRestorer } from "../../git/task/use-task-worktree-recovery";

/** Restores the missing worktree of a task before its next session starts. */
export function useStartWorktree() {
  const {
    host: { client },
    feedback,
  } = useClientConnection();
  const canRestore = useHostCapability(TASK_WORKTREE_RESTORE_CAPABILITY);
  const { restore, choice } = useWorktreeRestorer();
  /** Resolves false when the user cancels the branch question. */
  const ensureWorktree = useCallback(
    async (input: TaskWorktreeRecoveryInput): Promise<boolean> => {
      if (!canRestore || !(await client.taskWorktreeRecoveryRequired(input))) return true;
      const source = await restore(input.workspaceId, input.taskId);
      if (!source) return false;
      // A new branch already has the consent of the user.
      if (source.kind !== "target")
        feedback.show("info", "Worktree restored", {
          description: `From ${restoreSourceName(source)}`,
        });
      return true;
    },
    [canRestore, client, feedback, restore],
  );
  return { ensureWorktree, worktreeChoice: choice };
}
