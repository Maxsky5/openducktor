import type {
  RunnerId,
  WorkspaceFileScope,
  WorkspaceSessionRefInput,
} from "@openducktor/contracts";
import type { ChatLinkedFile } from "../sessions/messages/chat-file-link";

/** One file that a file action acts on, with the runner and the read scope of the file view. */
export type FileActionTarget = {
  runnerId: RunnerId;
  file: ChatLinkedFile;
  scope?: WorkspaceFileScope | undefined;
};

/** External files use their own directory even when the link comes from a chat. */
export const fileReadScope = (
  access: ChatLinkedFile["access"],
  workspaceSession: WorkspaceSessionRefInput | undefined,
): WorkspaceFileScope | undefined => {
  if (access === "local") return { kind: "local" };
  return workspaceSession ? { kind: "chat", session: workspaceSession } : undefined;
};

export const fileActionTarget = (
  runnerId: RunnerId,
  file: ChatLinkedFile,
  workspaceSession: WorkspaceSessionRefInput | undefined,
): FileActionTarget => ({ runnerId, file, scope: fileReadScope(file.access, workspaceSession) });

export const FILE_DOWNLOAD_UPDATE_REASON = "Update OpenDucktor on the host to download files.";
export const MISSING_DOWNLOAD_LINK = "The host did not give a download link. Try again.";

/** The reason that the user sees for a download answer of the stream route outside 2xx. */
export const downloadStatusReason = (status: number): string => {
  if (status === 404) return "The download link expired. Try again.";
  if (status === 410) return "The file changed or no longer exists. Try again.";
  return `The host answered the download with HTTP ${status}. Try again.`;
};
