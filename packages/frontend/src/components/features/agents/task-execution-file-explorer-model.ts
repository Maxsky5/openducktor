import type {
  RunnerId,
  WorkspaceFileTreeEntry,
  WorkspaceSessionRefInput,
} from "@openducktor/contracts";
import type { ChatLinkedFile } from "@openducktor/frontend-core/sessions/messages/chat-file-link";
import type { GitStatusEntry } from "@pierre/trees";

export type TaskExecutionSelectedFile = ChatLinkedFile;

export const taskExecutionSelectedFileKey = (file: TaskExecutionSelectedFile): string =>
  JSON.stringify([file.rootPath, file.relativePath, ...(file.access ? [file.access] : [])]);

/** The path that a view shows: relative to the session folder, or absolute for a local file. */
export const taskExecutionFileDisplayPath = (file: TaskExecutionSelectedFile): string =>
  file.access === "local"
    ? `${file.rootPath.replace(/\/$/, "")}/${file.relativePath}`
    : file.relativePath;

export type TaskExecutionFileExplorerPanelModel = {
  /** The runner that reads the files, or null while the workspace has no checkout. */
  runnerId: RunnerId | null;
  rootPath: string | null;
  /** A chat tree sends its session, so the host checks the saved chat directory. */
  workspaceSession?: WorkspaceSessionRefInput;
  branchKey?: string;
  targetBranch: string | null;
  unavailableReason: string | null;
  isActive: boolean;
  /** Opens a file in a file tab. */
  onOpenFile: (file: TaskExecutionSelectedFile) => void;
};

export const buildTaskExecutionFileTreeInputPaths = (
  entries: readonly WorkspaceFileTreeEntry[] | undefined,
): string[] =>
  (entries ?? []).map((entry) => (entry.kind === "directory" ? `${entry.path}/` : entry.path));

export const buildTaskExecutionFileTreeGitStatusEntries = (
  entries: readonly WorkspaceFileTreeEntry[] | undefined,
): GitStatusEntry[] => {
  const gitStatusEntries: GitStatusEntry[] = [];

  for (const entry of entries ?? []) {
    if (entry.gitStatus === null) {
      continue;
    }
    gitStatusEntries.push({
      path: entry.kind === "directory" ? `${entry.path}/` : entry.path,
      status: entry.gitStatus,
    });
  }

  return gitStatusEntries;
};
