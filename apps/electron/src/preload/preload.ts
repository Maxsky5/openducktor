import { z } from "zod";
import { embeddedShortcutEventSchema } from "@openducktor/contracts";
import {
  ELECTRON_SHORTCUT_APPLY_CHANNEL,
  ELECTRON_SHORTCUT_EVENT_CHANNEL,
  ELECTRON_SHORTCUT_RELEASE_CHANNEL,
  ELECTRON_SYSTEM_WAKE_CHANNEL,
} from "../shared/electron-bridge-contract";
import { chromiumArtifactPreviewSupport } from "@openducktor/frontend/lib/artifact-preview-environment";
import {
  remoteAccessStateSchema,
  remoteAccessEnableInputSchema,
  remoteAccessNetworksSchema,
  themePreferenceSchema,
} from "@openducktor/contracts";
import {
  ELECTRON_REMOTE_ACCESS_CHANNEL,
  ELECTRON_ARTIFACT_PREVIEW_URL,
  ELECTRON_HTML_PREVIEW_URL,
  ELECTRON_HOST_CHANNEL_ENDPOINT_CHANNEL,
  ELECTRON_HOST_SELECT_CHANNEL,
  electronHostChannelEndpointSchema,
  ELECTRON_NATIVE_THEME_CHANNEL,
} from "../shared/electron-bridge-contract";
import {
  appPlatformSchema,
  appUpdateCommandResultSchema,
  appUpdateStateSchema,
  type AppUpdateState,
  type NotificationClickEvent,
} from "@openducktor/contracts";
import electron from "electron";
import {
  ELECTRON_APP_UPDATE_CHECK_CHANNEL,
  ELECTRON_APP_UPDATE_DOWNLOAD_CHANNEL,
  ELECTRON_APP_UPDATE_GET_STATE_CHANNEL,
  ELECTRON_APP_UPDATE_INSTALL_CHANNEL,
  ELECTRON_APP_UPDATE_STATE_CHANGED_CHANNEL,
  ELECTRON_BROWSER_CAPTURE_PAGE_CHANNEL,
  ELECTRON_BROWSER_FOCUS_PAGE_CHANNEL,
  ELECTRON_BROWSER_SET_SURFACE_CHANNEL,
  ELECTRON_BROWSER_PAN_CHANNEL,
  ELECTRON_BROWSER_SET_PAN_CHANNEL,
  electronBrowserPanSchema,
  type ElectronBrowserPan,
  electronBrowserCapturePageResultSchema,
  ELECTRON_BROWSER_CONNECT_CHANNEL,
  ELECTRON_BROWSER_DISCONNECT_CHANNEL,
  ELECTRON_BROWSER_EVENT_CHANNEL,
  ELECTRON_BROWSER_PICK_FILES_CHANNEL,
  ELECTRON_BROWSER_SEND_CHANNEL,
  electronBrowserEventEnvelopeSchema,
  electronBrowserPickFilesResultSchema,
  type OpenDucktorElectronBrowserApi,
  ELECTRON_EDITOR_CLIPBOARD_READ_CHANNEL,
  ELECTRON_LOCAL_ATTACHMENT_PREVIEW_CHANNEL,
  electronLocalAttachmentPreviewResultSchema,
  ELECTRON_OPEN_EXTERNAL_URL_CHANNEL,
  ELECTRON_NOTIFICATION_CLICKED_CHANNEL,
  ELECTRON_NOTIFICATION_GET_APP_FOCUS_CHANNEL,
  ELECTRON_NOTIFICATION_GET_CAPABILITY_CHANNEL,
  ELECTRON_NOTIFICATION_OPEN_SETTINGS_CHANNEL,
  ELECTRON_NOTIFICATION_REQUEST_PERMISSION_CHANNEL,
  ELECTRON_NOTIFICATION_SHOW_CHANNEL,
  ELECTRON_TERMINAL_DISCONNECT_CHANNEL,
  ELECTRON_TERMINAL_EVENT_CHANNEL,
  ELECTRON_TERMINAL_SEND_CHANNEL,
  type ElectronAppUpdateCheckInput,
  electronTerminalEventEnvelopeSchema,
  type OpenDucktorElectronApi,
  type OpenDucktorElectronAppUpdateApi,
  type OpenDucktorElectronTerminalApi,
  type OpenDucktorElectronNotificationApi,
  electronNotificationCapabilitySchema,
  electronNotificationClickEventSchema,
  electronNotificationDeliveryRequestSchema,
  electronNotificationDeliveryResultSchema,
} from "../shared/electron-bridge-contract";

