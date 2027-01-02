import { chromiumArtifactPreviewSupport } from "@openducktor/frontend/lib/artifact-preview-environment";
import {
  appPlatformSchema,
  type AppUpdateCheckInput,
  appUpdateCommandResultSchema,
  type AppUpdateState,
  appUpdateStateSchema,
  type DevicePageEvent,
  devicePageEventSchema,
  type DevicePagesBridge,
  embeddedShortcutEventSchema,
  type NotificationClickEvent,
  notificationClickEventSchema,
  notificationDeliveryResultSchema,
  notificationOsCapabilitySchema,
  notificationOsDeliveryRequestSchema,
  remoteAccessEnableInputSchema,
  remoteAccessNetworksSchema,
  remoteAccessStateSchema,
  themePreferenceSchema,
} from "@openducktor/contracts";
import electron from "electron";
import { z } from "zod";
import {
  ELECTRON_APP_UPDATE_CHECK_CHANNEL,
  ELECTRON_APP_UPDATE_DOWNLOAD_CHANNEL,
  ELECTRON_APP_UPDATE_GET_STATE_CHANNEL,
  ELECTRON_APP_UPDATE_INSTALL_CHANNEL,
  ELECTRON_APP_UPDATE_STATE_CHANGED_CHANNEL,
  ELECTRON_ARTIFACT_PREVIEW_URL,
  ELECTRON_BROWSER_CAPTURE_PAGE_CHANNEL,
  ELECTRON_BROWSER_CONNECT_CHANNEL,
  ELECTRON_BROWSER_DISCONNECT_CHANNEL,
  ELECTRON_BROWSER_EVENT_CHANNEL,
  ELECTRON_BROWSER_FOCUS_PAGE_CHANNEL,
  ELECTRON_BROWSER_PAN_CHANNEL,
  ELECTRON_BROWSER_PICK_FILES_CHANNEL,
  ELECTRON_BROWSER_SEND_CHANNEL,
  ELECTRON_BROWSER_SET_PAN_CHANNEL,
  ELECTRON_BROWSER_SET_SURFACE_CHANNEL,
  ELECTRON_EDITOR_CLIPBOARD_READ_CHANNEL,
  ELECTRON_HOST_CHANNEL_ENDPOINT_CHANNEL,
  ELECTRON_HOST_SELECT_CHANNEL,
  ELECTRON_HTML_PREVIEW_URL,
  ELECTRON_LOCAL_ATTACHMENT_PREVIEW_CHANNEL,
  ELECTRON_NATIVE_THEME_CHANNEL,
  ELECTRON_NOTIFICATION_CLICKED_CHANNEL,
  ELECTRON_NOTIFICATION_GET_APP_FOCUS_CHANNEL,
  ELECTRON_NOTIFICATION_GET_CAPABILITY_CHANNEL,
  ELECTRON_NOTIFICATION_OPEN_SETTINGS_CHANNEL,
  ELECTRON_NOTIFICATION_REQUEST_PERMISSION_CHANNEL,
  ELECTRON_NOTIFICATION_SHOW_CHANNEL,
  ELECTRON_OPEN_EXTERNAL_URL_CHANNEL,
  type DevicePreviewCommand,
  ELECTRON_DEVICE_PREVIEW_CHANNEL,
  ELECTRON_DEVICE_PREVIEW_EVENT_CHANNEL,
  ELECTRON_PORT_FORWARD_CHANNEL,
  ELECTRON_REMOTE_ACCESS_CHANNEL,
  ELECTRON_SHORTCUT_APPLY_CHANNEL,
  ELECTRON_SHORTCUT_EVENT_CHANNEL,
  ELECTRON_SHORTCUT_RELEASE_CHANNEL,
  ELECTRON_SYSTEM_WAKE_CHANNEL,
  ELECTRON_TERMINAL_DISCONNECT_CHANNEL,
  ELECTRON_TERMINAL_EVENT_CHANNEL,
  ELECTRON_TERMINAL_SEND_CHANNEL,
  electronBrowserCapturePageResultSchema,
  type ElectronBrowserPan,
  electronBrowserPanSchema,
  electronBrowserPickFilesResultSchema,
  electronFrameEventEnvelopeSchema,
  electronHostChannelEndpointSchema,
  electronLocalAttachmentPreviewResultSchema,
  type OpenDucktorElectronApi,
  type OpenDucktorElectronAppUpdateApi,
  type OpenDucktorElectronBrowserApi,
  type OpenDucktorElectronNotificationApi,
  type OpenDucktorElectronTerminalApi,
} from "../shared/electron-bridge-contract";

