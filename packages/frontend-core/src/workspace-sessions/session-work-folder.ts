import type { WorkspaceSession, WorkspaceSessionExecutionTarget } from "@openducktor/contracts";
import { hasRepository } from "../workspaces/workspace-functions";
import type {
  WorkspaceSessionDraft,
  WorkspaceSessionDraftOptions,
} from "../drafts/new-workspace-session-draft-store";

/**
 * A session, or the draft that starts it. The session takes the ID of its draft. The draft leaves
 * its text out, so typing does not change the subject.
 */
export type SessionSubject =
  | { kind: "session"; record: WorkspaceSession }
  | { kind: "draft"; draft: Pick<WorkspaceSessionDraft, "id" | "workspaceId" | "options"> };

export const sessionSubjectId = (subject: SessionSubject): string =>
  subject.kind === "session" ? subject.record.id : subject.draft.id;

/** The folder of the Files tab, the Diffs tab, the file search, and each new terminal. */
export type SessionWorkFolder =
  | {
      kind: "available";
      directory: string;
      /** `session_folder` is the folder of a No project session. Its tools read no Git. */
      checkout: "repository" | "worktree" | "session_folder";
    }
  | { kind: "unavailable"; reason: string };

export const workFolderDirectory = (folder: SessionWorkFolder): string | null =>
  folder.kind === "available" ? folder.directory : null;

/** What the Files and Terminal panels of a No project draft show. */
export const SESSION_FOLDER_TOOLS_REASON = "Files and terminals open after the first message.";
/** Why a No project draft has no file mentions. */
export const SESSION_FOLDER_MENTIONS_REASON =
  "File mentions are available after the first message.";

const CHECKOUT_OF_TARGET = {
  local_repo_root: "repository",
  local_worktree: "worktree",
  session_folder: "session_folder",
} as const satisfies Record<WorkspaceSessionExecutionTarget["kind"], string>;

/** The saved folder of a session. */
const savedSessionWorkFolder = ({ executionTarget }: WorkspaceSession): SessionWorkFolder =>
  executionTarget.workingDirectory
    ? {
        kind: "available",
        directory: executionTarget.workingDirectory,
        checkout: CHECKOUT_OF_TARGET[executionTarget.kind],
      }
    : { kind: "unavailable", reason: "The selected working directory is unavailable." };

type DraftLocation = Pick<WorkspaceSessionDraft, "workspaceId"> & {
  options: Pick<WorkspaceSessionDraftOptions, "location" | "existingWorktreeDirectory">;
};

/** The work location of a draft. The workspace decides it for No project, whatever the draft saved. */
export const sessionDraftLocation = ({ workspaceId, options }: DraftLocation) =>
  hasRepository({ workspaceId }) ? options.location : "session_folder";

/**
 * The folder of the work location that a session draft selects. The first message creates the folder
 * of a No project session, so its draft has none.
 */
export const sessionDraftWorkFolder = (
  draft: DraftLocation,
  repoPath: string,
): SessionWorkFolder => {
  if (!hasRepository(draft)) return { kind: "unavailable", reason: SESSION_FOLDER_TOOLS_REASON };
  const { location, existingWorktreeDirectory } = draft.options;
  if (location !== "existing_worktree")
    return {
      kind: "available",
      directory: repoPath,
      checkout: "repository",
    };
  return existingWorktreeDirectory === null
    ? { kind: "unavailable", reason: "Select a worktree for this session first." }
    : {
        kind: "available",
        directory: existingWorktreeDirectory,
        checkout: "worktree",
      };
};

/**
 * The folder that the tools of a session or its draft use. `repoPath` is the workspace checkout. Only
 * the draft of a repository workspace reads it.
 */
export const sessionWorkFolder = (subject: SessionSubject, repoPath: string): SessionWorkFolder =>
  subject.kind === "session"
    ? savedSessionWorkFolder(subject.record)
    : sessionDraftWorkFolder(subject.draft, repoPath);

/**
 * The folder of the session that a draft starts, or null for a new worktree or a session folder. They
 * do not exist before the first message.
 */
export const sessionDraftStartFolder = (draft: DraftLocation, repoPath: string): string | null =>
  draft.options.location === "local_worktree"
    ? null
    : workFolderDirectory(sessionDraftWorkFolder(draft, repoPath));
