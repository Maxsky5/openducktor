import type { RunnerId, WorkspaceFileScope } from "@openducktor/contracts";
import type { ChatLinkedFile } from "../sessions/messages/chat-file-link";

/** One file that a file action acts on, with the runner and the read scope of the file view. */
export type FileActionTarget = {
  runnerId: RunnerId;
  file: ChatLinkedFile;
  scope?: WorkspaceFileScope | undefined;
};

export const FILE_DOWNLOAD_UPDATE_REASON = "Update OpenDucktor on the host to download files.";
export const REMOTE_LOCAL_DOWNLOAD_REASON =
  "Files outside the working directory cannot be downloaded remotely.";
export const OUTSIDE_WORKING_DIRECTORY = "The file is outside the working directory.";
export const MISSING_DOWNLOAD_LINK = "The host did not give a download link. Try again.";

/** The reason that the user sees for a download answer of the stream route outside 2xx. */
export const downloadStatusReason = (status: number): string => {
  if (status === 404) return "The download link expired. Try again.";
  if (status === 410) return "The file changed or no longer exists. Try again.";
  return `The host answered the download with HTTP ${status}. Try again.`;
};