const { contextBridge, ipcRenderer } = electron;

const shortcutEventMessageSchema = z.strictObject({
  sourceTabId: z.string().nullable(),
  event: embeddedShortcutEventSchema,
});

/** Gives each frame of a channel to its renderer client. Each client ID has one listener. */
const createClientEventDispatcher = <Frame>(
  channel: string,
  schema: z.ZodType<{ clientId: string; frame: Frame }>,
) => {
  const listeners = new Map<string, (frame: Frame) => void>();
  const handleEvent = (
    _event: Electron.IpcRendererEvent,
    value: { clientId: string; frame: Frame },
  ) => {
    const listener = listeners.get(value.clientId);
    if (!listener) return;
    const parsedEnvelope = schema.safeParse(value);
    if (parsedEnvelope.success) listener(parsedEnvelope.data.frame);
  };
  return (clientId: string, listener: (frame: Frame) => void): (() => void) => {
    if (listeners.size === 0) ipcRenderer.on(channel, handleEvent);
    listeners.set(clientId, listener);
    return () => {
      if (listeners.delete(clientId) && listeners.size === 0) ipcRenderer.off(channel, handleEvent);
    };
  };
};

const subscribeTerminalEvents = createClientEventDispatcher(
  ELECTRON_TERMINAL_EVENT_CHANNEL,
  electronFrameEventEnvelopeSchema,
);

const subscribeBrowserEvents = createClientEventDispatcher(
  ELECTRON_BROWSER_EVENT_CHANNEL,
  electronFrameEventEnvelopeSchema,
);

const appUpdates: OpenDucktorElectronAppUpdateApi = {
  async getState() {
    return appUpdateStateSchema.parse(
      await ipcRenderer.invoke(ELECTRON_APP_UPDATE_GET_STATE_CHANNEL),
    );
  },
  async check(input: AppUpdateCheckInput) {
    return appUpdateCommandResultSchema.parse(
      await ipcRenderer.invoke(ELECTRON_APP_UPDATE_CHECK_CHANNEL, input),
    );
  },
  async download() {
    return appUpdateCommandResultSchema.parse(
      await ipcRenderer.invoke(ELECTRON_APP_UPDATE_DOWNLOAD_CHANNEL),
    );
  },
  async install() {
    return appUpdateCommandResultSchema.parse(
      await ipcRenderer.invoke(ELECTRON_APP_UPDATE_INSTALL_CHANNEL),
    );
  },
  subscribe(listener) {
    const handleEvent = (_event: Electron.IpcRendererEvent, state: AppUpdateState) => {
      const parsedState = appUpdateStateSchema.safeParse(state);
      if (!parsedState.success) {
        console.error("Received invalid app update state from Electron main process.", {
          issues: parsedState.error.issues,
        });
        return;
      }
      listener(parsedState.data);
    };

    ipcRenderer.on(ELECTRON_APP_UPDATE_STATE_CHANGED_CHANNEL, handleEvent);

    return () => {
      ipcRenderer.off(ELECTRON_APP_UPDATE_STATE_CHANGED_CHANNEL, handleEvent);
    };
  },
};

const terminals: OpenDucktorElectronTerminalApi = {
  async send(clientId, frame) {
    await ipcRenderer.invoke(ELECTRON_TERMINAL_SEND_CHANNEL, { clientId, frame });
  },
  async disconnect(clientId) {
    await ipcRenderer.invoke(ELECTRON_TERMINAL_DISCONNECT_CHANNEL, clientId);
  },
  subscribe: subscribeTerminalEvents,
};

