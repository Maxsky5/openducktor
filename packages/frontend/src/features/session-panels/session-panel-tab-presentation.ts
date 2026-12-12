import { childState, type ChildRuntime } from "./session-child-rows";
import { LayoutGrid, type LucideIcon } from "lucide-react";
import { terminalTabLabel } from "@openducktor/frontend-core/terminals/terminal-presentation-state";
import { terminalTabLifecycleText } from "@openducktor/frontend-core/terminals/terminal-tab-presentation";
import { PANEL_TAB_KIND_RULES } from "./panel-tab-kinds";
import { browserTabPresentation } from "./session-panel-browser-tab-presentation";
import { taskExecutionFileDisplayPath } from "@/components/features/agents/task-execution-file-explorer-model";
import type { ResolvedFileTab, ResolvedPanelTab } from "./session-panel-layout";

/** A badge that tells who can use a browser tab. */
export type PanelTabBadge = "shared" | "agent";

export type PanelTabPresentation = {
  child?: ChildRuntime & { state: keyof typeof childState };
  label: string;
  icon: LucideIcon;
  /** A page favicon as a data URL. The tab shows it in place of the icon. */
  iconUrl: string | null;
  ariaLabel: string;
  /** Text below the label. Null shows only clipped labels. False disables the tooltip. */
  tooltip: string | null | false;
  badge: PanelTabBadge | null;
  /** An agent acts on the page now. */
  isAgentActive: boolean;
  /** The page waits for an answer from the user, such as a dialog or a permission request. */
  hasPrompts: boolean;
  /** The file of a file tab. The tab shows the icon of its type. */
  filePath?: string;
  /** Muted text after the label, such as the folder of a file whose name another tab shows. */
  detail?: string;
  /** The preview tab, which the next opened file reuses. Its label is italic. */
  isPreview?: boolean;
};

const filePresentation = ({ file, isPreview, label }: ResolvedFileTab): PanelTabPresentation => {
  const ariaParts = [label.name, label.folder, isPreview ? "preview" : null];
  const presentation: PanelTabPresentation = {
    ...plainPresentation(label.name, PANEL_TAB_KIND_RULES.file.icon),
    ariaLabel: ariaParts.filter((part) => part !== null).join(", "),
    tooltip: taskExecutionFileDisplayPath(file),
    filePath: file.relativePath,
    isPreview,
  };
  if (label.folder) presentation.detail = label.folder;
  return presentation;
};

export const PANEL_TAB_BADGE_LABELS = {
  shared: "Shared",
  agent: "Agent",
} satisfies Record<PanelTabBadge, string>;

export const panelTabPresentation = (tab: ResolvedPanelTab): PanelTabPresentation => {
  if (tab.kind === "new_tab") return plainPresentation("New tab", LayoutGrid);
  if (tab.kind === "file") return filePresentation(tab);
  if (tab.kind === "terminal") {
    const label = terminalTabLabel(tab.terminal);
    return plainPresentation(
      label,
      PANEL_TAB_KIND_RULES.terminal.icon,
      `${label}, ${terminalTabLifecycleText(tab.terminal)}`,
    );
  }
  if (tab.kind === "browser") return browserTabPresentation(tab);
  const rule = PANEL_TAB_KIND_RULES[tab.kind];
  if (tab.kind === "side_chat" && tab.sideChatId === null) {
    return {
      ...plainPresentation("Starting side chat", rule.icon),
      tooltip: false,
      child: { ...tab.runtime, state: "running" },
    };
  }
  if (tab.kind === "side_chat" || tab.kind === "subagent") {
    const { row } = tab;
    const state = childState[row.state].label;
    return {
      ...plainPresentation(row.title, rule.icon, `${row.title}, ${state}`),
      child: row,
      tooltip: tab.kind === "side_chat" ? false : state,
    };
  }
  return plainPresentation(rule.label, rule.icon);
};

const plainPresentation = (
  label: string,
  icon: LucideIcon,
  ariaLabel: string = label,
): PanelTabPresentation => ({
  label,
  icon,
  iconUrl: null,
  ariaLabel,
  tooltip: null,
  badge: null,
  isAgentActive: false,
  hasPrompts: false,
});
