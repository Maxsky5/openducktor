import type { WorkspaceSession } from "@openducktor/contracts";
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
  | { kind: "draft"; draft: Pick<WorkspaceSessionDraft, "id" | "options"> };

export const sessionSubjectId = (subject: SessionSubject): string =>
  subject.kind === "session" ? subject.record.id : subject.draft.id;

/** The folder of the Files tab, the Diffs tab, the file search, and each new terminal. */
export type SessionWorkFolder =
  | {
      kind: "available";
      directory: string;
      checkout: "repository" | "worktree";
    }
  | { kind: "unavailable"; reason: string };

export const workFolderDirectory = (folder: SessionWorkFolder): string | null =>
  folder.kind === "available" ? folder.directory : null;

/** The saved folder of a session. */
const savedSessionWorkFolder = ({ executionTarget }: WorkspaceSession): SessionWorkFolder =>
  executionTarget.workingDirectory
    ? {
        kind: "available",
        directory: executionTarget.workingDirectory,
        checkout: executionTarget.kind === "local_repo_root" ? "repository" : "worktree",
      }
    : { kind: "unavailable", reason: "The selected working directory is unavailable." };

/** The folder of the work location that a session draft selects. */
export const sessionDraftWorkFolder = (
  {
    location,
    existingWorktreeDirectory,
  }: Pick<WorkspaceSessionDraftOptions, "location" | "existingWorktreeDirectory">,
  repoPath: string,
): SessionWorkFolder => {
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

/** The folder that the tools of a session or its draft use. `repoPath` is the workspace checkout. */
export const sessionWorkFolder = (subject: SessionSubject, repoPath: string): SessionWorkFolder =>
  subject.kind === "session"
    ? savedSessionWorkFolder(subject.record)
    : sessionDraftWorkFolder(subject.draft.options, repoPath);

/**
 * The folder of the session that a draft starts, or null for a new worktree, which does not exist
 * before the first message.
 */
export const sessionDraftStartFolder = (
  { options }: Pick<WorkspaceSessionDraft, "options">,
  repoPath: string,
): string | null =>
  options.location === "local_worktree"
    ? null
    : workFolderDirectory(sessionDraftWorkFolder(options, repoPath));
