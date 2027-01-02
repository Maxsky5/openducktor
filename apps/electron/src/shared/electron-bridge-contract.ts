export const ELECTRON_SHORTCUT_APPLY_CHANNEL = "openducktor:shortcuts:apply";
export const ELECTRON_SHORTCUT_EVENT_CHANNEL = "openducktor:shortcuts:event";
export const ELECTRON_SHORTCUT_RELEASE_CHANNEL = "openducktor:shortcuts:release";
import type { SystemWake } from "@openducktor/frontend-core/platform/system-wake";
import type {
  AppPlatform,
  ArtifactPreviewEnvironment,
  AppUpdateCheckInput,
  AppUpdateCommandResult,
  AppUpdateState,
  NotificationClickEvent,
  NotificationDeliveryResult,
  NotificationOsCapability,
  NotificationOsDeliveryRequest,
  ThemePreference,
} from "@openducktor/contracts";
import {
  browserNavigationSchema,
  browserTabIdSchema,
  devicePageSchema,
  portForwardInputSchema,
} from "@openducktor/contracts";
import { z } from "zod";

export const ELECTRON_PORT_FORWARD_CHANNEL = "openducktor:browser:forward";
export const ELECTRON_DEVICE_PREVIEW_CHANNEL = "openducktor:browser:device-preview";
export const ELECTRON_DEVICE_PREVIEW_EVENT_CHANNEL = "openducktor:browser:device-preview-event";
/** A page of another runner that this computer renders in a browser tab. */
export const devicePreviewCommandSchema = z.discriminatedUnion("type", [
  z.strictObject({
    type: z.literal("open"),
    tabId: browserTabIdSchema,
    input: portForwardInputSchema,
  }),
  z.strictObject({
    type: z.literal("navigate"),
    tabId: browserTabIdSchema,
    navigation: browserNavigationSchema,
  }),
  z.strictObject({ type: z.literal("close"), tabId: browserTabIdSchema }),
]);
export type DevicePreviewCommand = z.infer<typeof devicePreviewCommandSchema>;
export const devicePreviewEventSchema = z.strictObject({
  tabId: browserTabIdSchema,
  /** Null when the page ended. */
  page: devicePageSchema.nullable(),
  /** The first event of a page that another page opened. */
  openerTabId: browserTabIdSchema.optional(),
});
export type DevicePreviewEvent = z.infer<typeof devicePreviewEventSchema>;
export const ELECTRON_HOST_CHANNEL_ENDPOINT_CHANNEL = "openducktor:host-channel:endpoint";
export const electronHostChannelEndpointSchema = z.strictObject({
  url: z.string().startsWith("ws://127.0.0.1:"),
  token: z.string().min(1),
});
export type ElectronHostChannelEndpoint = z.output<typeof electronHostChannelEndpointSchema>;
export const ELECTRON_ARTIFACT_PREVIEW_PROTOCOL = "odt-artifact-preview";
export const ELECTRON_ARTIFACT_PREVIEW_URL =
  "odt-artifact-preview://bootstrap/artifact-preview-bootstrap";
export const ELECTRON_HTML_PREVIEW_PROTOCOL = "odt-html-preview";
export const ELECTRON_HTML_PREVIEW_URL = "odt-html-preview://bootstrap/html-preview-bootstrap";
export const ELECTRON_HOST_SELECT_CHANNEL = "openducktor:host-select";
export const ELECTRON_NATIVE_THEME_CHANNEL = "openducktor:native-theme";
export const ELECTRON_OPEN_EXTERNAL_URL_CHANNEL = "openducktor:open-external-url";
export const ELECTRON_LOCAL_ATTACHMENT_PREVIEW_CHANNEL = "openducktor:local-attachment-preview-src";
export const electronLocalAttachmentPreviewResultSchema = z.discriminatedUnion("ok", [
  z.strictObject({ ok: z.literal(true), src: z.string() }),
  z.strictObject({ ok: z.literal(false), message: z.string() }),
]);
export type ElectronLocalAttachmentPreviewResult = z.infer<
  typeof electronLocalAttachmentPreviewResultSchema
