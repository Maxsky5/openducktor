import { startSideChat, type SessionChildTabs } from "./session-child-tabs";
import { errorMessage } from "@openducktor/frontend-core/lib/errors";
import type { BrowserTabSummary, RepoAction } from "@openducktor/contracts";
import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useSyncExternalStore,
} from "react";
import type { ChatLinkedFile } from "@openducktor/frontend-core/sessions/messages/chat-file-link";
import { toast } from "sonner";
import { useSessionViewActive } from "@openducktor/frontend-core/sessions/navigation/session-view-context";
import { type MountedTerminal, type TerminalCloseDialogModel } from "@/features/terminals";
import type { TerminalSessionsModel } from "@openducktor/frontend-core/terminals/use-terminals";
import type { TerminalTab } from "@openducktor/frontend-core/terminals/terminal-presentation-state";
import { terminalCloseNeedsConfirmation } from "@openducktor/frontend-core/terminals/terminal-tab-presentation";
import type { ArchiveFileDraft } from "@openducktor/frontend-core/operations/background-operation-store";
import {
  FILE_TAB_KIND,
  type HostTabKind,
  isHostTabKind,
  isToolTabKind,
  isViewTabKind,
  PANEL_TAB_KINDS,
  type PanelId,
  type PanelTabKind,
  type ToolTabKind,
} from "./panel-tab-kinds";
import {
  addNewPanelTab,
  newTabEntryId,
  appendPanelTab,
  canMovePanelTab,
  canPlacePanelTab,
  closePanelTab,
  emptySessionPanelLayout,
  findPanelTab,
  findTerminalEntry,
  type HostTabActionMap,
  isResolvedHostTab,
  movePanelTab,
  type PanelDropTarget,
  pickPanelTabKind,
  reconcileSessionPanelLayout,
  removeViewPanelTab,
  removePanelEntry,
  resolvePanelTabs,
  type ResolvedHostTab,
  type ResolvedPanelTab,
  type SessionPanelContext,
  type SessionPanelLayout,
  type SessionPanelLayoutUpdate,
  type SessionPanelOwner,
  type SessionPanelSelectionKey,
  selectedPanelTabId,
  selectPanelTab,
  sessionPanelOwnerKey,
  showViewPanelTab,
  shownPanelTabs,
} from "./session-panel-layout";
import type { TerminalListStatus } from "./session-panel-bottom-rules";
import { useSessionPanelLayoutStore } from "./session-panel-layout-store";
import {
  type FileCloseDialogModel,
  type SessionPanelFiles,
  useSessionPanelFileTabs,
} from "./use-session-panel-file-tabs";
import { type PanelContentFocusStore, usePanelContentFocus } from "./panel-content-focus";
import {
  type BrowserAddressFocus,
  type BrowserTabView,
  type LatestBrowserState,
  type SessionPanelBrowserModel,
  useSessionPanelBrowserTabs,
} from "./use-session-panel-browser-tabs";
import {
  type LatestPanelState,
  useSessionPanelTerminalTabs,
} from "./use-session-panel-terminal-tabs";
import {
  type BulkCloseDialogModel,
  type BulkCloseScope,
  useSessionPanelBulkClose,
} from "./use-session-panel-bulk-close";
import {
  type PanelMotion,
  type PanelPresence,
  useSessionPanelVisibility,
} from "./use-session-panel-visibility";

export type { SessionPanelBrowserModel } from "./use-session-panel-browser-tabs";
export type { SessionPanelFiles } from "./use-session-panel-file-tabs";
export type { PanelPresence } from "./use-session-panel-visibility";

/** An action that removes the cause of a disabled launcher card, such as Retry for a failed read. */
type PanelLauncherRecovery = { label: string; disabled: boolean; onRun: () => void };

export type PanelLauncherEntry = {
  kind: ToolTabKind | HostTabKind | "side_chat";
  disabledReason: string | null;
  recovery?: PanelLauncherRecovery;
};

