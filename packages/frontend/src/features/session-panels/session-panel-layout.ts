import { isSubagentChat } from "@openducktor/frontend-core/queries/subagents";
import type { SideChatRow } from "@openducktor/frontend-core/sessions/side-chats";
import type { ChildRuntime, NativeRow } from "./session-child-rows";
import type { WorkflowRoleId as AgentRole } from "@openducktor/workflows";
import { type BrowserTabSummary } from "@openducktor/contracts";
import type { TerminalTab } from "@openducktor/frontend-core/terminals/terminal-presentation-state";
import type { ChatLinkedFile } from "@openducktor/frontend-core/sessions/messages/chat-file-link";
import { taskExecutionSelectedFileKey } from "@/components/features/agents/task-execution-file-explorer-model";
import { type FileTabLabel, fileTabLabels } from "./file-tab-labels";
import {
  HOST_TAB_KINDS,
  type HostTabKind,
  isHostTabKind,
  isToolTabKind,
  PANEL_TAB_KIND_RULES,
  type PanelId,
  type PanelTabKind,
  type SessionOwnerKind,
  TOOL_TAB_KINDS,
  type ToolTabKind,
  type ViewTabKind,
} from "./panel-tab-kinds";

export type SessionPanelOwner =
  | { kind: "task"; workspaceId: string; taskId: string }
  | { kind: "chat"; workspaceId: string; sessionId: string };

/** Each task role remembers its own selected right panel tab. A chat has one selection. */
export type SessionPanelSelectionKey = AgentRole | "chat";

type PanelEntries = { right: PanelTabEntry[]; bottom: PanelTabEntry[] };

type ToolTabEntry = { id: ToolTabKind; kind: ToolTabKind };
type TerminalTabEntry = {
  id: string;
  kind: "terminal";
  /** The terminal tab that this entry shows. Reconcile updates it when the tab ID changes. */
  tabId: string;
  terminalId: string | null;
};
/** The place of a browser tab. The host saves the tab itself, with its URL and sharing state. */
export type BrowserTabEntry = { id: string; kind: "browser"; tabId: string };
type NewTabEntry = { id: string; kind: "new_tab" };
/** The tab of a view that the page opens for a moment. The layout never saves it. */
type ViewTabEntry = { id: ViewTabKind; kind: ViewTabKind };
/** A tab that shows one file. Its ID comes from the file, so an owner has one tab for each file. */
export type FileTabEntry = {
  id: string;
  kind: "file";
  file: ChatLinkedFile;
  /** The one tab that the next opened file reuses. It is always in the right panel. */
  isPreview: boolean;
  /**
   * The key of the view of the tab, in memory only. The preview tab keeps one view while it shows
   * other files and after it is kept. Without it, the view key is the entry ID.
   */
  viewKey?: string;
};
type SideChatEntry = { kind: "side_chat"; id: string; sideChatId: string };
type StartingSideChat = {
  kind: "side_chat";
  id: string;
  sideChatId: null;
  parentKey: string;
  runtime: ChildRuntime;
};
type SubagentEntry = { kind: "subagent"; id: string; parentKey: string; row: NativeRow };
export type ChildPanelEntry = SideChatEntry | StartingSideChat | SubagentEntry;
export type ChildPanelTab =
  | SubagentEntry
  | StartingSideChat
  | (SideChatEntry & { row: SideChatRow });
export const sideChatEntry = (sideChatId: string): SideChatEntry => ({
  kind: "side_chat",
  id: `side_chat:${sideChatId}`,
  sideChatId,
});

export type PanelTabEntry =
  | ChildPanelEntry
  | ToolTabEntry
  | TerminalTabEntry
  | BrowserTabEntry
  | NewTabEntry
  | ViewTabEntry
  | FileTabEntry;

export type SessionPanelLayout = {
  panels: PanelEntries;
  /** Default-open kinds that the user closed. Reconcile does not open them again. */
  closedKinds: ToolTabKind[];
  /**
   * Key: selection key. Value: the remembered entry ID, or null when the remembered tab closed.
   * A key without a value has no selection yet and uses the default tab of its role.
   */
  selectedRight: Partial<Record<SessionPanelSelectionKey, string | null>>;
  selectedBottom: string | null;
};

/** The entry and host tab types of each host-tab kind. */
type HostTabTypes = {
  terminal: { entry: TerminalTabEntry; tab: TerminalTab };
  browser: { entry: BrowserTabEntry; tab: BrowserTabSummary };
};

type HostTabEntry<Kind extends HostTabKind> = HostTabTypes[Kind]["entry"];
type HostTab<Kind extends HostTabKind> = HostTabTypes[Kind]["tab"];

/** A browser tab entry and its host tab. The host tab is null until the host lists the tab. */
export type ResolvedBrowserTab = {
  id: string;
  kind: "browser";
  entry: BrowserTabEntry;
  tab: BrowserTabSummary | null;
};

type ResolvedHostTabs = {
  terminal: { id: string; kind: "terminal"; terminal: TerminalTab };
  browser: ResolvedBrowserTab;
};

/** A shown tab of a host-tab kind. */
export type ResolvedHostTab<Kind extends HostTabKind = HostTabKind> = ResolvedHostTabs[Kind];

/** A file tab with its label, which depends on the other file tabs of the owner. */
export type ResolvedFileTab = FileTabEntry & { label: FileTabLabel };

