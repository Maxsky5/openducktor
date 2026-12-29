import { TEST_RUNNER_ID } from "@openducktor/frontend-core/test-support/runner-fixture";
import type {
  SessionPanelBrowserModel,
  SessionPanelModel,
  SessionPanelsModel,
} from "@/features/session-panels";
import type { TerminalSessionsModel } from "@openducktor/frontend-core/terminals/use-terminals";
import type { BrowserTabSummary, TerminalSummary } from "@openducktor/contracts";
import { terminalSummaryFixture } from "@openducktor/frontend-core/test-support/terminal-summary-fixture";
import type { TerminalTab } from "@openducktor/frontend-core/terminals/terminal-presentation-state";
import {
  type FileTabEntry,
  fileTabEntry,
  type HostTabSource,
  type ResolvedFileTab,
  type SessionPanelContext,
} from "@/features/session-panels/session-panel-layout";
import { fileTabLabels } from "@/features/session-panels/file-tab-labels";
import { createPanelContentFocusStore } from "@/features/session-panels/panel-content-focus";
import type { ElectronBrowserBridge } from "@/lib/shell-bridge";
import type { ChatLinkedFile } from "@openducktor/frontend-core/sessions/messages/chat-file-link";

export const createTerminalSessionsFixture = (
  overrides: Partial<TerminalSessionsModel> = {},
): TerminalSessionsModel => ({
  scopeKey: null,
  runnerId: TEST_RUNNER_ID,
  isAvailable: true,
  startBlockedReason: null,
  tabs: [],
  closingTabIds: new Set(),
  activityStatus: "ready",
  runningCommandTerminalIds: new Set(),
  isSynced: true,
  mountedTabs: [],
  isLoading: false,
  discoveryError: null,
  discoveryNotice: null,
  onDismissDiscoveryError: () => {},
  transportNotice: null,
  onDismissTransportError: () => {},
  platform: undefined,
  platformError: null,
  controller: null,
  createTerminal: () => null,
  onRetryDiscovery: () => {},
  onRetryCreate: () => {},
  onTitleChange: () => {},
  onClose: async () => ({ closed: true }),
  onLifecycle: () => {},
  onForgotten: () => {},
  ...overrides,
});

/** A ready terminal tab with a running shell. */
export const terminalTab = (
  terminalId: string,
  startedBy: TerminalSummary["startedBy"] = "user",
): TerminalTab => ({
  tabId: `tab:${terminalId}`,
  terminalId,
  summary: terminalSummaryFixture(terminalId, { label: `Shell ${terminalId}`, startedBy }),
  awaitingLifecycleSync: false,
  error: null,
  requestState: "ready",
});

export {
  browserTabIdFixture,
  createBrowserTabSummaryFixture,
} from "@openducktor/frontend-core/test-support/browser-tab-fixtures";

/** An Electron browser bridge that accepts each call and shows no page. */
export const createElectronBrowserBridgeFixture = (
  overrides: Partial<ElectronBrowserBridge> = {},
): ElectronBrowserBridge => ({
  surface: "electron",
  setPan: async () => {},
  subscribePan: () => () => {},
  zoomFactor: () => 1,
  connect: async () => ({ send: async () => {}, close: () => {} }),
  setSurface: async () => {},
  focusPage: async () => {},
  capturePage: async () => "data:image/png;base64,",
  pickFiles: async () => [],
  ...overrides,
});

/** The browser model of a synced owner with no tabs. */
export const createSessionPanelBrowserFixture = (
  overrides: Partial<SessionPanelBrowserModel> = {},
): SessionPanelBrowserModel => ({
  scopeKey: "",
  tabView: () => null,
  tabs: [],
  isSynced: true,
  startBlockedReason: null,
  openingTabIds: new Set(),
  closingTabIds: new Set(),
  openTab: async () => {},
  startTab: () => {},
  closeTab: async () => {},
  ...overrides,
});