export type SessionPanelModel = {
  panel: PanelId;
  /** The key of the owner, or null without an owner. */
  ownerKey: string | null;
  /** How the panel shows. The page calls `onSettled` when an opening or closing slide ends. */
  presence: PanelPresence;
  onSettled: () => void;
  /** Hides the panel after the user made it zero in size with its separator. */
  onCollapsed: () => void;
  /** True while the panel shows, also while it slides in or out. */
  isVisible: boolean;
  /** The kind of the selected tab while the panel shows, or null. */
  activeKind: ResolvedPanelTab["kind"] | null;
  /** Shown tabs in order. Terminal tabs carry their terminal tab. */
  tabs: ResolvedPanelTab[];
  selectedTabId: string | null;
  launcher: PanelLauncherEntry[];
  focusRequest: number;
  /**
   * The tab whose content waits for keyboard focus, such as a file tab or a New tab. The content
   * calls `done` when it has it.
   */
  contentFocus: PanelContentFocusStore;
  /** The last browser tab that the user opened from a launcher. Its address bar takes focus. */
  browserAddressFocus: BrowserAddressFocus | null;
  /** Renders browser tabs, or null when the page has no browser model. */
  browserTabView: BrowserTabView | null;
  terminals: TerminalSessionsModel;
  terminalMounts: MountedTerminal[];
  /** The mount key of the selected terminal, or null when another tab is selected. */
  activeTerminalKey: string | null;
  onSelect: (entryId: string) => void;
  onClose: (entryId: string) => void;
  /** Closes the other tabs, the tabs to the right, or all tabs of the panel. */
  onBulkClose: (entryId: string, scope: BulkCloseScope) => void;
  onAddTab: () => void;
  onPick: (kind: PanelTabKind) => void;
  /** Opens a file that the user picked in the New tab search, in place of the New tab. */
  onPickFile: (file: ChatLinkedFile) => void;
  /** Makes the preview tab a normal tab. */
  onKeepFile: (entryId: string) => void;
  /** Hides the panel. Only the bottom panel has it, for the narrow layout. */
  onHide: (() => void) | null;
  /** The base of the IDs that link each tab to its content. A terminal content is in a portal. */
  tabIdBase: string;
};

export type SessionPanelsModel = {
  right: SessionPanelModel;
  bottom: SessionPanelModel;
  rightToggle: { isOpen: boolean; onToggle: () => void } | null;
  bottomToggle: { isAvailable: boolean; isOpen: boolean; onToggle: () => void };
  /** Runs a repository action in a new terminal tab at the end of the bottom panel. */
  runAction: (action: RepoAction) => void;
  startBlockedReason: string | null;
  /** Tells if a tab can go to a panel, by a reorder in its panel or a move to the other panel. */
  canMove: (entryId: string, to: PanelId) => boolean;
  /** Moves a tab to the end of a panel when its kind allows that panel. */
  onMove: (entryId: string, to: PanelId) => void;
  onDrop: (entryId: string, to: PanelId, target: PanelDropTarget) => void;
  terminalClose: TerminalCloseDialogModel;
  files: SessionPanelFiles;
  fileClose: FileCloseDialogModel;
  bulkClose: BulkCloseDialogModel;
  platformError: string | null;
};

type SessionPanelsInput = {
  children?: SessionChildTabs;
  owner: SessionPanelOwner | null;
  selectionKey: SessionPanelSelectionKey;
  defaultRightSelection?: ToolTabKind | undefined;
  /** Kinds that the rules allow but that the page cannot show now. */
  unavailableKinds?: ReadonlySet<ToolTabKind>;
  terminals: TerminalSessionsModel;
  /** The browser tabs of the owner. Without it, the panels offer no browser tabs and hide saved ones. */
  browser?: SessionPanelBrowserModel | null;
  /**
   * The tool call that the transcript shows in the right panel, or null when it shows none. Each new
   * `revealRevision` selects the tab and opens the right panel. Closing the tab calls `onClose`.
   */
  toolCallTab?: { revealRevision: number; onClose: () => void } | null;
  /**
   * Keeps the right panel closed while a newly handed-off session finishes startup, then slides
   * it in smoothly once ready instead of snapping the layout mid-startup.
   */
  deferRightReveal?: boolean;
};

type LatestControllerState = LatestPanelState &
  LatestBrowserState & {
    owner: SessionPanelOwner | null;
    isBottomOpen: boolean;
  };

const EMPTY_LAYOUT = emptySessionPanelLayout();
const EMPTY_TERMINAL_TABS: readonly TerminalTab[] = [];
const EMPTY_BROWSER_TABS: readonly BrowserTabSummary[] = [];
const EMPTY_TAB_IDS: ReadonlySet<string> = new Set();
const NO_UNAVAILABLE_KINDS: ReadonlySet<ToolTabKind> = new Set();
const EMPTY_LAYOUT_SNAPSHOT = (): SessionPanelLayout => EMPTY_LAYOUT;
const NO_LAYOUTS: ReadonlyMap<string, SessionPanelLayout> = new Map();
const NO_LAYOUTS_SNAPSHOT = (): ReadonlyMap<string, SessionPanelLayout> => NO_LAYOUTS;