export type ResolvedPanelTab =
  | ChildPanelTab
  | { id: string; kind: ToolTabKind }
  | ResolvedHostTab
  | { id: string; kind: "new_tab" }
  | { id: string; kind: ViewTabKind }
  | ResolvedFileTab;

export const isResolvedHostTab = (tab: ResolvedPanelTab): tab is ResolvedHostTab =>
  isHostTabKind(tab.kind);

/** The host tabs of the owner for one host-tab kind. */
export type HostTabSource<Tab> = {
  /** All host tabs of the owner, also the tabs that close now. */
  tabs: readonly Tab[];
  /** True when `tabs` is the latest host list, so an entry without a host tab is gone. */
  synced: boolean;
  /** Tabs that the user closes now. They hide, and they leave when the host closes them. */
  closingIds: ReadonlySet<string>;
  /** New tabs that this client asked to open. Their entries stay until the host list has them. */
  openingIds: ReadonlySet<string>;
};

/** The live facts that decide which entries a layout keeps and shows. */
export type SessionPanelContext = {
  ownerKind: SessionOwnerKind;
  children?:
    | {
        parentKey: string;
        rows: readonly SideChatRow[];
        inventory: ReadonlySet<string> | null;
        startBlockedReason: string | null;
      }
    | undefined;
  selectionKey: SessionPanelSelectionKey;
  defaultRightSelection?: ToolTabKind | undefined;
  /** Kinds that the rules allow but that the page cannot show now, such as CI Checks without a pull request. */
  unavailableKinds: ReadonlySet<PanelTabKind>;
  hostTabs: { [Kind in HostTabKind]: HostTabSource<HostTab<Kind>> };
};

/** What the panels do with the tabs of one host-tab kind. */
export type HostTabActions<Kind extends HostTabKind> = {
  /** Opens a new tab in place of the New tab of the panel. */
  pick: (panel: PanelId) => void;
  /**
   * Closes the host tab. Its entry leaves when the host closes it. `confirmed` skips the question
   * of the tab, because the user already answered one for a bulk close.
   */
  close: (panel: PanelId, tab: ResolvedHostTab<Kind>, confirmed: boolean) => void;
};

export type HostTabActionMap = { [Kind in HostTabKind]: HostTabActions<Kind> };

export type PanelDropTarget = { id: string; position: "before" | "after" } | null;

/** Changes the stored layout of the current owner. The change gets the reconciled layout. */
export type SessionPanelLayoutUpdate = (
  mutate: (layout: SessionPanelLayout, context: SessionPanelContext) => SessionPanelLayout,
) => void;

const PANEL_IDS: readonly PanelId[] = ["right", "bottom"];

const rememberedRightTabId = (
  layout: SessionPanelLayout,
  context: SessionPanelContext,
): string | null => {
  const remembered = layout.selectedRight[context.selectionKey];
  return remembered === undefined ? (context.defaultRightSelection ?? null) : remembered;
};

export const sessionPanelOwnerKey = (owner: SessionPanelOwner): string =>
  JSON.stringify([
    owner.workspaceId,
    owner.kind,
    owner.kind === "task" ? owner.taskId : owner.sessionId,
  ]);

export const emptySessionPanelLayout = (): SessionPanelLayout => ({
  panels: { right: [], bottom: [] },
  closedKinds: [],
  selectedRight: {},
  selectedBottom: null,
});

const terminalEntryId = (tabId: string): string => `terminal:${tabId}`;

export const browserEntryId = (tabId: string): string => `browser:${tabId}`;

export const newTabEntryId = (panel: PanelId): string => `new_tab:${panel}`;

export const fileEntryId = (file: ChatLinkedFile): string =>
  `file:${taskExecutionSelectedFileKey(file)}`;

export const fileTabEntry = (file: ChatLinkedFile, isPreview: boolean): FileTabEntry => ({
  id: fileEntryId(file),
  kind: "file",
  file,
  isPreview,
});

const canHoldKind = (kind: PanelTabKind, panel: PanelId, ownerKind: SessionOwnerKind): boolean => {
  const rule = PANEL_TAB_KIND_RULES[kind];
  return rule.panels.some((id) => id === panel) && rule.owners.some((id) => id === ownerKind);
};

/**
 * The kind whose rules place an entry. A side chat of an OpenDucktor subagent follows the subagent
 * rules, so it can show in both panels. Null marks a side chat whose row is not known yet.
 */
const placementKind = (
  entry: Exclude<PanelTabEntry, NewTabEntry>,
  children: SessionPanelContext["children"],
): PanelTabKind | null => {
  if (entry.kind !== "side_chat" || entry.sideChatId === null) return entry.kind;
  const row = children?.rows.find((candidate) => candidate.sideChat.id === entry.sideChatId);
  if (!row) return null;
  return isSubagentChat(row.sideChat) ? "subagent" : "side_chat";
};

/** Tells if an entry can stay in a panel. A side chat whose row is not known yet keeps its place. */
const canHoldEntry = (
  entry: Exclude<PanelTabEntry, NewTabEntry>,
  panel: PanelId,
  context: Pick<SessionPanelContext, "ownerKind" | "children">,
): boolean => {
  const kind = placementKind(entry, context.children);
  return kind === null || canHoldKind(kind, panel, context.ownerKind);
};

const isEntryOfTab = (
  entry: TerminalTabEntry,
  tab: Pick<TerminalTab, "tabId" | "terminalId">,
): boolean =>
  entry.tabId === tab.tabId || (entry.terminalId !== null && entry.terminalId === tab.terminalId);

