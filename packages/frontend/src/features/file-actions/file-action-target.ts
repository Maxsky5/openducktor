import type {
  RunnerId,
  WorkspaceFileScope,
  WorkspaceSessionRefInput,
} from "@openducktor/contracts";
import type { FileActionTarget } from "@openducktor/frontend-core/files/file-actions";
import type { ChatLinkedFile } from "@openducktor/frontend-core/sessions/messages/chat-file-link";

export type { FileActionTarget } from "@openducktor/frontend-core/files/file-actions";

/**
 * The file of a file menu. A place that shows a file knows it when the menu opens. A chat link
 * resolves it only when the user picks an action, so the menu opens at once.
 */
export type FileMenuSource =
  | {
      kind: "file";
      target: FileActionTarget;
      /** The diff shows the file as deleted, so it has no content on disk. */
      deleted?: boolean;
    }
  | { kind: "link"; resolve: () => Promise<FileActionTarget> };

/**
 * The read scope of a file view: `local` for a file outside the working directory, the chat
 * scope for a file of a chat folder, and no scope for a workspace file.
 */
export const fileReadScope = (
  access: ChatLinkedFile["access"] | undefined,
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