/** Why the launcher cannot open a tab of each host-tab kind now, and how to remove that cause. */
type LauncherBlocks = Record<HostTabKind, Pick<PanelLauncherEntry, "disabledReason" | "recovery">>;

/** The kinds that a panel can open now. An open unique kind has no entry, because its tab shows. */
const launcherFor = (
  panel: PanelId,
  layout: SessionPanelLayout,
  context: SessionPanelContext,
  blocks: LauncherBlocks,
): PanelLauncherEntry[] =>
  PANEL_TAB_KINDS.flatMap((kind): PanelLauncherEntry[] => {
    // A view kind shows what the page opens for a moment, so the launcher does not offer it. The
    // launcher offers files through its search field.
    if (
      kind === "subagent" ||
      isViewTabKind(kind) ||
      kind === FILE_TAB_KIND ||
      context.unavailableKinds.has(kind)
    ) {
      return [];
    }
    if (!canPlacePanelTab(layout, context, kind, panel)) return [];
    if (kind === "side_chat")
      return context.children
        ? [{ kind, disabledReason: context.children.startBlockedReason }]
        : [];
    return [isHostTabKind(kind) ? { kind, ...blocks[kind] } : { kind, disabledReason: null }];
  });

/** Closes a host tab with the actions of its kind. */
const closeHostTab = <Kind extends HostTabKind>(
  actions: HostTabActionMap,
  kind: Kind,
  panel: PanelId,
  tab: ResolvedHostTab<Kind>,
  confirmed: boolean,
): void => actions[kind].close(panel, tab, confirmed);

const mountKey = (scopeKey: string, tabId: string): string => `${scopeKey}:${tabId}`;

/** The state of the terminal list of the page for the owner. A failure wins over a stale list. */
const terminalListStatus = (
  isOwnerList: boolean,
  discoveryError: string | null,
  synced: boolean,
): TerminalListStatus => {
  if (!isOwnerList) return "other_owner";
  if (discoveryError !== null) return "failed";
  return synced ? "synced" : "loading";
};

type PanelTerminalMounts = { right: MountedTerminal[]; bottom: MountedTerminal[] };

/**
 * Places the mounted terminals of all scopes in the panel that holds them, so a switch between
 * owners does not mount a viewport again. Only the terminals of the selected owner show.
 */
const placeMountedTerminals = (
  mountedTabs: TerminalSessionsModel["mountedTabs"],
  ownerKey: string | null,
  layout: SessionPanelLayout,
  otherLayouts: ReadonlyMap<string, SessionPanelLayout>,
): PanelTerminalMounts => {
  const mounts: PanelTerminalMounts = { right: [], bottom: [] };
  for (const mounted of mountedTabs) {
    const isOwner = mounted.scopeKey === ownerKey;
    const placement = isOwner ? layout : (otherLayouts.get(mounted.scopeKey) ?? null);
    const found = placement ? findTerminalEntry(placement, mounted.tab) : null;
    mounts[found?.panel ?? "bottom"].push({
      key: mountKey(mounted.scopeKey, mounted.tab.tabId),
      scopeKey: mounted.scopeKey,
      runnerId: mounted.runnerId,
      tab: mounted.tab,
      value: isOwner && found ? found.entry.id : null,
    });
  }
  return mounts;
};

type PanelActions = {
  selectTab: (panel: PanelId, entryId: string) => void;
  closeTab: (panel: PanelId, entryId: string) => void;
  bulkCloseTabs: (panel: PanelId, entryId: string, scope: BulkCloseScope) => void;
  addTab: (panel: PanelId) => void;
  pickKind: (panel: PanelId, kind: PanelTabKind) => void;
  pickFile: (panel: PanelId, file: ChatLinkedFile) => void;
  keepFile: (entryId: string) => void;
  hideBottom: () => void;
};