/** The entry of a new browser tab. */
export const browserTabEntry = (tabId: string): BrowserTabEntry => ({
  id: browserEntryId(tabId),
  kind: "browser",
  tabId,
});

/** How the entries of one host-tab kind match their host tabs. */
type HostTabRules<Kind extends HostTabKind> = {
  /** The panel of a host tab that has no entry. */
  defaultPanel: PanelId;
  newEntry: (tabId: string) => HostTabEntry<Kind>;
  findTab: (entry: HostTabEntry<Kind>, tabs: readonly HostTab<Kind>[]) => HostTab<Kind> | undefined;
  /** The entry with the latest IDs of its host tab. */
  bindEntry: (entry: HostTabEntry<Kind>, tab: HostTab<Kind>) => HostTabEntry<Kind>;
};

type HostTabRuleMap = { [Kind in HostTabKind]: HostTabRules<Kind> };

const HOST_TAB_RULES: HostTabRuleMap = {
  terminal: {
    // A terminal with no position, such as one found again after a reload, opens in the bottom panel.
    defaultPanel: "bottom",
    newEntry: (tabId) => ({
      id: terminalEntryId(tabId),
      kind: "terminal",
      tabId,
      terminalId: null,
    }),
    // A terminal keeps its entry when the host gives its tab a new ID.
    findTab: (entry, tabs) =>
      tabs.find((tab) => tab.tabId === entry.tabId) ??
      (entry.terminalId === null
        ? undefined
        : tabs.find((tab) => tab.terminalId === entry.terminalId)),
    bindEntry: (entry, tab) => {
      const terminalId = tab.terminalId ?? entry.terminalId;
      if (entry.tabId === tab.tabId && entry.terminalId === terminalId) return entry;
      return { ...entry, tabId: tab.tabId, terminalId };
    },
  },
  browser: {
    // The browser feature places new popups and agent tabs before a page shows them. Any other
    // host tab without an entry goes to the end of the right panel.
    defaultPanel: "right",
    newEntry: browserTabEntry,
    findTab: (entry, tabs) => tabs.find((tab) => tab.tabId === entry.tabId),
    bindEntry: (entry) => entry,
  },
};

/**
 * Keeps an entry while its host tab exists, or while its tab opens. Before the host list is
 * synced, saved entries stay as they are.
 */
const reconcileHostEntry = <Kind extends HostTabKind>(
  kind: Kind,
  entry: HostTabEntry<Kind>,
  context: SessionPanelContext,
  placedTabIds: Set<string>,
): PanelTabEntry[] => {
  const rules = HOST_TAB_RULES[kind];
  const source = context.hostTabs[kind];
  const tab = source.synced ? rules.findTab(entry, source.tabs) : undefined;
  if (source.synced && !tab && !source.openingIds.has(entry.tabId)) return [];
  const bound = tab ? rules.bindEntry(entry, tab) : entry;
  if (placedTabIds.has(bound.tabId)) return [];
  placedTabIds.add(bound.tabId);
  return [bound];
};

/** Adds an entry for each synced host tab that has none, at the end of the default panel. */
const withUnplacedHostTabs = <Kind extends HostTabKind>(
  panels: PanelEntries,
  kind: Kind,
  context: SessionPanelContext,
  placedTabIds: ReadonlySet<string>,
): PanelEntries => {
  const rules = HOST_TAB_RULES[kind];
  const source = context.hostTabs[kind];
  if (!source.synced) return panels;
  const unplaced = source.tabs.filter(
    (tab) => !placedTabIds.has(tab.tabId) && !source.closingIds.has(tab.tabId),
  );
  if (unplaced.length === 0) return panels;
  const panel = rules.defaultPanel;
  const added = unplaced.map((tab) => rules.bindEntry(rules.newEntry(tab.tabId), tab));
  return { ...panels, [panel]: [...panels[panel], ...added] };
};

const sameItems = <Value>(left: readonly Value[], right: readonly Value[]): boolean =>
  left.length === right.length && left.every((value, index) => value === right[index]);

const sameSelection = (
  left: SessionPanelLayout["selectedRight"],
  right: SessionPanelLayout["selectedRight"],
): boolean =>
  Object.keys(left).length === Object.keys(right).length &&
  Object.keys(left).every((key) => left[key] === right[key]);

const insertAt = <Value>(items: readonly Value[], index: number, item: Value): Value[] => [
  ...items.slice(0, index),
  item,
  ...items.slice(index),
];

/** Adds the default-open tool tabs that the layout does not have and that the user did not close. */
const withDefaultToolTabs = (
  panels: PanelEntries,
  openKinds: Set<PanelTabKind>,
  closedKinds: readonly ToolTabKind[],
  ownerKind: SessionOwnerKind,
  unavailableKinds: ReadonlySet<PanelTabKind>,
): PanelEntries => {
  let next = panels;
  for (const kind of TOOL_TAB_KINDS) {
    const rule = PANEL_TAB_KIND_RULES[kind];
    const panel = rule.panels[0];
    if (
      !rule.openByDefault ||
      openKinds.has(kind) ||
      closedKinds.includes(kind) ||
      unavailableKinds.has(kind) ||
      !canHoldKind(kind, panel, ownerKind)
    ) {
      continue;
    }
    next = { ...next, [panel]: [...next[panel], { id: kind, kind }] };
    openKinds.add(kind);
  }
  return next;
};

