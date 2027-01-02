import type {
  WorkspaceSession,
  WorkspaceSessionArchiveInput,
  WorkspaceSessionArchivePreview,
  WorktreeChatOwner,
} from "@openducktor/contracts";
import { leftoverFilesLine } from "../lib/leftover-files-line";

/**
 * Archive rules for a chat. The archive form itself is the consent to stop the running work of
 * the chat, so the archive request always confirms the stop. Each client renders these decisions
 * and words with its own controls.
 */
export const ARCHIVE_CHAT_TEXT = {
  title: "Archive session",
  description: "Move this session to Archived sessions. You can restore it later.",
  stopsWorkAndSideChats:
    "Archiving stops this session and its side chats, subagents, terminals, and development servers. You can read the history in Archived sessions.",
  stopsWork:
    "Archiving stops the terminals, development servers, and running agent of this session. Its history stays available in Archived sessions.",
  repositoryFilesStay: "Your repository files will stay on disk.",
  removeWorktree: "Remove worktree and branch",
  deleteSessionFolder: "Delete session folder",
  checkingWorktree: "Loading worktree details…",
  checkingSessionFolder: "Loading folder details…",
  retryCheck: "Retry check",
  confirm: "Archive session",
  confirming: "Archiving…",
} as const;

/** The archive preview read as the archive form uses it. */
export type WorkspaceSessionArchivePreviewRead = {
  data: WorkspaceSessionArchivePreview | undefined;
  isSuccess: boolean;
  isFetching: boolean;
};

export type WorktreeArchiveConfirmation = NonNullable<
  WorkspaceSessionArchiveInput["worktreeConfirmation"]
>;

/** Only a chat in its own worktree offers worktree removal. Removal starts turned on. */
export const isWorktreeChat = (record: WorkspaceSession): boolean =>
  record.executionTarget.kind === "local_worktree";

/** Only a No project session offers the deletion of its folder. Deletion starts turned off. */
export const isSessionFolderChat = (record: WorkspaceSession): boolean =>
  record.executionTarget.kind === "session_folder";

/** True when the archive form needs the archive preview of the host. */
export const needsArchivePreview = (record: WorkspaceSession): boolean =>
  isWorktreeChat(record) || isSessionFolderChat(record);

/** The saved chats that need the worktree of this chat for files or history. */
const worktreeSharedWith = (preview: WorkspaceSessionArchivePreviewRead) =>
  preview.data?.sharedWith ?? [];

/** The open tasks that need the worktree of this chat. */
const worktreeTaskOwners = (preview: WorkspaceSessionArchivePreviewRead) =>
  preview.data?.taskOwners ?? [];

/** True when other saved chats or open tasks need the worktree, so it stays. */
const isWorktreeNeeded = (preview: WorkspaceSessionArchivePreviewRead): boolean =>
  worktreeSharedWith(preview).length > 0 || worktreeTaskOwners(preview).length > 0;

/** A worktree stays when other saved chats or open tasks need it. */
export const effectiveWorktreeRemoval = (
  wantsRemoval: boolean,
  preview: WorkspaceSessionArchivePreviewRead,
): boolean => wantsRemoval && !isWorktreeNeeded(preview);

/** Names the saved chats that keep the worktree, or null when no other chat needs it. */
export const sharedWorktreeNotice = (
  preview: WorkspaceSessionArchivePreviewRead,
): string | null => {
  const sharedWith = worktreeSharedWith(preview);
  if (sharedWith.length === 0) return null;
  return `This worktree stays because these saved sessions need it for files or history: ${sharedWith.map((owner) => owner.title).join(", ")}.`;
};

/** Names the open tasks that keep the worktree, or null when no task needs it. */
export const taskWorktreeNotice = (preview: WorkspaceSessionArchivePreviewRead): string | null => {
  const taskOwners = worktreeTaskOwners(preview);
  if (taskOwners.length === 0) return null;
  return `This worktree stays because these tasks need it: ${taskOwners.map((task) => `${task.title} (${task.taskId})`).join(", ")}.`;
};

/**
 * A chat archives after the worktree check ends. Worktree removal needs a preview that names the
 * branch to delete. A session folder needs the check only for its deletion.
 */
export const canArchiveWorkspaceSession = ({
  record,
  removeWorktree,
  deletesSessionFolder = false,
  preview,
  isArchiving,
}: {
  record: WorkspaceSession;
  removeWorktree: boolean;
  /** `deletes` of the session folder plan. */
  deletesSessionFolder?: boolean;
  preview: WorkspaceSessionArchivePreviewRead;
  isArchiving: boolean;
}): boolean => {
  if (isArchiving) return false;
  if (!isWorktreeChat(record)) return !deletesSessionFolder || !preview.isFetching;
  // A refresh keeps the choice but must finish before confirmation.
  if (preview.isFetching) return false;
  if (!removeWorktree) return true;
  return preview.isSuccess && preview.data !== undefined && preview.data.branchName !== null;
};

/** The host deletes only the worktree and branch that the user saw in the form. */
export const worktreeArchiveConfirmation = (
  record: WorkspaceSession,
  removeWorktree: boolean,
  preview: WorkspaceSessionArchivePreviewRead,
): WorktreeArchiveConfirmation | undefined => {
  const branchName = preview.data?.branchName;
  if (!removeWorktree || !branchName) return undefined;
  return { workingDirectory: record.executionTarget.workingDirectory, branchName };
};

export type WorktreeArchiveNotice =
  | { kind: "keep"; text: string }
  | { kind: "no_branch"; text: string }
  /** The branch name is null until the preview names it. */
  | { kind: "delete_branch"; branchName: string | null; consequence: string };

