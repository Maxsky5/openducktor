import type { TaskStoreCheck } from "@openducktor/contracts";
import { buildRepoStoreUnavailableDescription } from "../../lib/repo-store-health";
import type { ActiveWorkspace } from "../../types/session-slices";
import { hasTaskBoard } from "../../workspaces/workspace-functions";

/** The last task store check, and the message of a failed check read. */
export type TaskStoreCheckRead = { data: TaskStoreCheck | null; error: string | null };

/**
 * Why task creation is blocked, or null. A failed check read and a task store that is not ready
 * block it. A pending read does not.
 */
export const taskCreationBlockedReason = ({ data, error }: TaskStoreCheckRead): string | null => {
  if (error !== null) return `Could not check the task store. ${error}`;
  if (data !== null && !data.repoStoreHealth.isReady) {
    return buildRepoStoreUnavailableDescription(data.repoStoreHealth);
  }
  return null;
};

export const isKanbanTaskCreationDisabled = (
  activeWorkspace: ActiveWorkspace | null,
  taskStoreCheck: TaskStoreCheckRead,
): boolean =>
  !activeWorkspace ||
  !hasTaskBoard(activeWorkspace) ||
  taskCreationBlockedReason(taskStoreCheck) !== null;