/**
 * Applies the current rules to a layout. It returns the same layout when nothing changes, so the
 * caller can write the result back without a render loop.
 */
export const reconcileSessionPanelLayout = (
  layout: SessionPanelLayout,
  context: SessionPanelContext,
): SessionPanelLayout => {
  const openKinds = new Set<PanelTabKind>();
  const placedTabIds = { terminal: new Set<string>(), browser: new Set<string>() };
  const placedEntryIds = new Set<string>();
  const reconcilePanel = (panel: PanelId): PanelTabEntry[] =>
    layout.panels[panel].flatMap((entry): PanelTabEntry[] => {
      if (entry.kind === "new_tab") return [entry];
      if (!canHoldEntry(entry, panel, context)) return [];
      if (entry.kind === "file" || entry.kind === "side_chat" || entry.kind === "subagent") {
        if (
          entry.kind === "side_chat" &&
          entry.sideChatId !== null &&
          context.children?.inventory &&
          !context.children.inventory.has(entry.sideChatId)
        )
          return [];
        if (placedEntryIds.has(entry.id)) return [];
        placedEntryIds.add(entry.id);
        return [entry];
      }
      if (entry.kind === "terminal") {
        return reconcileHostEntry("terminal", entry, context, placedTabIds.terminal);
      }
      if (entry.kind === "browser") {
        return reconcileHostEntry("browser", entry, context, placedTabIds.browser);
      }
      if (openKinds.has(entry.kind)) return [];
      openKinds.add(entry.kind);
      return [entry];
    });
  let panels: PanelEntries = withDefaultToolTabs(
    { right: reconcilePanel("right"), bottom: reconcilePanel("bottom") },
    openKinds,
    layout.closedKinds,
    context.ownerKind,
    context.unavailableKinds,
  );
  for (const kind of HOST_TAB_KINDS) {
    panels = withUnplacedHostTabs(panels, kind, context, placedTabIds[kind]);
  }

  const closedKinds = layout.closedKinds.filter((kind) => !openKinds.has(kind));
  const rightIds = new Set(panels.right.map((entry) => entry.id));
  // A remembered tab that left the panel keeps its key, so the panel selects its first tab, not
  // the default tab of the role.
  const selectedRight: SessionPanelLayout["selectedRight"] = {};
  for (const key of Object.keys(layout.selectedRight)) {
    const entryId = layout.selectedRight[key];
    if (entryId === undefined) continue;
    selectedRight[key] = entryId !== null && rightIds.has(entryId) ? entryId : null;
  }
  const selectedBottom = panels.bottom.some((entry) => entry.id === layout.selectedBottom)
    ? layout.selectedBottom
    : null;

  if (
    sameItems(layout.panels.right, panels.right) &&
    sameItems(layout.panels.bottom, panels.bottom) &&
    sameItems(layout.closedKinds, closedKinds) &&
    sameSelection(layout.selectedRight, selectedRight) &&
    layout.selectedBottom === selectedBottom
  ) {
    return layout;
  }
  return { panels, closedKinds, selectedRight, selectedBottom };
};

/** The tabs of a panel: the ones that show, and the ones that hide while the host closes them. */
export type PanelTabsResolution = { shown: ResolvedPanelTab[]; closing: ResolvedPanelTab[] };

/** Resolves the entries of a panel, in order. */
export const resolvePanelTabs = (
  layout: SessionPanelLayout,
  panel: PanelId,
  context: SessionPanelContext,
): PanelTabsResolution => {
  const resolution: PanelTabsResolution = { shown: [], closing: [] };
  const place = (tab: ResolvedPanelTab, isClosing: boolean): void => {
    if (isClosing) resolution.closing.push(tab);
    else resolution.shown.push(tab);
  };
  const labels = fileTabLabels(panelLayoutFiles(layout));
  const { children } = context;
  const sideChats = new Map(children?.rows.map((row) => [row.sideChat.id, row]));
  for (const entry of layout.panels[panel]) {
    if (entry.kind === "terminal") {
      const { tabs, closingIds } = context.hostTabs.terminal;
      const terminal = HOST_TAB_RULES.terminal.findTab(entry, tabs);
      if (terminal) {
        place({ id: entry.id, kind: "terminal", terminal }, closingIds.has(terminal.tabId));
      }
      continue;
    }
    if (entry.kind === "new_tab") {
      place(entry, false);
      continue;
    }
    if (context.unavailableKinds.has(entry.kind)) continue;
    if (entry.kind === "side_chat") {
      if (entry.sideChatId === null) {
        if (children?.parentKey === entry.parentKey) place(entry, false);
        continue;
      }
      const row = sideChats.get(entry.sideChatId);
      if (row) place({ ...entry, row }, false);
      continue;
    }
    if (entry.kind === "subagent") {
      if (children?.parentKey === entry.parentKey) place(entry, false);
      continue;
    }
    if (entry.kind === "browser") {
      // A new tab shows before the host lists it.
      const { tabs, closingIds } = context.hostTabs.browser;
      const tab = HOST_TAB_RULES.browser.findTab(entry, tabs) ?? null;
      place({ id: entry.id, kind: "browser", entry, tab }, closingIds.has(entry.tabId));
      continue;
    }
    if (entry.kind === "file") {
      const label = labels.get(entry.id);
      if (label) place({ ...entry, label }, false);
      continue;
    }
    place(entry, false);
  }
  return resolution;
};

