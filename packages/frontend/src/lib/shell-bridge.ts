import type { ResourceData } from "@/types/resource-source";
import type {
  AppUpdateCommandResult,
  AppUpdateState,
  ArtifactPreviewEnvironment,
  TaskAssetRenderContext,
  BrowserFailure,
  BrowserFrameSource,
  BrowserNavigation,
  DevicePage,
  PortForwardInput,
} from "@openducktor/contracts";
import { createHostClient } from "@openducktor/host-client";
import type { HostConnection } from "@openducktor/frontend-core/connection/host-connection";
import { connectedHostConnectionState } from "@openducktor/frontend-core/connection/host-connection-state";
import type { NotificationBridge } from "@openducktor/frontend-core/platform/notification-bridge";
import type { SystemWake } from "@openducktor/frontend-core/platform/system-wake";
import type { TerminalBridge } from "@openducktor/frontend-core/terminals/terminal-bridge";

export type ShellCapabilities = {
  canOpenExternalUrls: boolean;
  canPreviewLocalAttachments: boolean;
};

export type AppUpdateBridge = {
  check(input: { initiator: "settings" | "menu" }): Promise<AppUpdateCommandResult>;
  download(): Promise<AppUpdateCommandResult>;
  getState(): Promise<AppUpdateState>;
  install(): Promise<AppUpdateCommandResult>;
  subscribeState(listener: (state: AppUpdateState) => void): Promise<() => void>;
};

type BrowserChannelState = "connected" | "disconnected";

export type BrowserChannelConnection = {
  send(message: Uint8Array): Promise<void>;
  close(): void | Promise<void>;
};

/** The page point at the top-left corner of the page area of a tab. */
export type ElectronPagePan = { tabId: string; x: number; y: number };

/** Electron shows each tab in a native page view that this bridge places over the page slot. */
export type ElectronBrowserBridge = {
  surface: "electron";
  /** Opens the browser channel of this window: picker, anchors, markers, and shortcuts. */
  connect(
    onMessage: (message: Uint8Array) => void,
    onStateChange: (state: BrowserChannelState) => void,
    onFailure: (failure: BrowserFailure) => void,
  ): Promise<BrowserChannelConnection>;
  /**
   * Places the page in its window, or moves it out of every window while no panel shows it. A
   * covered page keeps its place and keeps drawing, but the user cannot see it.
   */
  setSurface(input: {
    tabId: string;
    visible: boolean;
    covered?: boolean;
    bounds?: { x: number; y: number; width: number; height: number };
  }): Promise<void>;
  /** Pans a page in CSS px of this window. The host keeps the pan inside the page. */
  setPan(input: ElectronPagePan): Promise<void>;
  /**
   * The pan of each page that this window shows, in device-independent pixels of the window, when
   * it shows and after each change. Divide by `zoomFactor()` for CSS px.
   */
  subscribePan(listener: (pan: ElectronPagePan) => void): () => void;
  /** Device-independent pixels of the window for each CSS px of this window. */
  zoomFactor(): number;
  /** Gives the page the keyboard focus after a user navigation. */
  focusPage(tabId: string): Promise<void>;
  /** A PNG data URL of the page as it shows, for a snapshot under a host overlay. */
  capturePage(tabId: string): Promise<string>;
  /** Opens the OS file dialog. An empty list means that the user canceled. */
  pickFiles(input: { multiple: boolean; accept: readonly string[] }): Promise<string[]>;
};

/** Places the native page view of a tab over its page slot. */
export type ElectronPageViewBridge = Pick<
  ElectronBrowserBridge,
  "setSurface" | "setPan" | "subscribePan" | "zoomFactor" | "focusPage" | "capturePage"
>;

export type DevicePageEvent = {
  tabId: string;
  /** The new state of the page, or null when the page ended. */
  page: DevicePage | null;
  /** The first event of a page that another page opened. */
  openerTabId?: string | undefined;
};

/**
 * The pages of other runners that the desktop app renders on this computer. The host does not know
 * these pages.
 */
export type DevicePagesBridge = {
  subscribe(listener: (event: DevicePageEvent) => void): () => void;
  /** Opens a loopback page of the runner through a tunnel. */
  open(tabId: string, input: PortForwardInput): Promise<void>;
  navigate(tabId: string, navigation: BrowserNavigation): Promise<void>;
  close(tabId: string): Promise<void>;
  view: ElectronPageViewBridge;
};

/** Pages that this browser shows itself, in the iframes of user tabs. */
export type BrowserFrameBridge = {
  /** How the iframe shows a page: from a preview of a host page, at its own URL, or not at all. */
  source(url: string): Promise<BrowserFrameSource>;
};

/**
 * The web runner shows each user tab in an iframe that this browser draws itself. Agent tabs run
 * on the host and do not show.
 */
export type FrameBrowserBridge = {
  surface: "frame";
  /** Null when the app does not run on the host machine, so it cannot show browser tabs. */
  frames: BrowserFrameBridge | null;
};

export type BrowserBridge = ElectronBrowserBridge | FrameBrowserBridge;

