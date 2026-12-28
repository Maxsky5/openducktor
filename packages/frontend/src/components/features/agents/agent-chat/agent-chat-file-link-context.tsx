import type { RunnerId, WorkspaceSessionRefInput } from "@openducktor/contracts";
import { createContext, use } from "react";
import type { ViewportBox } from "@/lib/link-open";
import type { TaskExecutionSelectedFile } from "../task-execution-file-explorer-model";

export type ChatFileLinkOwner = {
  workspaceId: string | null;
  /** The runner that reads the files of this owner. */
  runnerId: RunnerId | null;
  repoPath: string | null;
  ownerKey: string;
  /** A chat sends its session, so a download of a file in its folder uses the chat scope. */
  workspaceSession?: WorkspaceSessionRefInput | undefined;
  onSelectFile(file: TaskExecutionSelectedFile, trigger: HTMLElement): void;
} & (
  | { taskId: string | null; kind?: never; workingDirectory?: string | null }
  | { kind: "workspace"; workingDirectory: string | null; taskId?: never }
);

export const ChatFileLinkContext = createContext<{
  runnerId: RunnerId | null;
  openFile(href: string, trigger: HTMLElement): void;
  /** Opens the file menu of a link at `at`. The focus goes back to `trigger` when it closes. */
  openMenu(href: string, trigger: HTMLElement, at: ViewportBox): void;
  relativePathsAreWindows: boolean;
} | null>(null);
export const useChatFileLinks = () => use(ChatFileLinkContext);