/** The entries that the panel shows, in order. */
export const shownPanelTabs = (
  layout: SessionPanelLayout,
  panel: PanelId,
  context: SessionPanelContext,
): ResolvedPanelTab[] => resolvePanelTabs(layout, panel, context).shown;

export const selectedPanelTabId = (
  layout: SessionPanelLayout,
  panel: PanelId,
  context: SessionPanelContext,
  tabs: readonly ResolvedPanelTab[] = shownPanelTabs(layout, panel, context),
): string | null => {
  const remembered =
    panel === "right" ? rememberedRightTabId(layout, context) : layout.selectedBottom;
  if (tabs.some((tab) => tab.id === remembered)) return remembered;
  return tabs[0]?.id ?? null;
};

/** The entry and panel of a terminal tab, or null when the layout has no position for it. */
export const findTerminalEntry = (
  layout: SessionPanelLayout,
  tab: Pick<TerminalTab, "tabId" | "terminalId">,
): { panel: PanelId; entry: TerminalTabEntry } | null => {
  for (const panel of PANEL_IDS) {
    for (const entry of layout.panels[panel]) {
      if (entry.kind === "terminal" && isEntryOfTab(entry, tab)) return { panel, entry };
    }
  }
  return null;
};

export const findPanelTab = (
  layout: SessionPanelLayout,
  entryId: string,
): { panel: PanelId; index: number; entry: PanelTabEntry } | null => {
  for (const panel of PANEL_IDS) {
    const index = layout.panels[panel].findIndex((candidate) => candidate.id === entryId);
    const entry = layout.panels[panel][index];
    if (entry) return { panel, index, entry };
  }
  return null;
};

/** The one placement check for the launcher, drag and drop, and move actions. */
export const canPlacePanelTab = (
  layout: SessionPanelLayout,
  context: Pick<SessionPanelContext, "ownerKind" | "children">,
  kind: PanelTabKind,
  panel: PanelId,
  movingEntryId: string | null = null,
): boolean => {
  if (!canHoldKind(kind, panel, context.ownerKind)) return false;
  if (PANEL_TAB_KIND_RULES[kind].cardinality === "many") return true;
  return !PANEL_IDS.some((id) =>
    layout.panels[id].some((entry) => entry.kind === kind && entry.id !== movingEntryId),
  );
};

/** Tells if a tab can go to a panel: a reorder in its own panel, or a move that its kind allows. */
export const canMovePanelTab = (
  layout: SessionPanelLayout,
  context: Pick<SessionPanelContext, "ownerKind" | "children">,
  entryId: string,
  to: PanelId,
): boolean => {
  const found = findPanelTab(layout, entryId);
  if (!found) return false;
  if (found.panel === to) return true;
  if (found.entry.kind === "new_tab") return false;
  const kind = placementKind(found.entry, context.children);
  return kind !== null && canPlacePanelTab(layout, context, kind, to, entryId);
};

const neighborTabId = (tabs: readonly ResolvedPanelTab[], entryId: string): string | null => {
  const index = tabs.findIndex((tab) => tab.id === entryId);
  if (index < 0) return null;
  return tabs[index + 1]?.id ?? tabs[index - 1]?.id ?? null;
};

const withSelection = (
  layout: SessionPanelLayout,
  panel: PanelId,
  selectionKey: SessionPanelSelectionKey,
  entryId: string | null,
): SessionPanelLayout => {
  if (panel === "bottom") {
    return layout.selectedBottom === entryId ? layout : { ...layout, selectedBottom: entryId };
  }
  if (layout.selectedRight[selectionKey] === entryId) return layout;
  return { ...layout, selectedRight: { ...layout.selectedRight, [selectionKey]: entryId } };
};

const withPanelEntries = (
  layout: SessionPanelLayout,
  panel: PanelId,
  entries: PanelTabEntry[],
): SessionPanelLayout => ({ ...layout, panels: { ...layout.panels, [panel]: entries } });

export const selectPanelTab = (
  layout: SessionPanelLayout,
  context: SessionPanelContext,
  panel: PanelId,
  entryId: string,
): SessionPanelLayout =>
  layout.panels[panel].some((entry) => entry.id === entryId)
    ? withSelection(layout, panel, context.selectionKey, entryId)
    : layout;

/** Selects the neighbor of a selected tab that is about to leave the panel. */
export const selectPanelTabNeighbor = (
  layout: SessionPanelLayout,
  context: SessionPanelContext,
  panel: PanelId,
  entryId: string,
): SessionPanelLayout => {
  const tabs = shownPanelTabs(layout, panel, context);
  if (selectedPanelTabId(layout, panel, context, tabs) !== entryId) return layout;
  return withSelection(layout, panel, context.selectionKey, neighborTabId(tabs, entryId));
};

/** Adds the New tab at the end of the panel, or selects the New tab that the panel has. */
export const addNewPanelTab = (
  layout: SessionPanelLayout,
  context: SessionPanelContext,
  panel: PanelId,
): SessionPanelLayout => {
  const existing = layout.panels[panel].find((entry) => entry.kind === "new_tab");
  if (existing) return withSelection(layout, panel, context.selectionKey, existing.id);
  const entry: NewTabEntry = { id: newTabEntryId(panel), kind: "new_tab" };
  return withSelection(
    withPanelEntries(layout, panel, [...layout.panels[panel], entry]),
    panel,
    context.selectionKey,
    entry.id,
  );
};