export type ShellBridge = HostConnection & {
  portForwards?: import("@openducktor/contracts").PortForwardBridge | undefined;
  /** Desktop only: the tabs that show dev pages of other runners. */
  devicePages?: DevicePagesBridge;
  forwardServer?: string;
  shortcuts?: import("@openducktor/contracts").ElectronShortcutBridge;
  dispose?: () => Promise<void>;
  setActive?: (active: boolean) => void;
  remoteAccess?: import("@openducktor/contracts").RemoteAccessBridge;
  remoteConnection?: Pick<
    import("@openducktor/host-client/remote").RemoteHostClient,
    "readState" | "subscribeState" | "retry" | "connect" | "disconnect"
  >;
  appUpdates: AppUpdateBridge;
  getArtifactPreviewEnvironment(): Promise<ArtifactPreviewEnvironment>;
  capabilities: ShellCapabilities;
  notifications: NotificationBridge;
  openExternalUrl: (url: string) => Promise<void>;
  resolveMediaSource(
    streamId: string,
  ): Promise<{ src: string; crossOrigin: "anonymous" | "use-credentials" }>;
  resolveLocalAttachmentPreview: (
    input: { runnerId: string; path: string },
    signal: AbortSignal,
  ) => Promise<ResourceData>;
  resolveTaskAssetSource: (
    context: TaskAssetRenderContext,
    signal: AbortSignal,
  ) => Promise<ResourceData>;
  terminals: TerminalBridge;
  browser: BrowserBridge;
  editorClipboard?: {
    readText(type?: string): Promise<string> | string;
  };
  /** Only the desktop shell reports a wake from sleep. */
  systemWake?: SystemWake;
};

const DEFAULT_UNAVAILABLE_MESSAGE =
  "OpenDucktor shell bridge is not configured. Start through the desktop shell or @openducktor/web.";

const unavailableSync = (): never => {
  throw new Error(DEFAULT_UNAVAILABLE_MESSAGE);
};

const failUnavailable = async (): Promise<never> => {
  throw new Error(DEFAULT_UNAVAILABLE_MESSAGE);
};

type DisabledAppUpdateState = Extract<AppUpdateState, { status: "disabled" }>;

export const createDisabledAppUpdateBridge = (state: DisabledAppUpdateState): AppUpdateBridge => {
  const reject =
    (operation: "check" | "download" | "install") => async (): Promise<AppUpdateCommandResult> => ({
      accepted: false,
      rejection: { code: state.disabledCode, message: state.disabledReason, operation },
      state,
    });

  return {
    check: reject("check"),
    download: reject("download"),
    getState: async () => state,
    install: reject("install"),
    subscribeState: async () => () => {},
  };
};

export const createUnavailableShellBridge = (): ShellBridge => ({
  subscribeBackgroundOperationProgress: failUnavailable,
  subscribeStartupProgress: failUnavailable,
  connectionState: connectedHostConnectionState,
  subscribeWorkspaceProviderSetupUpdates: failUnavailable,
  client: createHostClient(failUnavailable),
  subscribeWorkspaceSessionUpdates: failUnavailable,
  subscribeRunnerChanges: failUnavailable,
  subscribeRuntimeChanges: failUnavailable,
  subscribeTaskMergeStatusUpdates: failUnavailable,
  subscribeBranchAutoUpdates: failUnavailable,
  subscribeUsageProgress: failUnavailable,
  subscribeWorkflowLibraryChanges: failUnavailable,
  subscribeBrowserTabEvents: failUnavailable,
  subscribeRunEvents: failUnavailable,
  subscribeAzureDevOpsConnectionUpdates: failUnavailable,
  observeAgentSessionLive: failUnavailable,
  subscribeNotificationStream: failUnavailable,
  subscribeTaskStream: failUnavailable,
  appUpdates: createDisabledAppUpdateBridge({
    status: "disabled",
    currentVersion: "unknown",
    disabledCode: "updater_unavailable",
    disabledReason: "Updates are available only in the packaged OpenDucktor desktop app.",
  }),
  getArtifactPreviewEnvironment: failUnavailable,
  capabilities: {
    canOpenExternalUrls: false,
    canPreviewLocalAttachments: false,
  },
  notifications: {
    getCapability: async () => ({
      platform: "unavailable",
      supported: false,
      permission: "not_applicable",
      canGuaranteeSilent: false,
      canOpenSystemSettings: false,
    }),
    requestPermission: async () => ({
      platform: "unavailable",
      supported: false,
      permission: "not_applicable",
      canGuaranteeSilent: false,
      canOpenSystemSettings: false,
    }),
    openSystemSettings: failUnavailable,
    isAppFocused: async () => false,
    withExternalDeliveryOwnership: async (_occurrenceId, dispatch) => dispatch(false),
    showOsNotification: async () => ({
      status: "unsupported",
      message: "OS notifications are unavailable because the OpenDucktor shell is not configured.",
    }),
    publishOccurrence: unavailableSync,
    subscribeOccurrences: unavailableSync,
    subscribeClicks: unavailableSync,
    dispose: () => {},
  },
  openExternalUrl: failUnavailable,
  resolveMediaSource: failUnavailable,
  resolveLocalAttachmentPreview: failUnavailable,
  resolveTaskAssetSource: failUnavailable,
  terminals: { connect: failUnavailable },
  browser: { surface: "frame", frames: null },
});

/** The shell parts that are not the host. Code reaches the host only through its client connection. */
export type ShellPlatform = Omit<ShellBridge, keyof HostConnection>;
