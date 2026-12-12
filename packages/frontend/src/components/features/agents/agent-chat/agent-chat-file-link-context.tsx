import type { RunnerId } from "@openducktor/contracts";
import { createContext, use } from "react";
import type { TaskExecutionSelectedFile } from "../task-execution-file-explorer-model";

export type ChatFileLinkOwner = {
  workspaceId: string | null;
  /** The runner that reads the files of this owner. */
  runnerId: RunnerId | null;
  repoPath: string | null;
  ownerKey: string;
  onSelectFile(file: TaskExecutionSelectedFile, trigger: HTMLAnchorElement): void;
} & (
  | { taskId: string | null; kind?: never; workingDirectory?: string | null }
  | { kind: "workspace"; workingDirectory: string | null; taskId?: never }
);

export const ChatFileLinkContext = createContext<{
  openFile(href: string, trigger: HTMLAnchorElement): void;
  relativePathsAreWindows: boolean;
} | null>(null);
export const useChatFileLinks = () => use(ChatFileLinkContext);
