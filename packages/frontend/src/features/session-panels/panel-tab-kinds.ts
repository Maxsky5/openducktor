import type { BuiltinShortcutActionId } from "@openducktor/contracts";
import {
  Bot,
  MessageSquarePlus,
  File,
  FileDiff,
  FileText,
  FolderTree,
  Globe,
  ListChecks,
  ListTree,
  type LucideIcon,
  SquareTerminal,
} from "lucide-react";

export type PanelId = "right" | "bottom";
export type SessionOwnerKind = "task" | "chat";

/** Tool kinds in default tab order. A tool tab shows a view of the task or chat. */
export const TOOL_TAB_KINDS = ["document", "diffs", "files", "ci_checks", "subagents"] as const;
export type ToolTabKind = (typeof TOOL_TAB_KINDS)[number];

/** Kinds whose tabs the host owns. Each entry of these kinds shows one host tab. */
export const HOST_TAB_KINDS = ["terminal", "browser"] as const;
export type HostTabKind = (typeof HOST_TAB_KINDS)[number];

/**
 * Kinds whose tab shows a view that the page opens for a moment, such as the details of a tool
 * call of the transcript. The layout does not save them, and the launcher does not offer them.
 */
const VIEW_TAB_KINDS = ["tool_call"] as const;
export type ViewTabKind = (typeof VIEW_TAB_KINDS)[number];

/**
 * The kind whose tabs each show one file of the session. A page opens them, and the launcher
 * offers them through its file search, not as a card.
 */
export const FILE_TAB_KIND = "file";

/** All kinds in launcher order. */
export const PANEL_TAB_KINDS = [
  ...TOOL_TAB_KINDS,
  ...HOST_TAB_KINDS,
  ...VIEW_TAB_KINDS,
  FILE_TAB_KIND,
  "side_chat",
  "subagent",
] as const;
export type PanelTabKind = (typeof PANEL_TAB_KINDS)[number];

export type PanelTabKindRule = {
  label: string;
  /** One line that tells what the tab shows, for the New tab launcher. */
  description: string;
  icon: LucideIcon;
  /** `unique` kinds have at most one tab in an owner layout, in all panels together. */
  cardinality: "unique" | "many";
  panels: readonly PanelId[];
  owners: readonly SessionOwnerKind[];
  openByDefault: boolean;
  /** Keeps the tab content mounted while another tab is selected. */
  keepMounted: boolean;
  /** The shortcut action that opens a tab of the kind, or null. */
  shortcut: BuiltinShortcutActionId | null;
  /** A focus request of a tab focuses the tab itself. The other kinds focus their content. */
  focusesTab: boolean;
};

/** The one place that names a tab kind. A later kind adds its name above, a rule here, and a renderer. */
export const PANEL_TAB_KIND_RULES = {
  document: {
    label: "Artifacts",
    description: "Read workflow artifacts and saved files.",
    icon: FileText,
    cardinality: "unique",
    panels: ["right"],
    owners: ["task"],
    openByDefault: true,
    keepMounted: false,
    shortcut: "panel:document",
    focusesTab: false,
  },
  diffs: {
    label: "Diffs",
    description: "Review the code changes.",
    icon: FileDiff,
    cardinality: "unique",
    panels: ["right"],
    owners: ["task", "chat"],
    openByDefault: true,
    keepMounted: false,
    shortcut: "panel:diffs",
    focusesTab: false,
  },
  files: {
    label: "Files",
    description: "Browse the files and open one.",
    icon: FolderTree,
    cardinality: "unique",
    panels: ["right"],
    owners: ["task", "chat"],
    openByDefault: true,
    keepMounted: true,
    shortcut: "panel:files",
    focusesTab: false,
  },
  ci_checks: {
    label: "CI Checks",
    description: "Follow the checks of the pull request.",
    icon: ListChecks,
    cardinality: "unique",
    panels: ["right"],
    owners: ["task"],
    openByDefault: true,
    keepMounted: false,
    shortcut: "panel:ci_checks",
    focusesTab: false,
  },
  subagents: {
    label: "Subagents",
    description: "Browse the subagents of this session and their subagents.",
    icon: ListTree,
    cardinality: "unique",
    panels: ["right", "bottom"],
    owners: ["task", "chat"],
    openByDefault: false,
    keepMounted: false,
    shortcut: null,
    focusesTab: true,
  },
  terminal: {
    label: "Terminal",
    description: "Run commands in a new shell.",
    icon: SquareTerminal,
    cardinality: "many",
    panels: ["right", "bottom"],
    owners: ["task", "chat"],
    openByDefault: false,
    keepMounted: true,
    shortcut: "panel:terminal",
    focusesTab: false,
  },
  browser: {
    label: "Browser",
    description: "Open a web page.",
    icon: Globe,
    cardinality: "many",
    panels: ["right", "bottom"],
    owners: ["task", "chat"],
    openByDefault: false,
    keepMounted: true,
    shortcut: "panel:browser",
    focusesTab: false,
  },
  tool_call: {
    label: "Tool call",
    description: "Shows the details of a tool call of the transcript.",
    icon: SquareTerminal,
    cardinality: "unique",
    panels: ["right"],
    owners: ["task", "chat"],
    openByDefault: false,
    keepMounted: false,
    shortcut: null,
    focusesTab: false,
  },
  side_chat: {
    label: "Side chat",
    description: "Ask a side question in a new chat.",
    icon: MessageSquarePlus,
    cardinality: "many",
    panels: ["right"],
    owners: ["task", "chat"],
    openByDefault: false,
    keepMounted: false,
    shortcut: null,
    focusesTab: true,
  },
  subagent: {
    label: "Subagent",
    description: "Inspect the subagent transcript.",
    icon: Bot,
    cardinality: "many",
    panels: ["right", "bottom"],
    owners: ["task", "chat"],
    openByDefault: false,
    keepMounted: false,
    shortcut: null,
    focusesTab: true,
  },
  file: {
    label: "File",
    description: "Shows and edits one file.",
    icon: File,
    cardinality: "many",
    panels: ["right", "bottom"],
    owners: ["task", "chat"],
    openByDefault: false,
    keepMounted: true,
    shortcut: null,
    focusesTab: false,
  },
} as const satisfies Record<PanelTabKind, PanelTabKindRule>;

export const isToolTabKind = (value: string): value is ToolTabKind =>
  TOOL_TAB_KINDS.some((kind) => kind === value);

export const isHostTabKind = (value: string): value is HostTabKind =>
  HOST_TAB_KINDS.some((kind) => kind === value);

export const isViewTabKind = (value: string): value is ViewTabKind =>
  VIEW_TAB_KINDS.some((kind) => kind === value);

/** The panel that a tab can move to from each panel. */
export const OTHER_PANEL = { right: "bottom", bottom: "right" } satisfies Record<PanelId, PanelId>;

export const PANEL_NAMES = {
  right: "right panel",
  bottom: "bottom panel",
} satisfies Record<PanelId, string>;

export const isChildPanelKind = (kind: PanelTabKind | "new_tab" | null | undefined) =>
  kind === "side_chat" || kind === "subagent";