const browser: OpenDucktorElectronBrowserApi = {
  async connect(clientId) {
    await ipcRenderer.invoke(ELECTRON_BROWSER_CONNECT_CHANNEL, clientId);
  },
  async send(clientId, frame) {
    await ipcRenderer.invoke(ELECTRON_BROWSER_SEND_CHANNEL, { clientId, frame });
  },
  async disconnect(clientId) {
    await ipcRenderer.invoke(ELECTRON_BROWSER_DISCONNECT_CHANNEL, clientId);
  },
  subscribe: subscribeBrowserEvents,
  async setSurface(input) {
    await ipcRenderer.invoke(ELECTRON_BROWSER_SET_SURFACE_CHANNEL, input);
  },
  async setPan(input) {
    await ipcRenderer.invoke(ELECTRON_BROWSER_SET_PAN_CHANNEL, input);
  },
  subscribePan(listener) {
    const handlePan = (_event: Electron.IpcRendererEvent, value: ElectronBrowserPan) => {
      const parsed = electronBrowserPanSchema.safeParse(value);
      if (parsed.success) listener(parsed.data);
    };
    ipcRenderer.on(ELECTRON_BROWSER_PAN_CHANNEL, handlePan);
    return () => ipcRenderer.off(ELECTRON_BROWSER_PAN_CHANNEL, handlePan);
  },
  zoomFactor: () => electron.webFrame.getZoomFactor(),
  async focusPage(tabId) {
    await ipcRenderer.invoke(ELECTRON_BROWSER_FOCUS_PAGE_CHANNEL, { tabId });
  },
  async capturePage(tabId) {
    return electronBrowserCapturePageResultSchema.parse(
      await ipcRenderer.invoke(ELECTRON_BROWSER_CAPTURE_PAGE_CHANNEL, { tabId }),
    );
  },
  async pickFiles(input) {
    return electronBrowserPickFilesResultSchema.parse(
      await ipcRenderer.invoke(ELECTRON_BROWSER_PICK_FILES_CHANNEL, input),
    );
  },
};

const notifications: OpenDucktorElectronNotificationApi = {
  async getCapability() {
    return notificationOsCapabilitySchema.parse(
      await ipcRenderer.invoke(ELECTRON_NOTIFICATION_GET_CAPABILITY_CHANNEL),
    );
  },
  async requestPermission() {
    return notificationOsCapabilitySchema.parse(
      await ipcRenderer.invoke(ELECTRON_NOTIFICATION_REQUEST_PERMISSION_CHANNEL),
    );
  },
  async openSystemSettings() {
    await ipcRenderer.invoke(ELECTRON_NOTIFICATION_OPEN_SETTINGS_CHANNEL);
  },
  async isAppFocused() {
    return Boolean(await ipcRenderer.invoke(ELECTRON_NOTIFICATION_GET_APP_FOCUS_CHANNEL));
  },
  async show(request) {
    const parsedRequest = notificationOsDeliveryRequestSchema.parse(request);
    return notificationDeliveryResultSchema.parse(
      await ipcRenderer.invoke(ELECTRON_NOTIFICATION_SHOW_CHANNEL, parsedRequest),
    );
  },
  subscribeClicks(listener) {
    const handleClick = (
      _event: Electron.IpcRendererEvent,
      value: NotificationClickEvent,
    ): void => {
      const parsed = notificationClickEventSchema.safeParse(value);
      if (!parsed.success) {
        console.error("Received invalid notification click target from Electron main process.", {
          issues: parsed.error.issues,
        });
        return;
      }
      listener(parsed.data);
    };
    ipcRenderer.on(ELECTRON_NOTIFICATION_CLICKED_CHANNEL, handleClick);
    return () => ipcRenderer.off(ELECTRON_NOTIFICATION_CLICKED_CHANNEL, handleClick);
  },
};

const runDevicePreview = async (command: DevicePreviewCommand): Promise<void> => {
  const failure = z
    .string()
    .nullable()
    .parse(await ipcRenderer.invoke(ELECTRON_DEVICE_PREVIEW_CHANNEL, command));
  if (failure !== null) throw new Error(failure);
};

const devicePages: DevicePagesBridge = {
  subscribe(listener) {
    const handleEvent = (_event: Electron.IpcRendererEvent, value: DevicePageEvent) =>
      listener(devicePageEventSchema.parse(value));
    ipcRenderer.on(ELECTRON_DEVICE_PREVIEW_EVENT_CHANNEL, handleEvent);
    return () => ipcRenderer.off(ELECTRON_DEVICE_PREVIEW_EVENT_CHANNEL, handleEvent);
  },
  open: (tabId, input) => runDevicePreview({ type: "open", tabId, input }),
  navigate: (tabId, navigation) => runDevicePreview({ type: "navigate", tabId, navigation }),
  close: (tabId) => runDevicePreview({ type: "close", tabId }),
};