/** A tool kind, or a new host tab. The caller gives a new host tab its tab ID. */
export type PanelTabChoice = { kind: ToolTabKind } | { kind: HostTabKind; tabId: string };

const choiceEntry = (choice: PanelTabChoice): PanelTabEntry =>
  "tabId" in choice
    ? HOST_TAB_RULES[choice.kind].newEntry(choice.tabId)
    : { id: choice.kind, kind: choice.kind };

/** Opens the picked kind in place of the panel New tab, or at the end when the panel has none. */
export const pickPanelTabKind = (
  layout: SessionPanelLayout,
  context: SessionPanelContext,
  panel: PanelId,
  choice: PanelTabChoice,
): SessionPanelLayout => {
  const entries = layout.panels[panel];
  const newTabIndex = entries.findIndex((entry) => entry.kind === "new_tab");
  const withoutNewTab = entries.filter((_entry, index) => index !== newTabIndex);
  if (PANEL_TAB_KIND_RULES[choice.kind].cardinality === "unique") {
    const open = findPanelTab(layout, choice.kind);
    if (open) {
      const next = withPanelEntries(layout, panel, withoutNewTab);
      return withSelection(next, open.panel, context.selectionKey, open.entry.id);
    }
  }
  if (!canPlacePanelTab(layout, context, choice.kind, panel)) return layout;
  const entry = choiceEntry(choice);
  const index = newTabIndex < 0 ? withoutNewTab.length : newTabIndex;
  const next = withPanelEntries(layout, panel, insertAt(withoutNewTab, index, entry));
  return withSelection(
    { ...next, closedKinds: next.closedKinds.filter((kind) => kind !== choice.kind) },
    panel,
    context.selectionKey,
    entry.id,
  );
};

/** Puts a new host tab at the end of a panel and selects it. */
export const appendPanelTab = (
  layout: SessionPanelLayout,
  context: SessionPanelContext,
  panel: PanelId,
  choice: Extract<PanelTabChoice, { tabId: string }>,
): SessionPanelLayout => {
  if (!canPlacePanelTab(layout, context, choice.kind, panel)) return layout;
  const entry = choiceEntry(choice);
  return withSelection(
    withPanelEntries(layout, panel, [...layout.panels[panel], entry]),
    panel,
    context.selectionKey,
    entry.id,
  );
};

/**
 * Removes an entry, such as the entry of a host tab that closed. A selection of the entry becomes a
 * selection whose tab is gone, so its panel selects its first tab.
 */
export const removePanelEntry = (
  layout: SessionPanelLayout,
  entryId: string,
): SessionPanelLayout => {
  const found = findPanelTab(layout, entryId);
  if (!found) return layout;
  const entries = layout.panels[found.panel].filter((entry) => entry.id !== entryId);
  return {
    ...withPanelEntries(layout, found.panel, entries),
    ...moveSelections(layout, entryId, null),
  };
};

/** Moves each selection of an entry to another entry, or clears it with null. */
const moveSelections = (
  layout: SessionPanelLayout,
  fromId: string,
  toId: string | null,
): Pick<SessionPanelLayout, "selectedRight" | "selectedBottom"> => {
  const selectedRight = { ...layout.selectedRight };
  for (const key of Object.keys(selectedRight)) {
    if (selectedRight[key] === fromId) selectedRight[key] = toId;
  }
  const selectedBottom = layout.selectedBottom === fromId ? toId : layout.selectedBottom;
  return { selectedRight, selectedBottom };
};

/**
 * Puts a new entry right after an anchor entry, in the panel of the anchor. With `takeSelection`,
 * the new entry takes each remembered selection of the anchor. A layout without the anchor does
 * not change.
 */
export const insertPanelEntryAfter = (
  layout: SessionPanelLayout,
  anchorId: string,
  entry: PanelTabEntry,
  { takeSelection }: { takeSelection: boolean },
): SessionPanelLayout => {
  const anchor = findPanelTab(layout, anchorId);
  if (!anchor) return layout;
  const entries = insertAt(layout.panels[anchor.panel], anchor.index + 1, entry);
  const placed = withPanelEntries(layout, anchor.panel, entries);
  if (!takeSelection) return placed;
  return { ...placed, ...moveSelections(layout, anchorId, entry.id) };
};

/**
 * Puts a new entry at the end of the right panel of an owner whose page may not show, and selects
 * it there for each selection key of the owner. A layout that never showed gets its default tool
 * tabs first, so the entry is the last tab.
 */
export const appendRightPanelEntry = (
  layout: SessionPanelLayout,
  ownerKind: SessionOwnerKind,
  entry: PanelTabEntry,
  selectionKeys: readonly string[] = Object.keys(layout.selectedRight),
): SessionPanelLayout => {
  const isNew =
    layout.panels.right.length === 0 &&
    layout.panels.bottom.length === 0 &&
    layout.closedKinds.length === 0;
  const panels = isNew
    ? withDefaultToolTabs(layout.panels, new Set(), [], ownerKind, new Set())
    : layout.panels;
  const selectedRight = { ...layout.selectedRight };
  for (const key of ownerKind === "chat" ? ["chat"] : selectionKeys) selectedRight[key] = entry.id;
  return { ...layout, panels: { ...panels, right: [...panels.right, entry] }, selectedRight };
};