const usePanelModel = (
  panel: PanelId,
  state: {
    presence: PanelPresence;
    onSettled: () => void;
    onCollapsed: () => void;
    layout: SessionPanelLayout;
    tabs: ResolvedPanelTab[];
    selectedTabId: string | null;
    context: SessionPanelContext;
    ownerKey: string | null;
    focusRequest: number;
    contentFocus: PanelContentFocusStore;
    browserAddressFocus: BrowserAddressFocus | null;
    blockedReasons: LauncherBlocks;
    browserTabView: BrowserTabView | null;
    terminals: TerminalSessionsModel;
    terminalMounts: MountedTerminal[];
  },
  actions: PanelActions,
): SessionPanelModel => {
  const { presence, onSettled, onCollapsed, layout, tabs, selectedTabId, context, ownerKey } =
    state;
  const { focusRequest, contentFocus, browserAddressFocus, blockedReasons } = state;
  const { browserTabView } = state;
  const { terminals, terminalMounts } = state;
  const { selectTab, closeTab, bulkCloseTabs, addTab, pickKind, pickFile, keepFile, hideBottom } =
    actions;
  const tabIdBase = useId();
  return useMemo(() => {
    const isVisible = presence !== "closed";
    const selectedTab = tabs.find((tab) => tab.id === selectedTabId);
    return {
      panel,
      ownerKey,
      presence,
      onSettled,
      onCollapsed,
      isVisible,
      activeKind: isVisible ? (selectedTab?.kind ?? null) : null,
      tabs,
      selectedTabId,
      launcher: launcherFor(panel, layout, context, blockedReasons),
      focusRequest,
      contentFocus,
      browserAddressFocus,
      browserTabView,
      terminals,
      terminalMounts,
      activeTerminalKey:
        selectedTab?.kind === "terminal" && ownerKey !== null
          ? mountKey(ownerKey, selectedTab.terminal.tabId)
          : null,
      onSelect: (entryId) => selectTab(panel, entryId),
      onClose: (entryId) => closeTab(panel, entryId),
      onBulkClose: (entryId, scope) => bulkCloseTabs(panel, entryId, scope),
      onAddTab: () => addTab(panel),
      onPick: (kind) => pickKind(panel, kind),
      onPickFile: (file) => pickFile(panel, file),
      onKeepFile: keepFile,
      onHide: panel === "bottom" ? hideBottom : null,
      tabIdBase,
    };
  }, [
    addTab,
    blockedReasons,
    browserAddressFocus,
    browserTabView,
    bulkCloseTabs,
    closeTab,
    contentFocus,
    context,
    focusRequest,
    hideBottom,
    keepFile,
    layout,
    onCollapsed,
    onSettled,
    ownerKey,
    panel,
    pickFile,
    pickKind,
    presence,
    selectTab,
    selectedTabId,
    tabIdBase,
    tabs,
    terminalMounts,
    terminals,
  ]);
};

/** Reads the layout of the owner from the store, and saves reconcile results and read errors. */
const useOwnerLayout = (owner: SessionPanelOwner | null, context: SessionPanelContext) => {
  const layoutStore = useSessionPanelLayoutStore();
  const ownerKey = owner ? sessionPanelOwnerKey(owner) : null;
  const readOwnerLayout = useMemo(
    () => (owner ? () => layoutStore.read(owner) : EMPTY_LAYOUT_SNAPSHOT),
    [layoutStore, owner],
  );
  const storedLayout = useSyncExternalStore(layoutStore.subscribe, readOwnerLayout);
  const layout = useMemo(
    () => (owner ? reconcileSessionPanelLayout(storedLayout, context) : EMPTY_LAYOUT),
    [context, owner, storedLayout],
  );

  // Write reconcile results back, so a later page mount keeps the terminal positions. A store change
  // after this render, such as a new terminal tab, wins, and the next render reconciles it.
  useEffect(() => {
    if (!owner || layout === storedLayout) return;
    layoutStore.update(owner, (current) => (current === storedLayout ? layout : current));
  }, [layout, layoutStore, owner, storedLayout]);

  const ownerRef = useRef(owner);
  useLayoutEffect(() => {
    ownerRef.current = owner;
  });
  useEffect(() => {
    const current = ownerRef.current;
    if (!current || ownerKey === null) return;
    const error = layoutStore.takeReadError(current);
    if (error) {
      toast.error("Could not restore the saved panels", {
        description: `${error} The default panels are shown.`,
      });
    }
  }, [layoutStore, ownerKey]);

  return layout;
};

/**
 * Owns the tab layout of the right and bottom panels for one task or chat. The page shell calls it
 * and gives each panel its content.
 */