const { contextBridge, ipcRenderer } = electron;

const shortcutEventMessageSchema = z.strictObject({
  sourceTabId: z.string().nullable(),
  event: embeddedShortcutEventSchema,
});

const createClientEventDispatcher = <Frame>(
  channel: string,
  schema: z.ZodType<{ clientId: string; frame: Frame }>,
) => {
  const listenersByClientId = new Map<string, Set<(frame: Frame) => void>>();
  let attached = false;
  const handleEvent = (
    _event: Electron.IpcRendererEvent,
    value: { clientId: string; frame: Frame },
  ) => {
    if (!value) return;
    const listeners = listenersByClientId.get(value.clientId);
    if (!listeners || listeners.size === 0) return;
    const parsedEnvelope = schema.safeParse(value);
    if (!parsedEnvelope.success) return;
    if (listeners.size === 1) {
      listeners.values().next().value?.(parsedEnvelope.data.frame);
      return;
    }
    for (const listener of Array.from(listeners)) {
      listener(parsedEnvelope.data.frame);
    }
  };
  return (clientId: string, listener: (frame: Frame) => void): (() => void) => {
    let listeners = listenersByClientId.get(clientId);
    if (!listeners) {
      listeners = new Set();
      listenersByClientId.set(clientId, listeners);
    }
    listeners.add(listener);
    if (!attached) {
      attached = true;
      ipcRenderer.on(channel, handleEvent);
    }
    return () => {
      listeners.delete(listener);
      if (listeners.size === 0) {
        listenersByClientId.delete(clientId);
      }
      if (listenersByClientId.size === 0 && attached) {
        attached = false;
        ipcRenderer.off(channel, handleEvent);
      }
    };
  };
};

const subscribeTerminalEvents = createClientEventDispatcher(
  ELECTRON_TERMINAL_EVENT_CHANNEL,
  electronTerminalEventEnvelopeSchema,
);

const subscribeBrowserEvents = createClientEventDispatcher(
  ELECTRON_BROWSER_EVENT_CHANNEL,
  electronBrowserEventEnvelopeSchema,
);

const appUpdates: OpenDucktorElectronAppUpdateApi = {
  async getState() {
    return appUpdateStateSchema.parse(
      await ipcRenderer.invoke(ELECTRON_APP_UPDATE_GET_STATE_CHANNEL),
    );
  },
  async check(input: ElectronAppUpdateCheckInput) {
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
  subscribe(clientId, listener) {
    return subscribeTerminalEvents(clientId, listener);
  },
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
  subscribe(clientId, listener) {
    return subscribeBrowserEvents(clientId, listener);
  },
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
      await ipcRenderer.invoke(ELECTRON_BROWSER_PICK_FILES_CHANNEL, {
        multiple: input.multiple,
        accept: input.accept,
      }),
    );
  },
};

const notifications: OpenDucktorElectronNotificationApi = {
  async getCapability() {
    return electronNotificationCapabilitySchema.parse(
      await ipcRenderer.invoke(ELECTRON_NOTIFICATION_GET_CAPABILITY_CHANNEL),
    );
  },
  async requestPermission() {
    return electronNotificationCapabilitySchema.parse(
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
    const parsedRequest = electronNotificationDeliveryRequestSchema.parse(request);
    return electronNotificationDeliveryResultSchema.parse(
      await ipcRenderer.invoke(ELECTRON_NOTIFICATION_SHOW_CHANNEL, parsedRequest),
    );
  },
  subscribeClicks(listener) {
    const handleClick = (
      _event: Electron.IpcRendererEvent,
      value: NotificationClickEvent,
    ): void => {
      const parsed = electronNotificationClickEventSchema.safeParse(value);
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
