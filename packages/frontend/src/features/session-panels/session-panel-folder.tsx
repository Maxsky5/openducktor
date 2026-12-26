import { worktreeFolderName } from "@openducktor/frontend-core/workspace-sessions/create/workspace-session-worktree-rules";
import { createContext, use } from "react";
import type { ResolvedPanelTab } from "./session-panel-layout";
import type { PanelTabPresentation } from "./session-panel-tab-presentation";

/** The folder that the tools of a chat or its draft use now. */
type SessionPanelFolder = {
  /** Null while no folder is selected. */
  directory: string | null;
  /** A comment on a draft keeps the folder of its diff, because the session can start in another. */
  isDraft: boolean;
};

/** A chat page gives it above its panels. Null: the owner has one folder, so its tabs show none. */
export const SessionPanelFolderContext = createContext<SessionPanelFolder | null>(null);

/** The folder of a terminal or a workspace file. Other tabs, and a local file, have none. */
const tabFolder = (tab: ResolvedPanelTab): string | null => {
  if (tab.kind === "terminal") return tab.terminal.summary?.initialWorkingDir ?? null;
  if (tab.kind === "file") return tab.file.access === "local" ? null : tab.file.rootPath;
  return null;
};

/** Names the folder of a tab when it is not the current folder of the chat or its draft. */
export const useTabFolderPresentation = (
  tab: ResolvedPanelTab,
  presentation: PanelTabPresentation,
): PanelTabPresentation => {
  const current = use(SessionPanelFolderContext);
  const folder = tabFolder(tab);
  if (current === null || folder === null || folder === current.directory) return presentation;
  const name = worktreeFolderName(folder);
  return {
    ...presentation,
    detail: presentation.detail ? `${presentation.detail} · ${name}` : name,
    ariaLabel: `${presentation.ariaLabel}, in ${name}`,
    tooltip: [presentation.tooltip, folder].filter(Boolean).join("\n"),
  };
};