export function useSessionPanels({
  children,
  owner,
  selectionKey,
  defaultRightSelection,
  unavailableKinds = NO_UNAVAILABLE_KINDS,
  terminals,
  browser = null,
  toolCallTab = null,
  deferRightReveal = false,
}: SessionPanelsInput): SessionPanelsModel {
  const isActive = useSessionViewActive();
  const layoutStore = useSessionPanelLayoutStore();
  const ownerKey = owner ? sessionPanelOwnerKey(owner) : null;
  const isOwnerTerminals = ownerKey !== null && terminals.scopeKey === ownerKey;
  const hasBrowser = browser !== null;
  const ownerBrowser = browser !== null && browser.scopeKey === ownerKey ? browser : null;
  const hasToolCall = toolCallTab !== null;
  const allUnavailableKinds = useMemo<ReadonlySet<PanelTabKind>>(() => {
    const kinds = new Set<PanelTabKind>(unavailableKinds);
    if (!children?.sideChats.supported) kinds.add("side_chat");
    if (!hasBrowser) kinds.add("browser");
    if (!hasToolCall) kinds.add("tool_call");
    return kinds;
  }, [hasBrowser, hasToolCall, unavailableKinds, children?.sideChats.supported]);
  const context = useMemo<SessionPanelContext>(
    () => ({
      ownerKind: owner?.kind ?? "task",
      selectionKey,
      ...(defaultRightSelection
        ? { defaultRightSelection }
        : owner?.kind === "chat"
          ? { defaultRightSelection: "diffs" as const }
          : {}),
      unavailableKinds: allUnavailableKinds,
      children: children && {
        parentKey: children.parentKey,
        inventory: children.sideChats.ready ? children.sideChats.workspaceSideChatIds : null,
        rows: children.sideChats.all,
        startBlockedReason: children.sideChats.starting
          ? "Starting side chat…"
          : children.sideChats.blockedReason,
      },
      hostTabs: {
        terminal: {
          tabs: isOwnerTerminals ? terminals.tabs : EMPTY_TERMINAL_TABS,
          synced: isOwnerTerminals && terminals.isSynced,
          closingIds: isOwnerTerminals ? terminals.closingTabIds : EMPTY_TAB_IDS,
          openingIds: EMPTY_TAB_IDS,
        },
        browser: {
          tabs: ownerBrowser?.tabs ?? EMPTY_BROWSER_TABS,
          synced: ownerBrowser?.isSynced ?? false,
          closingIds: ownerBrowser?.closingTabIds ?? EMPTY_TAB_IDS,
          openingIds: ownerBrowser?.openingTabIds ?? EMPTY_TAB_IDS,
        },
      },
    }),
    [
      children,
      isOwnerTerminals,
      owner?.kind,
      ownerBrowser?.closingTabIds,
      ownerBrowser?.isSynced,
      ownerBrowser?.openingTabIds,
      ownerBrowser?.tabs,
      selectionKey,
      defaultRightSelection,
      allUnavailableKinds,
      terminals.closingTabIds,
      terminals.isSynced,
      terminals.tabs,
    ],
  );
  const layout = useOwnerLayout(owner, context);
  const rightTabs = useMemo(() => shownPanelTabs(layout, "right", context), [context, layout]);
  const bottomResolution = useMemo(
    () => resolvePanelTabs(layout, "bottom", context),
    [context, layout],
  );
  const bottomTabs = bottomResolution.shown;
  const { discoveryError } = terminals;
  const visibility = useSessionPanelVisibility({
    owner,
    bottomTabs,
    bottomClosingTabs: bottomResolution.closing,
    terminalList: terminalListStatus(
      isOwnerTerminals,
      discoveryError,
      context.hostTabs.terminal.synced,
    ),
    isActive,
    deferRightReveal,
  });
  const { isRightOpen, isBottomOpen, setBottomOpen, toggleRight, showRight, requestFocus } =
    visibility;
  const rightSelected = selectedPanelTabId(layout, "right", context, rightTabs);
  const bottomSelected = selectedPanelTabId(layout, "bottom", context, bottomTabs);

  const latestState: LatestControllerState = {
    owner,
    ownerKey,
    context,
    layout,
    terminals,
    browser: ownerBrowser,
    isRightOpen,
    isBottomOpen,
    tabs: { right: rightTabs, bottom: bottomTabs },
    selected: { right: rightSelected, bottom: bottomSelected },
  };
  const latest = useRef(latestState);
  useLayoutEffect(() => {
    latest.current = latestState;
  });

  const update = useCallback<SessionPanelLayoutUpdate>(
    (mutate) => {
      const { owner: currentOwner, context: currentContext } = latest.current;
      if (!currentOwner) return;
      layoutStore.update(currentOwner, (current) =>
        mutate(reconcileSessionPanelLayout(current, currentContext), currentContext),
      );
    },
    [layoutStore],
  );
  const latestToolCallTab = useRef(toolCallTab);
  const latestShowRight = useRef(showRight);
  useLayoutEffect(() => {
    latestToolCallTab.current = toolCallTab;
    latestShowRight.current = showRight;
  });
  // Each press on a tool call of the transcript shows its tab and the right panel. The tab leaves
  // when the transcript shows no call.
  const toolCallRevealRevision = toolCallTab?.revealRevision ?? null;
  useEffect(() => {
    if (toolCallRevealRevision === null) {
      update((current, ctx) => removeViewPanelTab(current, ctx, "tool_call"));
      return;
    }
    update((current, ctx) => showViewPanelTab(current, ctx, "tool_call"));
    latestShowRight.current();
  }, [toolCallRevealRevision, update]);
  const defaultContentFocus = usePanelContentFocus();
  const contentFocus = children?.contentFocus ?? defaultContentFocus;
  const requestContentFocus = contentFocus.request;
  const { actions: terminalActions, terminalClose } = useSessionPanelTerminalTabs({
    ownerKey,
    latest,
    update,
    requestFocus,
  });
  const { addressFocus, actions: browserActions } = useSessionPanelBrowserTabs({
    ownerKey,
    isActive,
    layout,
    browser: ownerBrowser,
    latest,
    update,
    showRight,
  });

  const pendingBottomOpen = useRef<string | null>(null);
  const hasBottomEntries = layout.panels.bottom.length > 0;
  const { createTerminal, isLoading: isLoadingTerminals } = terminals;
  useEffect(() => {
    if (pendingBottomOpen.current === null) return;
    if (
      pendingBottomOpen.current !== ownerKey ||
      !isBottomOpen ||
      discoveryError !== null ||
      hasBottomEntries
    ) {
      pendingBottomOpen.current = null;
      return;
    }
    if (isLoadingTerminals || !context.hostTabs.terminal.synced) return;
    // Consume the open request once, so a later refresh cannot start a closed terminal again.
    pendingBottomOpen.current = null;
    const tabId = createTerminal();
    if (tabId !== null) {
      update((current, ctx) => appendPanelTab(current, ctx, "bottom", { kind: "terminal", tabId }));
    }
  }, [
    context.hostTabs.terminal.synced,
    createTerminal,
    discoveryError,
    hasBottomEntries,
    isBottomOpen,
    isLoadingTerminals,
    ownerKey,
    update,
  ]);

  const toggleBottomWith = useCallback(
    (motion: PanelMotion): void => {
      const current = latest.current;
      if (current.ownerKey === null) return;
      const opening = !current.isBottomOpen;
      pendingBottomOpen.current =
        opening &&
        current.layout.panels.bottom.length === 0 &&
        current.terminals.discoveryError === null
          ? current.ownerKey
          : null;
      setBottomOpen(opening, motion);
      if (opening) requestFocus("bottom");
    },
    [requestFocus, setBottomOpen],
  );
  const toggleBottom = useCallback((): void => toggleBottomWith("slide"), [toggleBottomWith]);

  const hideBottom = useCallback((): void => {
    pendingBottomOpen.current = null;
    setBottomOpen(false);
  }, [setBottomOpen]);
  // A drag already made the panel zero in size, so it hides without a slide.
  const collapseBottom = useCallback((): void => {
    pendingBottomOpen.current = null;
    setBottomOpen(false, "instant");
  }, [setBottomOpen]);
  const selectTab = useCallback(
    (panel: PanelId, entryId: string): void => {
      update((current, ctx) => selectPanelTab(current, ctx, panel, entryId));
      if (latest.current.tabs[panel].some((tab) => tab.id === entryId && tab.kind === "terminal")) {
        requestFocus(panel);
      }
    },
    [requestFocus, update],
  );
  const hostTabActions = useMemo<HostTabActionMap>(
    () => ({ terminal: terminalActions, browser: browserActions }),
    [browserActions, terminalActions],
  );
  const showPanel = useCallback(
    (panel: PanelId): void => {
      if (panel === "bottom") {
        pendingBottomOpen.current = null;
        if (!latest.current.isBottomOpen) setBottomOpen(true);
      } else if (!latest.current.isRightOpen) {
        showRight();
      }
    },
    [setBottomOpen, showRight],
  );
  const {
    files,
    fileClose,
    pickFile,
    keepFile,
    requestClose: requestFileClose,
    leavePolicy: fileLeavePolicy,
    draftOf: fileDraftOf,
  } = useSessionPanelFileTabs({
    layout,
    ownerKey,
    latest,
    update,
    showPanel,
    requestFileFocus: requestContentFocus,
  });
  /**
   * Closes one tab. `batch` marks a tab of a bulk close that the user confirmed: the tab skips its
   * own question, and a file tab adds its dropped draft to the batch. A file that saves now stays.
   */
  const closeTabWith = useCallback(
    (panel: PanelId, tab: ResolvedPanelTab, batch: ArchiveFileDraft[] | null): void => {
      const entryId = tab.id;
      if (
        tab.kind === "side_chat" &&
        tab.sideChatId !== null &&
        !tab.row.sideChat.used &&
        children
      ) {
        const owner = latest.current.owner;
        if (!owner) return;
        void children.sideChats
          .discard(tab.row.sideChat)
          .then(() => {
            layoutStore.update(owner, (layout) => removePanelEntry(layout, entryId));
          })
          .catch((error) =>
            toast.error("Could not close side chat", { description: errorMessage(error) }),
          );
        return;
      }
      if (isResolvedHostTab(tab)) {
        closeHostTab(hostTabActions, tab.kind, panel, tab, batch !== null);
        return;
      }
      if (tab.kind === "file") {
        if (batch === null) {
          if (!requestFileClose(panel, tab)) return;
        } else {
          const policy = fileLeavePolicy(tab);
          if (policy === "defer") return;
          const draft = policy === "confirm" ? fileDraftOf(tab) : null;
          if (draft) batch.push(draft);
        }
      }
      update((current, ctx) => closePanelTab(current, ctx, panel, entryId));
      if (tab.kind === "tool_call") latestToolCallTab.current?.onClose();
    },
    [children, layoutStore, hostTabActions, requestFileClose, fileLeavePolicy, fileDraftOf, update],
  );
  const closeTab = useCallback(
    (panel: PanelId, entryId: string): void => {
      const tab = latest.current.tabs[panel].find((candidate) => candidate.id === entryId);
      if (tab) closeTabWith(panel, tab, null);
    },
    [closeTabWith],
  );
  const needsCloseQuestion = useCallback(
    (tab: ResolvedPanelTab): "file" | "terminal" | null => {
      if (tab.kind === "file") return fileLeavePolicy(tab) === "confirm" ? "file" : null;
      if (tab.kind !== "terminal") return null;
      const running = latest.current.terminals.runningCommandTerminalIds;
      return terminalCloseNeedsConfirmation(tab.terminal, running) ? "terminal" : null;
    },
    [fileLeavePolicy],
  );
  const { request: bulkCloseTabs, bulkClose } = useSessionPanelBulkClose({
    ownerKey,
    latest,
    update,
    needsQuestion: needsCloseQuestion,
    closeConfirmed: closeTabWith,
  });
  const addTab = useCallback(
    (panel: PanelId): void => {
      pendingBottomOpen.current = null;
      update((current, ctx) => addNewPanelTab(current, ctx, panel));
      requestContentFocus(newTabEntryId(panel));
      if (panel === "bottom") setBottomOpen(true);
      else showRight();
    },
    [requestContentFocus, setBottomOpen, showRight, update],
  );
  const pickKind = useCallback(
    (panel: PanelId, kind: PanelTabKind): void => {
      if (kind === "side_chat" && children) {
        startSideChat(children);
        return;
      }
      if (isHostTabKind(kind)) {
        hostTabActions[kind].pick(panel);
        return;
      }
      // The launcher does not offer view kinds. A page opens them with its own action.
      if (!isToolTabKind(kind)) return;
      update((current, ctx) => pickPanelTabKind(current, ctx, panel, { kind }));
    },
    [children, hostTabActions, update],
  );
  // The panels call this during render, so it reads the layout of the current render.
  const canMove = useCallback(
    (entryId: string, to: PanelId): boolean => canMovePanelTab(layout, context, entryId, to),
    [context, layout],
  );
  const dropTab = useCallback(
    (entryId: string, to: PanelId, target: PanelDropTarget): void => {
      const { layout: current, context: currentContext } = latest.current;
      const found = findPanelTab(current, entryId);
      if (!found || !canMovePanelTab(current, currentContext, entryId, to)) return;
      update((layoutState, ctx) => movePanelTab(layoutState, ctx, entryId, to, target));
      if (found.panel === to) return;
      if (to === "bottom") setBottomOpen(true);
      if (to === "right" && !latest.current.isRightOpen) toggleRight();
      if (found.entry.kind === "terminal") requestFocus(to);
    },
    [requestFocus, setBottomOpen, toggleRight, update],
  );
  const moveTab = useCallback(
    (entryId: string, to: PanelId): void => dropTab(entryId, to, null),
    [dropTab],
  );
  const runAction = useCallback(
    (action: RepoAction): void => {
      const tabId = latest.current.terminals.createTerminal(action);
      if (tabId === null) return;
      update((current, ctx) => appendPanelTab(current, ctx, "bottom", { kind: "terminal", tabId }));
      setBottomOpen(true);
      requestFocus("bottom");
    },
    [requestFocus, setBottomOpen, update],
  );

  // Read the layouts of other owners only for their terminals, so a layout write of any owner does
  // not place the terminals of this owner again.
  const hasOtherOwnerMounts = terminals.mountedTabs.some(
    (mounted) => mounted.scopeKey !== ownerKey,
  );
  const otherLayouts = useSyncExternalStore(
    layoutStore.subscribe,
    hasOtherOwnerMounts ? layoutStore.snapshot : NO_LAYOUTS_SNAPSHOT,
  );
  const terminalMounts = useMemo(
    () => placeMountedTerminals(terminals.mountedTabs, ownerKey, layout, otherLayouts),
    [layout, otherLayouts, ownerKey, terminals.mountedTabs],
  );
  const actions: PanelActions = {
    selectTab,
    closeTab,
    bulkCloseTabs,
    addTab,
    pickKind,
    pickFile,
    keepFile,
    hideBottom,
  };
  const terminalBlockedReason = terminals.startBlockedReason;
  const { onRetryDiscovery } = terminals;
  const browserBlockedReason = browser?.startBlockedReason ?? null;
  const blockedReasons = useMemo<LauncherBlocks>(
    () => ({
      // A failed discovery blocks new terminals, so the card offers Retry in every panel.
      terminal:
        discoveryError === null
          ? { disabledReason: terminalBlockedReason }
          : {
              disabledReason: terminalBlockedReason,
              recovery: {
                label: "Retry terminal discovery",
                disabled: isLoadingTerminals,
                onRun: onRetryDiscovery,
              },
            },
      browser: { disabledReason: browserBlockedReason },
    }),
    [
      browserBlockedReason,
      discoveryError,
      onRetryDiscovery,
      isLoadingTerminals,
      terminalBlockedReason,
    ],
  );
  const shared = {
    context,
    layout,
    ownerKey,
    terminals,
    browserAddressFocus: addressFocus,
    blockedReasons,
    browserTabView: browser?.tabView ?? null,
  };
  const right = usePanelModel(
    "right",
    {
      ...shared,
      presence: visibility.presence.right,
      onSettled: visibility.settleRight,
      onCollapsed: visibility.hideRightAtOnce,
      tabs: rightTabs,
      selectedTabId: rightSelected,
      focusRequest: visibility.focusRequest.right,
      contentFocus,
      terminalMounts: terminalMounts.right,
    },
    actions,
  );
  const bottom = usePanelModel(
    "bottom",
    {
      ...shared,
      presence: visibility.presence.bottom,
      onSettled: visibility.settleBottom,
      onCollapsed: collapseBottom,
      tabs: bottomTabs,
      selectedTabId: bottomSelected,
      focusRequest: visibility.focusRequest.bottom,
      contentFocus,
      terminalMounts: terminalMounts.bottom,
    },
    actions,
  );
  const hasOwner = owner !== null;
  return useMemo(
    () => ({
      right,
      bottom,
      rightToggle: hasOwner ? { isOpen: isRightOpen, onToggle: toggleRight } : null,
      bottomToggle: { isAvailable: hasOwner, isOpen: isBottomOpen, onToggle: toggleBottom },
      runAction,
      startBlockedReason: terminals.startBlockedReason,
      canMove,
      onMove: moveTab,
      onDrop: dropTab,
      terminalClose,
      files,
      fileClose,
      bulkClose,
      platformError: terminals.platformError,
    }),
    [
      bottom,
      bulkClose,
      canMove,
      dropTab,
      fileClose,
      files,
      hasOwner,
      isBottomOpen,
      isRightOpen,
      moveTab,
      right,
      runAction,
      terminalClose,
      terminals.platformError,
      terminals.startBlockedReason,
      toggleBottom,
      toggleRight,
    ],
  );
}