const electronApi: OpenDucktorElectronApi = {
  getArtifactPreviewEnvironment: async () => ({
    bootstrapUrl: ELECTRON_ARTIFACT_PREVIEW_URL,
    htmlPreviewBootstrapUrl: ELECTRON_HTML_PREVIEW_URL,
    scriptedHtml: chromiumArtifactPreviewSupport(process.versions.chrome),
  }),
  platform: appPlatformSchema.parse(process.platform),
  selectHost: () => ipcRenderer.invoke(ELECTRON_HOST_SELECT_CHANNEL),
  setNativeTheme: (theme) =>
    ipcRenderer.invoke(ELECTRON_NATIVE_THEME_CHANNEL, themePreferenceSchema.unwrap().parse(theme)),
  devicePages,
  forwardPort: async (command) => ipcRenderer.invoke(ELECTRON_PORT_FORWARD_CHANNEL, command),
  hostChannelEndpoint: async () =>
    electronHostChannelEndpointSchema.parse(
      await ipcRenderer.invoke(ELECTRON_HOST_CHANNEL_ENDPOINT_CHANNEL),
    ),
  remoteAccess: {
    readNetworks: async () =>
      remoteAccessNetworksSchema.parse(
        await ipcRenderer.invoke(ELECTRON_REMOTE_ACCESS_CHANNEL, { action: "networks" }),
      ),
    readState: async () =>
      remoteAccessStateSchema.parse(
        await ipcRenderer.invoke(ELECTRON_REMOTE_ACCESS_CHANNEL, { action: "read" }),
      ),
    enable: async (input) =>
      remoteAccessStateSchema.parse(
        await ipcRenderer.invoke(ELECTRON_REMOTE_ACCESS_CHANNEL, {
          action: "enable",
          input: remoteAccessEnableInputSchema.parse(input),
        }),
      ),
    revokeClient: async (clientId) =>
      remoteAccessStateSchema.parse(
        await ipcRenderer.invoke(ELECTRON_REMOTE_ACCESS_CHANNEL, { action: "revoke", clientId }),
      ),
    disable: async () =>
      remoteAccessStateSchema.parse(
        await ipcRenderer.invoke(ELECTRON_REMOTE_ACCESS_CHANNEL, { action: "disable" }),
      ),
    startPairing: async (options) =>
      remoteAccessStateSchema.parse(
        await ipcRenderer.invoke(ELECTRON_REMOTE_ACCESS_CHANNEL, {
          action: "start-pairing",
          input: { renew: options?.renew === true },
        }),
      ),
    stopPairing: async () =>
      remoteAccessStateSchema.parse(
        await ipcRenderer.invoke(ELECTRON_REMOTE_ACCESS_CHANNEL, { action: "stop-pairing" }),
      ),
  },
  appUpdates,
  notifications,
  openExternalUrl(url) {
    return ipcRenderer.invoke(ELECTRON_OPEN_EXTERNAL_URL_CHANNEL, url);
  },
  async resolveLocalAttachmentPreviewSrc(path) {
    const result = electronLocalAttachmentPreviewResultSchema.parse(
      await ipcRenderer.invoke(ELECTRON_LOCAL_ATTACHMENT_PREVIEW_CHANNEL, path),
    );
    if (!result.ok) {
      throw new Error(result.message);
    }
    return result.src;
  },
  terminals,
  shortcuts: {
    apply: (rules) => ipcRenderer.invoke(ELECTRON_SHORTCUT_APPLY_CHANNEL, rules),
    subscribe: (listener) => {
      const handler = (
        _event: Electron.IpcRendererEvent,
        message: { sourceTabId: unknown; event: unknown },
      ) => {
        listener(shortcutEventMessageSchema.parse(message));
      };
      ipcRenderer.on(ELECTRON_SHORTCUT_EVENT_CHANNEL, handler);
      return () => ipcRenderer.removeListener(ELECTRON_SHORTCUT_EVENT_CHANNEL, handler);
    },
    release: () => {
      void ipcRenderer
        .invoke(ELECTRON_SHORTCUT_RELEASE_CHANNEL)
        .catch((cause) => console.error("Could not release native shortcuts.", cause));
    },
  },
  browser,
  editorClipboard: {
    readText(type) {
      return ipcRenderer.invoke(ELECTRON_EDITOR_CLIPBOARD_READ_CHANNEL, type);
    },
  },
  systemWake: {
    subscribe(onWake) {
      const handleWake = () => onWake();
      ipcRenderer.on(ELECTRON_SYSTEM_WAKE_CHANNEL, handleWake);
      return () => ipcRenderer.off(ELECTRON_SYSTEM_WAKE_CHANNEL, handleWake);
    },
  },
};

if (process.isMainFrame) {
  contextBridge.exposeInMainWorld("openducktorElectron", electronApi);
}
