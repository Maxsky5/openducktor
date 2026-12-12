import type { RunnerId, WorkspaceSessionRefInput } from "@openducktor/contracts";
import type { ArchiveFileDraft } from "@openducktor/frontend-core/operations/background-operation-store";
import { createContext, type ReactNode, use } from "react";
import type { FileTabEntry } from "@/features/session-panels/session-panel-layout";

/** The folder that the Files tab of a session shows, and how to read it. */
export type SessionFileContext = {
  /** The runner that has the folder, or null when the workspace has no checkout on it. */
  runnerId: RunnerId | null;
  rootPath: string | null;
  targetBranch: string | null;
  branchKey?: string;
  /** A chat sends its session, so the host checks the saved chat folder. */
  workspaceSession?: WorkspaceSessionRefInput;
  unavailableReason: string | null;
};

export type FileTabViewProps = {
  /** The runner that has the file. */
  runnerId: RunnerId;
  tab: FileTabEntry;
  ownerKey: string;
  /** The tab is selected in a shown panel. Only a shown view reads its file. */
  isShown: boolean;
  /** Grows when keyboard focus must move into the view. Zero asks for no focus. */
  focusRequest: number;
  /** The view calls it when it has given focus for the request. */
  onFocusDone: () => void;
  /** Makes a preview tab a normal tab, when the user edits its file. It takes the entry ID. */
  onKeep: (entryId: string) => void;
};

/** What a page gives its panels for file tabs. */
export type SessionFileTabs = {
  context: SessionFileContext;
  renderView: (props: FileTabViewProps) => ReactNode;
  /** Drops copies of discarded edits that the page keeps elsewhere, such as for a chat archive. */
  onDiscardDrafts?: (drafts: readonly ArchiveFileDraft[]) => void;
};

/** The file tabs of the page. The page gives them above both panels. */
export const SessionFileTabsContext = createContext<SessionFileTabs | null>(null);

export const useSessionFileTabs = (): SessionFileTabs | null => use(SessionFileTabsContext);