/** Puts `entry` in place of the entry at `at`. Each selection of the old entry moves to the new one. */
export const replacePanelEntry = (
  layout: SessionPanelLayout,
  at: { panel: PanelId; index: number; entry: PanelTabEntry },
  entry: PanelTabEntry,
): SessionPanelLayout => {
  const entries = [...layout.panels[at.panel]];
  entries[at.index] = entry;
  const placed = withPanelEntries(layout, at.panel, entries);
  if (entry.id === at.entry.id) return placed;
  return { ...placed, ...moveSelections(placed, at.entry.id, entry.id) };
};

const findPreviewFileTab = (layout: SessionPanelLayout) => {
  const index = layout.panels.right.findIndex((entry) => entry.kind === "file" && entry.isPreview);
  const entry = layout.panels.right[index];
  return entry?.kind === "file" ? { panel: "right" as const, index, entry } : null;
};

/**
 * Opens a file from the Files tab, a chat link, or a Diffs tab. An open tab of the file takes the
 * selection in its panel. Else the preview tab of the right panel shows the file, or a new preview
 * tab opens at the end of the right panel.
 */
export const openFilePanelTab = (
  layout: SessionPanelLayout,
  context: SessionPanelContext,
  file: ChatLinkedFile,
  /** The view key of a new preview tab. A preview tab that shows the file keeps its own key. */
  newViewKey: string,
): SessionPanelLayout => {
  const open = findPanelTab(layout, fileEntryId(file));
  if (open) return withSelection(layout, open.panel, context.selectionKey, open.entry.id);
  if (!canHoldKind("file", "right", context.ownerKind)) return layout;
  const preview = findPreviewFileTab(layout);
  const viewKey = preview?.entry.viewKey ?? newViewKey;
  const entry: FileTabEntry = { ...fileTabEntry(file, true), viewKey };
  const placed = preview
    ? replacePanelEntry(layout, preview, entry)
    : withPanelEntries(layout, "right", [...layout.panels.right, entry]);
  return withSelection(placed, "right", context.selectionKey, entry.id);
};

/**
 * Opens a file that the user picked in the New tab of a panel, as a normal tab in place of the New
 * tab. An open tab of the same file moves to that place and becomes normal. A panel without a New
 * tab gets the tab at its end.
 */
export const pickFilePanelTab = (
  layout: SessionPanelLayout,
  context: SessionPanelContext,
  panel: PanelId,
  file: ChatLinkedFile,
): SessionPanelLayout => {
  if (!canHoldKind("file", panel, context.ownerKind)) return layout;
  const entry = fileTabEntry(file, false);
  const open = findPanelTab(layout, entry.id);
  let next = layout;
  if (open) {
    if (open.panel !== panel) next = selectPanelTabNeighbor(next, context, open.panel, entry.id);
    next = withPanelEntries(
      next,
      open.panel,
      next.panels[open.panel].filter((candidate) => candidate.id !== entry.id),
    );
  }
  const entries = next.panels[panel];
  const newTabIndex = entries.findIndex((candidate) => candidate.kind === "new_tab");
  const withoutNewTab = entries.filter((_candidate, index) => index !== newTabIndex);
  const index = newTabIndex < 0 ? withoutNewTab.length : newTabIndex;
  next = withPanelEntries(next, panel, insertAt(withoutNewTab, index, entry));
  return withSelection(next, panel, context.selectionKey, entry.id);
};

/** Makes the preview tab a normal tab, so the next opened file does not replace it. */
export const keepFilePanelTab = (
  layout: SessionPanelLayout,
  entryId: string,
): SessionPanelLayout => {
  const found = findPanelTab(layout, entryId);
  if (found?.entry.kind !== "file" || !found.entry.isPreview) return layout;
  return replacePanelEntry(layout, found, { ...found.entry, isPreview: false });
};

/** The files that the file tabs of a layout show, in panel order. */
export const panelLayoutFiles = (layout: Pick<SessionPanelLayout, "panels">): FileTabEntry[] =>
  PANEL_IDS.flatMap((panel) =>
    layout.panels[panel].filter((entry): entry is FileTabEntry => entry.kind === "file"),
  );

/** Removes a tool tab, a file tab, or the New tab. A host tab leaves when the host closes it. */
export const closePanelTab = (
  layout: SessionPanelLayout,
  context: SessionPanelContext,
  panel: PanelId,
  entryId: string,
): SessionPanelLayout => {
  const entry = layout.panels[panel].find((candidate) => candidate.id === entryId);
  if (!entry || isHostTabKind(entry.kind)) return layout;
  const selected = selectPanelTabNeighbor(layout, context, panel, entryId);
  const next = withPanelEntries(
    selected,
    panel,
    selected.panels[panel].filter((candidate) => candidate.id !== entryId),
  );
  if (!isToolTabKind(entry.kind) || !PANEL_TAB_KIND_RULES[entry.kind].openByDefault) return next;
  return { ...next, closedKinds: [...next.closedKinds, entry.kind] };
};

/** Selects the tab of a view kind, and adds it at the end of the right panel when it has none. */
export const showViewPanelTab = (
  layout: SessionPanelLayout,
  context: SessionPanelContext,
  kind: ViewTabKind,
): SessionPanelLayout => {
  const found = findPanelTab(layout, kind);
  if (found) return withSelection(layout, found.panel, context.selectionKey, kind);
  const withTab = withPanelEntries(layout, "right", [...layout.panels.right, { id: kind, kind }]);
  return withSelection(withTab, "right", context.selectionKey, kind);
};