export const worktreeArchiveNotice = (
  removeWorktree: boolean,
  preview: WorkspaceSessionArchivePreviewRead,
): WorktreeArchiveNotice => {
  if (!removeWorktree) {
    let text = "The worktree and its branch will stay on disk.";
    if (preview.data?.worktreeExists === false) {
      text =
        preview.data.branchName === null
          ? "The worktree is missing. Restore the worktree at this path before restoring the session."
          : "The worktree is missing. Restoring this session creates a new worktree from its target branch.";
    }
    const leftoverFileCount = preview.data?.leftoverFileCount ?? 0;
    if (leftoverFileCount > 0) text = leftoverFilesLine("session", leftoverFileCount, false);
    return { kind: "keep", text };
  }
  if (preview.isSuccess && preview.data?.branchName === null) {
    return {
      kind: "no_branch",
      text: "No branch is attached. Turn off worktree removal to archive this session.",
    };
  }
  return {
    kind: "delete_branch",
    branchName: preview.data?.branchName ?? null,
    consequence:
      "will be deleted. Commits that exist only on this branch may be lost. Restoring this session creates a fresh worktree from its target branch. It does not recover deleted changes.",
  };
};

export type WorktreeArchiveWarning = {
  kind: "local_changes" | "worktree_missing";
  text: string;
};

/** Warnings about data that worktree removal deletes or cannot find. */
export const worktreeArchiveWarnings = (
  removeWorktree: boolean,
  preview: WorkspaceSessionArchivePreview | undefined,
): WorktreeArchiveWarning[] => {
  if (!removeWorktree || !preview) return [];
  const warnings: WorktreeArchiveWarning[] = [];
  if (preview.hasUncommittedChanges) {
    warnings.push({
      kind: "local_changes",
      text:
        preview.leftoverFileCount === undefined
          ? "This worktree has local changes. Removing it will permanently discard them, including untracked files."
          : leftoverFilesLine("session", preview.leftoverFileCount, true),
    });
  }
  if (!preview.worktreeExists) {
    warnings.push({
      kind: "worktree_missing",
      text:
        preview.branchName === null
          ? "The worktree is already missing."
          : "The worktree is already missing. Archiving will finish removing its branch if it still exists.",
    });
  }
  return warnings;
};

/** What the archive form of a No project session shows and sends. */
export type SessionFolderArchivePlan = {
  /** The folder of the session. The form shows it. */
  directory: string;
  /** False until the check ends, without the folder, and while an active session uses it. */
  canDelete: boolean;
  /** The effective choice. */
  deletes: boolean;
  /** What happens to the files. It names the active sessions that protect the folder. */
  notice: string;
  /** Names the archived sessions that use the folder, or null. A deletion makes it a warning. */
  archivedNotice: string | null;
  /** The field of the archive input. */
  removeSessionFolder: WorkspaceSessionArchiveInput["removeSessionFolder"];
};

/** A sentence that names saved sessions. `one` or `many` starts it. */
export const namingSessions = (
  chats: readonly WorktreeChatOwner[],
  { one, many }: { one: string; many: string },
): string => {
  const names = chats.map(({ title }) => `“${title}”`).join(", ");
  // A title from a first message often ends with its own punctuation.
  return `${chats.length === 1 ? one : many}: ${names}${/[.!?…]”$/.test(names) ? "" : "."}`;
};

const sessionFolderNotice = (
  deletes: boolean,
  activeSessions: readonly WorktreeChatOwner[],
  isMissing: boolean,
): string => {
  if (activeSessions.length > 0)
    return namingSessions(activeSessions, {
      one: "The session folder stays, because this active session uses it",
      many: "The session folder stays, because these active sessions use it",
    });
  if (isMissing)
    return "The session folder is missing. Restoring this session creates an empty folder at the same path.";
  return deletes
    ? "The folder and all its files will be deleted. The deleted files cannot be recovered. Restoring this session creates an empty folder at the same path."
    : "The session folder and its files will stay on disk. Restoring this session opens the same folder with its files.";
};

const archivedFolderNotice = (
  deletes: boolean,
  archivedSessions: readonly WorktreeChatOwner[],
): string | null => {
  if (archivedSessions.length === 0) return null;
  if (!deletes)
    return namingSessions(archivedSessions, {
      one: "This archived session also uses the folder",
      many: "These archived sessions also use the folder",
    });
  const lost = namingSessions(archivedSessions, {
    one: "This archived session loses its files too",
    many: "These archived sessions lose their files too",
  });
  return `${lost} A restore gives an empty folder.`;
};

/** The plan of a No project session, or null for a session of a repository workspace. */
export const sessionFolderArchivePlan = (
  record: WorkspaceSession,
  wantsDeletion: boolean,
  { data }: WorkspaceSessionArchivePreviewRead,
): SessionFolderArchivePlan | null => {
  if (!isSessionFolderChat(record)) return null;
  const { workingDirectory } = record.executionTarget;
  const activeSessions = data?.sharedWith ?? [];
  const canDelete = data?.worktreeExists === true && activeSessions.length === 0;
  const deletes = wantsDeletion && canDelete;
  return {
    directory: workingDirectory,
    canDelete,
    deletes,
    notice: sessionFolderNotice(deletes, activeSessions, data?.worktreeExists === false),
    archivedNotice: archivedFolderNotice(deletes, data?.archivedWith ?? []),
    removeSessionFolder: deletes ? { workingDirectory } : undefined,
  };
};