>;
export const ELECTRON_EDITOR_CLIPBOARD_READ_CHANNEL = "openducktor:editor-clipboard:read";
export const ELECTRON_APP_UPDATE_GET_STATE_CHANNEL = "openducktor:app-update:get-state";
export const ELECTRON_APP_UPDATE_CHECK_CHANNEL = "openducktor:app-update:check";
export const ELECTRON_APP_UPDATE_DOWNLOAD_CHANNEL = "openducktor:app-update:download";
export const ELECTRON_APP_UPDATE_INSTALL_CHANNEL = "openducktor:app-update:install";
export const ELECTRON_APP_UPDATE_STATE_CHANGED_CHANNEL = "openducktor:app-update:state-changed";
export const ELECTRON_TERMINAL_SEND_CHANNEL = "openducktor:terminal:send";
export const ELECTRON_SYSTEM_WAKE_CHANNEL = "openducktor:system-wake";
export const PIERRE_MULTI_SELECTION_CLIPBOARD_TYPE =
  "application/vnd.pierre.diffs-selections+json" as const;
type EditorClipboardReadType = typeof PIERRE_MULTI_SELECTION_CLIPBOARD_TYPE;
export const ELECTRON_TERMINAL_DISCONNECT_CHANNEL = "openducktor:terminal:disconnect";
export const ELECTRON_TERMINAL_EVENT_CHANNEL = "openducktor:terminal:event";
export const ELECTRON_BROWSER_CONNECT_CHANNEL = "openducktor:browser:connect";
export const ELECTRON_BROWSER_SEND_CHANNEL = "openducktor:browser:send";
export const ELECTRON_BROWSER_DISCONNECT_CHANNEL = "openducktor:browser:disconnect";
export const ELECTRON_BROWSER_EVENT_CHANNEL = "openducktor:browser:event";
export const ELECTRON_BROWSER_SET_SURFACE_CHANNEL = "openducktor:browser:set-surface";
/** From the main process: the pan of a page that the window shows, in DIP of the window. */
export const ELECTRON_BROWSER_PAN_CHANNEL = "openducktor:browser:pan";
export const ELECTRON_BROWSER_SET_PAN_CHANNEL = "openducktor:browser:set-pan";
export const ELECTRON_BROWSER_FOCUS_PAGE_CHANNEL = "openducktor:browser:focus-page";
export const ELECTRON_BROWSER_CAPTURE_PAGE_CHANNEL = "openducktor:browser:capture-page";
export const ELECTRON_BROWSER_PICK_FILES_CHANNEL = "openducktor:browser:pick-files";
export const ELECTRON_NOTIFICATION_CLICKED_CHANNEL = "openducktor:notification:clicked";
export const ELECTRON_NOTIFICATION_GET_CAPABILITY_CHANNEL =
  "openducktor:notification:get-capability";
export const ELECTRON_NOTIFICATION_REQUEST_PERMISSION_CHANNEL =
  "openducktor:notification:request-permission";
export const ELECTRON_NOTIFICATION_OPEN_SETTINGS_CHANNEL = "openducktor:notification:open-settings";
export const ELECTRON_NOTIFICATION_GET_APP_FOCUS_CHANNEL = "openducktor:notification:get-app-focus";
export const ELECTRON_NOTIFICATION_SHOW_CHANNEL = "openducktor:notification:show";
export const ELECTRON_WINDOW_TITLE_BAR_HEIGHT = 40;

/** One frame of the terminal or browser channel, for one renderer client. */
export type ElectronFrameEventEnvelope = {
  clientId: string;
  frame: Uint8Array;
};
export const electronFrameEventEnvelopeSchema: z.ZodType<ElectronFrameEventEnvelope> =
  z.strictObject({
    clientId: z.string(),
    frame: z.instanceof(Uint8Array),
  });

export const electronBrowserClientIdSchema = z.string().min(1).max(128);

export const electronBrowserSendRequestSchema = z.strictObject({
  clientId: electronBrowserClientIdSchema,
  frame: z.instanceof(Uint8Array),
});
export const electronBrowserSetSurfaceRequestSchema = z.strictObject({
  tabId: browserTabIdSchema,
  visible: z.boolean(),
  /** A host overlay covers the shown page, so the page keeps drawing but shows no pixel. */
  covered: z.boolean().optional(),
  bounds: z
    .strictObject({
      x: z.number(),
      y: z.number(),
      width: z.number().positive(),
      height: z.number().positive(),
    })
    .optional(),
});
export type ElectronBrowserSetSurfaceRequest = z.infer<
  typeof electronBrowserSetSurfaceRequestSchema
>;
/**
 * The page point at the top-left corner of the page area. The renderer sends CSS px of its window,
 * and the main process sends DIP of the window.
 */
