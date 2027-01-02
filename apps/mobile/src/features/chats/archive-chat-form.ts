import type { WorkspaceRecord, WorkspaceSession } from "@openducktor/contracts";
import type { ArchiveWorkspaceSessionInput } from "@openducktor/frontend-core/workspace-sessions/use-archive-workspace-session";
import {
  ARCHIVE_CHAT_TEXT,
  canArchiveWorkspaceSession,
  effectiveWorktreeRemoval,
  isWorktreeChat,
  type SessionFolderArchivePlan,
  sessionFolderArchivePlan,
  sharedWorktreeNotice,
  taskWorktreeNotice,
  type WorkspaceSessionArchivePreviewRead,
  type WorktreeArchiveNotice,
  type WorktreeArchiveWarning,
  worktreeArchiveConfirmation,
  worktreeArchiveNotice,
  worktreeArchiveWarnings,
} from "@openducktor/frontend-core/workspace-sessions/workspace-session-archive-plan";

export type ArchiveChatForm = {
  /** The folder choice of a No project session, which replaces the worktree choice, or null. */
  sessionFolder: SessionFolderArchivePlan | null;
  /** Only a chat in its own worktree offers to remove the worktree and its branch. */
  offersWorktreeRemoval: boolean;
  /** The removal that the archive does: off while other chats or tasks need the worktree. */
  removeWorktree: boolean;
  /** Names the saved chats that keep the worktree, or null when no other chat needs it. */
  sharedNotice: string | null;
  /** Names the open tasks that keep the worktree, or null when no task needs it. */
  taskNotice: string | null;
  canArchive: boolean;
  /** The confirm button reads as destructive while it deletes a worktree or a session folder. */
  destructive: boolean;
  notice: WorktreeArchiveNotice;
  warnings: WorktreeArchiveWarning[];
};

/** The archive sheet follows the desktop archive dialog rules. */
export const archiveChatForm = ({
  record,
  wantsRemoval,
  preview,
  isArchiving,
}: {
  record: WorkspaceSession;
  /** The switch choice. A worktree or a session folder that other chats or tasks need stays anyway. */
  wantsRemoval: boolean;
  preview: WorkspaceSessionArchivePreviewRead;
  isArchiving: boolean;
}): ArchiveChatForm => {
  const offersWorktreeRemoval = isWorktreeChat(record);
  const removeWorktree = effectiveWorktreeRemoval(wantsRemoval, preview);
  const sessionFolder = sessionFolderArchivePlan(record, wantsRemoval, preview);
  const deletesSessionFolder = sessionFolder?.deletes ?? false;
  return {
    sessionFolder,
    offersWorktreeRemoval,
    removeWorktree,
    sharedNotice: offersWorktreeRemoval ? sharedWorktreeNotice(preview) : null,
    taskNotice: offersWorktreeRemoval ? taskWorktreeNotice(preview) : null,
    canArchive: canArchiveWorkspaceSession({
      record,
      removeWorktree,
      deletesSessionFolder,
      preview,
      isArchiving,
    }),
    destructive: deletesSessionFolder || (offersWorktreeRemoval && removeWorktree),
    notice: offersWorktreeRemoval
      ? worktreeArchiveNotice(removeWorktree, preview)
      : { kind: "keep", text: ARCHIVE_CHAT_TEXT.repositoryFilesStay },
    warnings: offersWorktreeRemoval ? worktreeArchiveWarnings(removeWorktree, preview.data) : [],
  };
};

/**
 * The archive request. The user saw that archiving stops the running work of the chat, so the
 * request confirms the stop.
 */
export const archiveChatInput = ({
  workspace,
  record,
  wantsRemoval,
  preview,
}: {
  workspace: Pick<WorkspaceRecord, "workspaceId">;
  record: WorkspaceSession;
  wantsRemoval: boolean;
  preview: WorkspaceSessionArchivePreviewRead;
}): ArchiveWorkspaceSessionInput => {
  const removes =
    isWorktreeChat(record) &&
    !preview.isFetching &&
    effectiveWorktreeRemoval(wantsRemoval, preview);
  return {
    workspaceId: workspace.workspaceId,
    runnerId: record.runnerId,
    sessionId: record.id,
    confirmStop: true,
    removeWorktree: removes,
    worktreeConfirmation: worktreeArchiveConfirmation(record, removes, preview),
    removeSessionFolder: sessionFolderArchivePlan(record, wantsRemoval, preview)
      ?.removeSessionFolder,
  };
};