/** A right panel with Diffs and Files tabs. A hidden panel has the closed presence. */
export const createSessionPanelFixture = (
  overrides: Partial<SessionPanelModel> = {},
): SessionPanelModel => {
  const isVisible = overrides.isVisible ?? overrides.presence !== "closed";
  const model: SessionPanelModel = {
    panel: "right",
    ownerKey: null,
    presence: isVisible ? "open" : "closed",
    onSettled: () => {},
    onCollapsed: () => {},
    isVisible,
    activeKind: null,
    tabs: [
      { id: "diffs", kind: "diffs" },
      { id: "files", kind: "files" },
    ],
    selectedTabId: "diffs",
    launcher: [],
    focusRequest: 0,
    contentFocus: createPanelContentFocusStore(),
    browserAddressFocus: null,
    browserTabView: null,
    terminals: createTerminalSessionsFixture(),
    terminalMounts: [],
    activeTerminalKey: null,
    onSelect: () => {},
    onClose: () => {},
    onBulkClose: () => {},
    onAddTab: () => {},
    onPick: () => {},
    onPickFile: () => {},
    onKeepFile: () => {},
    onHide: null,
    tabIdBase: `${overrides.panel ?? "right"}-panel`,
    ...overrides,
  };
  const selectedKind = model.tabs.find((tab) => tab.id === model.selectedTabId)?.kind ?? null;
  return {
    ...model,
    activeKind: overrides.activeKind ?? (model.isVisible ? selectedKind : null),
  };
};

export const createSessionPanelsFixture = (
  overrides: Partial<SessionPanelsModel> = {},
): SessionPanelsModel => ({
  right: createSessionPanelFixture(),
  bottom: createSessionPanelFixture({
    panel: "bottom",
    tabs: [],
    selectedTabId: null,
    isVisible: false,
  }),
  rightToggle: { isOpen: true, onToggle: () => {} },
  bottomToggle: { isAvailable: true, isOpen: false, onToggle: () => {} },
  runAction: () => {},
  startBlockedReason: null,
  canMove: () => false,
  onMove: () => {},
  onDrop: () => {},
  terminalClose: { candidate: null, isConfirming: false, onConfirm: () => {}, onCancel: () => {} },
  files: { open: () => {}, openFiles: [], openRootPaths: [] },
  fileClose: { candidate: null, onKeepEditing: () => {}, onDiscard: () => {} },
  bulkClose: { candidate: null, onCancel: () => {}, onConfirm: () => {} },
  platformError: null,
  ...overrides,
});

const hostTabSource = <Tab>(overrides: Partial<HostTabSource<Tab>> = {}): HostTabSource<Tab> => ({
  tabs: [],
  synced: true,
  closingIds: new Set(),
  openingIds: new Set(),
  ...overrides,
});

/** A panel context of a build session, with empty host tab lists. */
export const sessionPanelContext = ({
  terminal,
  browser,
  ...overrides
}: Partial<Omit<SessionPanelContext, "hostTabs">> & {
  terminal?: Partial<HostTabSource<TerminalTab>>;
  browser?: Partial<HostTabSource<BrowserTabSummary>>;
} = {}): SessionPanelContext => ({
  ownerKind: "task",
  selectionKey: "build",
  unavailableKinds: new Set(["ci_checks"]),
  hostTabs: { terminal: hostTabSource(terminal), browser: hostTabSource(browser) },
  ...overrides,
});

/** File tabs as the panel shows them, each with its label among the given tabs. */
export const resolvedFileTabs = (entries: readonly FileTabEntry[]): ResolvedFileTab[] => {
  const labels = fileTabLabels(entries);
  return entries.map((entry) => ({
    ...entry,
    label: labels.get(entry.id) ?? { name: entry.file.relativePath, folder: null },
  }));
};

/** One file tab as the panel shows it. */
export const resolvedFileTab = (file: ChatLinkedFile, isPreview: boolean): ResolvedFileTab => {
  const [tab] = resolvedFileTabs([fileTabEntry(file, isPreview)]);
  if (!tab) throw new Error("A file tab has a label.");
  return tab;
};