export const electronBrowserPanSchema = z.strictObject({
  tabId: browserTabIdSchema,
  x: z.number().finite(),
  y: z.number().finite(),
});
export type ElectronBrowserPan = z.infer<typeof electronBrowserPanSchema>;
export const electronBrowserTabRequestSchema = z.strictObject({
  tabId: browserTabIdSchema,
});
export const electronBrowserCapturePageResultSchema = z.string().startsWith("data:image/");

export const electronBrowserPickFilesRequestSchema = z.strictObject({
  multiple: z.boolean(),
  accept: z.array(z.string().max(256)).max(200),
});
export type ElectronBrowserPickFilesRequest = z.infer<typeof electronBrowserPickFilesRequestSchema>;
export const electronBrowserPickFilesResultSchema = z.array(z.string().min(1));

export type OpenDucktorElectronAppUpdateApi = {
  getState(): Promise<AppUpdateState>;
  check(input: AppUpdateCheckInput): Promise<AppUpdateCommandResult>;
  download(): Promise<AppUpdateCommandResult>;
  install(): Promise<AppUpdateCommandResult>;
  subscribe(listener: (state: AppUpdateState) => void): () => void;
};

export type OpenDucktorElectronTerminalApi = {
  send(clientId: string, frame: Uint8Array): Promise<void>;
  disconnect(clientId: string): Promise<void>;
  subscribe(clientId: string, listener: (frame: Uint8Array) => void): () => void;
};

/** The browser channel of each renderer client, and the Electron page view of each tab. */
export type OpenDucktorElectronBrowserApi = {
  connect(clientId: string): Promise<void>;
  send(clientId: string, frame: Uint8Array): Promise<void>;
  disconnect(clientId: string): Promise<void>;
  subscribe(clientId: string, listener: (frame: Uint8Array) => void): () => void;
  setSurface(input: ElectronBrowserSetSurfaceRequest): Promise<void>;
  /** Pans a page. The engine keeps the pan inside the page. */
  setPan(input: ElectronBrowserPan): Promise<void>;
  /** The pan of each page that this window shows, in DIP, when it shows and after each change. */
  subscribePan(listener: (pan: ElectronBrowserPan) => void): () => void;
  /** The zoom factor of this window: DIP for each CSS px. */
  zoomFactor(): number;
  focusPage(tabId: string): Promise<void>;
  capturePage(tabId: string): Promise<string>;
  pickFiles(input: { multiple: boolean; accept: readonly string[] }): Promise<string[]>;
};

export type OpenDucktorElectronNotificationApi = {
  getCapability(): Promise<NotificationOsCapability>;
  requestPermission(): Promise<NotificationOsCapability>;
  openSystemSettings(): Promise<void>;
  isAppFocused(): Promise<boolean>;
  show(request: NotificationOsDeliveryRequest): Promise<NotificationDeliveryResult>;
  subscribeClicks(listener: (event: NotificationClickEvent) => void): () => void;
};

export type OpenDucktorElectronApi = {
  shortcuts: import("@openducktor/contracts").ElectronShortcutBridge;
  getArtifactPreviewEnvironment(): Promise<ArtifactPreviewEnvironment>;
  platform: AppPlatform;
  selectHost(): Promise<void>;
  setNativeTheme(theme: ThemePreference): Promise<void>;
  /** Opens, navigates, or closes a page of another runner that this computer renders. */
  devicePreview(command: DevicePreviewCommand): Promise<void>;
  subscribeDevicePreviews(listener: (event: DevicePreviewEvent) => void): () => void;
  forwardPort(
    command: import("@openducktor/contracts").ForwardCommand,
  ): Promise<{ url: string; nameResolves: boolean } | null>;
  /** The address and per-launch token of the desktop host channel. */
  hostChannelEndpoint(): Promise<ElectronHostChannelEndpoint>;
  /** Remote control operations. The host channel carries its live state. */
  remoteAccess: Omit<import("@openducktor/contracts").RemoteAccessBridge, "subscribeState">;
  appUpdates: OpenDucktorElectronAppUpdateApi;
  notifications: OpenDucktorElectronNotificationApi;
  openExternalUrl(url: string): Promise<void>;
  resolveLocalAttachmentPreviewSrc(input: { runnerId: string; path: string }): Promise<string>;
  terminals: OpenDucktorElectronTerminalApi;
  browser: OpenDucktorElectronBrowserApi;
  editorClipboard: {
    readText(type?: EditorClipboardReadType): Promise<string>;
  };
  systemWake: SystemWake;
};

export const ELECTRON_REMOTE_ACCESS_CHANNEL = "openducktor:remote-access";