/** Removes the tab of a view kind. When it was selected, its neighbor takes the selection. */
export const removeViewPanelTab = (
  layout: SessionPanelLayout,
  context: SessionPanelContext,
  kind: ViewTabKind,
): SessionPanelLayout => {
  const found = findPanelTab(layout, kind);
  return found ? closePanelTab(layout, context, found.panel, kind) : layout;
};

/** Reorders a tab in its panel, or moves it to the other panel when its kind allows that panel. */
export const movePanelTab = (
  layout: SessionPanelLayout,
  context: SessionPanelContext,
  entryId: string,
  to: PanelId,
  target: PanelDropTarget,
): SessionPanelLayout => {
  const found = findPanelTab(layout, entryId);
  if (!found || target?.id === entryId || !canMovePanelTab(layout, context, entryId, to)) {
    return layout;
  }
  const { panel: from } = found;
  // A preview tab stays in the right panel, so a move makes it a normal tab.
  const entry =
    from !== to && found.entry.kind === "file" && found.entry.isPreview
      ? { ...found.entry, isPreview: false }
      : found.entry;
  const source = from === to ? layout : selectPanelTabNeighbor(layout, context, from, entryId);
  const remaining = withPanelEntries(
    source,
    from,
    source.panels[from].filter((candidate) => candidate.id !== entryId),
  );
  const targetEntries = remaining.panels[to];
  const targetIndex = target
    ? targetEntries.findIndex((candidate) => candidate.id === target.id)
    : -1;
  let index = targetEntries.length;
  if (targetIndex >= 0) index = target?.position === "after" ? targetIndex + 1 : targetIndex;
  const next = withPanelEntries(remaining, to, insertAt(targetEntries, index, entry));
  return from === to ? next : withSelection(next, to, context.selectionKey, entryId);
};

/**
 * Opens a subagent tab in a given panel. An open tab of the subagent moves to that panel. A new tab
 * goes in place of the New tab of the panel, or at its end. The tab takes the selection.
 */
export function openChildPanelTabIn(
  layout: SessionPanelLayout,
  ownerKind: SessionOwnerKind,
  selectionKey: string,
  entry: ChildPanelEntry,
  panel: PanelId,
): SessionPanelLayout {
  const found = findPanelTab(layout, entry.id);
  if (found?.panel === panel) {
    return withSelection(replacePanelEntry(layout, found, entry), panel, selectionKey, entry.id);
  }
  if (panel === "right" && !found) return openChildPanelTab(layout, ownerKind, selectionKey, entry);
  let next = layout;
  if (found) {
    // The other panel then selects its first tab.
    next = {
      ...withPanelEntries(
        next,
        found.panel,
        next.panels[found.panel].filter((candidate) => candidate.id !== entry.id),
      ),
      ...moveSelections(next, entry.id, null),
    };
  }
  const entries = next.panels[panel];
  const newTabIndex = entries.findIndex((candidate) => candidate.kind === "new_tab");
  const withoutNewTab = entries.filter((_candidate, index) => index !== newTabIndex);
  const index = newTabIndex < 0 ? withoutNewTab.length : newTabIndex;
  next = withPanelEntries(next, panel, insertAt(withoutNewTab, index, entry));
  return withSelection(next, panel, selectionKey, entry.id);
}

/** A changed layout and the panel that shows the tab of the change. */
export type PlacedPanelLayout = { layout: SessionPanelLayout; panel: PanelId };

/**
 * Selects the Subagents tab of an owner in its panel. An owner without the tab gets it at the end
 * of its right panel. Returns the panel of the tab.
 */
export function showSubagentsPanelTab(
  layout: SessionPanelLayout,
  ownerKind: SessionOwnerKind,
  selectionKey: string,
): PlacedPanelLayout {
  const found = findPanelTab(layout, "subagents");
  if (found) {
    return {
      layout: withSelection(layout, found.panel, selectionKey, found.entry.id),
      panel: found.panel,
    };
  }
  const entry: ToolTabEntry = { id: "subagents", kind: "subagents" };
  return {
    layout: appendRightPanelEntry(layout, ownerKind, entry, [selectionKey]),
    panel: "right",
  };
}

/** Selects an open subagent or side chat tab in its panel, or opens it in the right panel. */
export function openChildPanelTab(
  layout: SessionPanelLayout,
  ownerKind: SessionOwnerKind,
  selectionKey: string,
  entry: ChildPanelEntry,
): SessionPanelLayout {
  const found = findPanelTab(layout, entry.id);
  if (found?.panel === "bottom") {
    return withSelection(replacePanelEntry(layout, found, entry), "bottom", selectionKey, entry.id);
  }
  const panel = layout.panels.right;
  const launcher = panel.findIndex((tab) => tab.kind === "new_tab");
  const existing = panel.some((tab) => tab.id === entry.id);
  if (!existing && launcher < 0)
    return appendRightPanelEntry(layout, ownerKind, entry, [selectionKey]);
  const next = withPanelEntries(
    layout,
    "right",
    panel.flatMap((tab): PanelTabEntry[] => {
      if (tab.kind === "new_tab") return existing ? [] : [entry];
      return [tab.id === entry.id ? entry : tab];
    }),
  );
  return withSelection(next, "right", selectionKey, entry.id);
}
