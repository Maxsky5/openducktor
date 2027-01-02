import { routeGuestShortcut, focusShortcutGuest } from "../electron-shortcut-ipc";
import {
  BROWSER_WHEEL_PAN_BINDING,
  BROWSER_WHEEL_PAN_SCRIPT,
  BROWSER_WHEEL_PAN_WORLD,
  type CdpConnection,
  type CdpEvent,
  attachCdpTargetSession,
} from "@openducktor/host";
import { z } from "zod";
import { refusedBrowserPageScheme } from "./electron-browser-policy";
import type { ElectronBrowserPartitionSession } from "./electron-browser-session";
import {
  type ElectronCancelableEvent,
  type ElectronCdpDebugger,
  type ElectronDebuggerCdpConnection,
  createElectronDebuggerCdpConnection,
} from "./electron-debugger-cdp-connection";
import {
  installPageNotifications,
  type PageNotification,
  readPageNotification,
} from "./electron-browser-page-notifications";

/** The internal Electron event that shows JS dialogs of a page. CDP answers dialogs instead. */
const RUN_DIALOG_EVENT = "-run-dialog";
const CDP_PROTOCOL_VERSION = "1.3";

type NavigationDetails = ElectronCancelableEvent & {
  readonly url: string;
  readonly isMainFrame: boolean;
};

type GuestInput = {
  readonly type: string;
  readonly key: string;
  readonly control: boolean;
  readonly meta: boolean;
  readonly shift: boolean;
  readonly alt: boolean;
};

export type GuestWindowOpenDetails = { readonly url: string; readonly disposition: string };
export type GuestWindowOpenResponse =
  | { action: "deny" }
  | {
      action: "allow";
      outlivesOpener: false;
      overrideBrowserWindowOptions: {
        show: false;
        webPreferences: { focusOnNavigation: false };
      };
    };

/** An OpenDucktor popup window that Electron created for a `new-window` popup. */
export type ElectronPopupWindow = {
  readonly webContents: ElectronBrowserGuest;
  show(): void;
  showInactive(): void;
  focus(): void;
  destroy(): void;
  isDestroyed(): boolean;
};

type Listener<Args extends unknown[]> = (...args: Args) => void;

/** The Electron `WebContents` API of a guest page that the browser engine uses. */
export type ElectronBrowserGuest = {
  readonly id: number;
  readonly debugger: ElectronCdpDebugger;
  readonly session: ElectronBrowserPartitionSession;
  readonly navigationHistory: {
    canGoBack(): boolean;
    canGoForward(): boolean;
    goBack(): void;
    goForward(): void;
  };
  getURL(): string;
  getTitle(): string;
  isDestroyed(): boolean;
  isLoading(): boolean;
  loadURL(url: string): Promise<void>;
  reload(): void;
  reloadIgnoringCache(): void;
  stop(): void;
  close(): void;
  focus(): void;
  /** The page zoom: DIP for each CSS px of the page. */
  getZoomFactor(): number;
  setBackgroundThrottling(allowed: boolean): void;
  setIgnoreMenuShortcuts(ignore: boolean): void;
  setWindowOpenHandler(handler: (details: GuestWindowOpenDetails) => GuestWindowOpenResponse): void;
  listenerCount(eventName: typeof RUN_DIALOG_EVENT): number;
  removeAllListeners(eventName: typeof RUN_DIALOG_EVENT): void;
  on(event: "will-frame-navigate", listener: Listener<[NavigationDetails]>): void;
  on(event: "will-redirect", listener: Listener<[NavigationDetails]>): void;
  on(event: "focus", listener: Listener<[]>): void;
  on(event: "before-input-event", listener: Listener<[ElectronCancelableEvent, GuestInput]>): void;
  on(event: "will-prevent-unload", listener: Listener<[ElectronCancelableEvent]>): void;
  on(event: "will-attach-webview", listener: Listener<[ElectronCancelableEvent]>): void;
  on(
    event: "did-frame-navigate",
    listener: Listener<[ElectronCancelableEvent, string, number, string, boolean, number, number]>,
  ): void;
  on(
    event: "did-create-window",
    listener: Listener<[ElectronPopupWindow, { readonly url: string }]>,
  ): void;
  on(event: "will-navigate", listener: Listener<[ElectronCancelableEvent, string]>): void;
  on(
    event: "did-start-navigation",
    listener: Listener<[{ readonly isMainFrame: boolean; readonly isSameDocument: boolean }]>,
  ): void;
  on(event: "did-start-loading", listener: Listener<[]>): void;
  on(event: "did-stop-loading", listener: Listener<[]>): void;
  on(event: "did-navigate", listener: Listener<[]>): void;
  on(event: "did-navigate-in-page", listener: Listener<[]>): void;
  on(event: "page-title-updated", listener: Listener<[]>): void;
  on(event: "render-process-gone", listener: Listener<[]>): void;
  /** The error code, its name, the URL that failed, and whether the main frame failed. */
  on(
    event: "did-fail-load",
    listener: Listener<[ElectronCancelableEvent, number, string, string, boolean]>,
  ): void;
  once(event: "destroyed", listener: Listener<[]>): void;
};

export type BrowserGuestEvents = {
  /** True for panel guests. Popup windows keep their keys. */
  readonly forwardShortcuts: boolean;
  onSchemeRefused(scheme: string): void;
  /** Returns true when the page may unload once, after a Leave answer. */
  consumeUnloadAllowance(): boolean;
  onUnloadHeld(): void;
  onPanelPopup(url: string): void;
  onPopupWindow(window: ElectronPopupWindow, url: string): void;
  /** A document of a frame ended: the frame committed a new document, or it went away. */
  onFrameDocumentEnded(isMainFrame: boolean): void;
  onNotification(notification: PageNotification): void;
  /**
   * A horizontal wheel delta in page CSS px that the page did not use, or null for a guest that
   * the engine does not pan, such as a popup window.
   */
  onWheelPan: ((deltaX: number) => void) | null;
  onDestroyed(): void;
};

export type BrowserGuestBinding = {
  readonly guest: ElectronBrowserGuest;
  readonly connection: ElectronDebuggerCdpConnection;
  /** Null for a local preview, which takes no CDP session of the host. */
  readonly targetId: string | null;
  /** Stops the handlers. The guest page keeps running. */
  release(): void;
};

/**
 * Removes the internal dialog listener, so JS dialogs reach CDP. Electron registers exactly one
 * such listener on each page. Another count means that Electron changed this internal API.
 */
const removeRunDialogListener = (guest: ElectronBrowserGuest): void => {
  const count = guest.listenerCount(RUN_DIALOG_EVENT);
  if (count !== 1) {
    throw new Error(
      `Electron changed its internal "${RUN_DIALOG_EVENT}" dialog listener: the page has ${count} listeners, and OpenDucktor expects exactly 1. Update the Electron browser engine for this Electron version.`,
    );
  }
  guest.removeAllListeners(RUN_DIALOG_EVENT);
};

/** Cmd+R on macOS or Ctrl+R elsewhere. Shift reloads without the cache. */
const isReloadKey = (input: GuestInput, platform: string): boolean => {
  const modifier =
    platform === "darwin" ? input.meta && !input.control : input.control && !input.meta;
  return modifier && !input.alt && input.key.toLowerCase() === "r";
};

const targetInfoSchema = z.object({ targetInfo: z.object({ targetId: z.string().min(1) }) });

/** Installs the wheel pan script in its isolated world, so page code cannot call its binding. */
const installWheelPan = async (connection: CdpConnection): Promise<void> => {
  await connection.request(
    "Runtime.addBinding",
    { name: BROWSER_WHEEL_PAN_BINDING, executionContextName: BROWSER_WHEEL_PAN_WORLD },
    "",
  );
  await connection.request(
    "Page.addScriptToEvaluateOnNewDocument",
    { source: BROWSER_WHEEL_PAN_SCRIPT, worldName: BROWSER_WHEEL_PAN_WORLD, runImmediately: true },
    "",
  );
};

const wheelPanCallSchema = z.object({
  name: z.literal(BROWSER_WHEEL_PAN_BINDING),
  payload: z.string(),
});

/** Reads a wheel pan delta from a root session event, or null for another event. */
const readWheelPan = (event: CdpEvent): number | null => {
  if (event.sessionId !== "" || event.method !== "Runtime.bindingCalled") return null;
  const call = wheelPanCallSchema.safeParse(event.params);
  if (!call.success) return null;
  const deltaX = Number(call.data.payload);
  return Number.isFinite(deltaX) ? deltaX : null;
};

/** Sends the shortcuts of a focused panel page to its window, and reloads the page on its keys. */
export const forwardGuestShortcuts = (
  guest: ElectronBrowserGuest,
  platform: string,
  isActive: () => boolean,
): void => {
  guest.on("focus", () => {
    if (isActive()) focusShortcutGuest(guest.id);
  });
  guest.on("before-input-event", (event, input) => {
    if (!isActive()) return;
    if (routeGuestShortcut(guest.id, guest, event, input)) return;
    if (input.type !== "keyDown" || !isReloadKey(input, platform)) return;
    // The Reload menu items reload the OpenDucktor window, so a page with the keyboard focus
    // takes its reload keys itself, as in a browser.
    event.preventDefault();
    if (input.shift) guest.reloadIgnoringCache();
    else guest.reload();
  });
};

/** Attaches the debugger of a guest page as one flat CDP connection. */
export const attachGuestDebugger = (guest: ElectronBrowserGuest): ElectronDebuggerCdpConnection => {
  guest.debugger.attach(CDP_PROTOCOL_VERSION);
  return createElectronDebuggerCdpConnection(guest.debugger);
};

/**
 * Takes control of a guest page: JS dialogs go to CDP, the debugger attaches, page notifications
 * go to the engine, and the guest handlers start. The caller loads the page after this.
 */
export const prepareBrowserGuest = async (
  guest: ElectronBrowserGuest,
  events: BrowserGuestEvents,
  platform: string,
): Promise<BrowserGuestBinding> => {
  removeRunDialogListener(guest);
  const connection = attachGuestDebugger(guest);
  let active = true;
  const release = (): void => {
    active = false;
    connection.close("released");
  };

  try {
    const { targetInfo } = targetInfoSchema.parse(
      await connection.request("Target.getTargetInfo", undefined, ""),
    );
    connection.subscribe((event: CdpEvent) => {
      if (!active) return;
      // A removed frame ends its document without a navigation event.
      if (event.sessionId === "" && event.method === "Page.frameDetached") {
        events.onFrameDocumentEnded(false);
        return;
      }
      const notification = readPageNotification(event);
      if (notification !== null) {
        events.onNotification(notification);
        return;
      }
      const deltaX = readWheelPan(event);
      if (deltaX !== null) events.onWheelPan?.(deltaX);
    });
    await installPageNotifications(connection);
    if (events.onWheelPan !== null) await installWheelPan(connection);
    // A `<webview>` page without a background is transparent, so it would show the window behind
    // it and give screenshots without a background. A browser draws such a page on white.
    await connection.request(
      "Emulation.setDefaultBackgroundColorOverride",
      { color: { r: 255, g: 255, b: 255, a: 1 } },
      "",
    );
    if (guest.isDestroyed()) {
      throw new Error("The page closed before OpenDucktor could attach to it.");
    }

    const refuseScheme = (details: NavigationDetails): void => {
      if (!active || !details.isMainFrame) {
        return;
      }
      const scheme = refusedBrowserPageScheme(details.url);
      if (scheme !== null) {
        details.preventDefault();
        events.onSchemeRefused(scheme);
      }
    };
    guest.on("will-frame-navigate", refuseScheme);
    guest.on("will-redirect", refuseScheme);

    if (events.forwardShortcuts) forwardGuestShortcuts(guest, platform, () => active);

    // Without `preventDefault()`, Electron keeps the page. The host then asks the user to leave.
    guest.on("will-prevent-unload", (event) => {
      if (!active) {
        return;
      }
      if (events.consumeUnloadAllowance()) {
        event.preventDefault();
        return;
      }
      events.onUnloadHeld();
    });

    guest.on("did-frame-navigate", (_event, _url, _code, _status, isMainFrame) => {
      if (active) events.onFrameDocumentEnded(isMainFrame);
    });

    guest.setWindowOpenHandler((details) => {
      if (!active) {
        return { action: "deny" };
      }
      const scheme = refusedBrowserPageScheme(details.url);
      if (scheme !== null) {
        events.onSchemeRefused(scheme);
        return { action: "deny" };
      }
      // Create the popup hidden, then show it without taking focus. Keep the inherited security
      // settings: an override of `sandbox` drops `window.opener`. The popup inherits no other
      // web preference, so it needs `focusOnNavigation` too.
      if (details.disposition === "new-window") {
        return {
          action: "allow",
          outlivesOpener: false,
          overrideBrowserWindowOptions: {
            show: false,
            webPreferences: { focusOnNavigation: false },
          },
        };
      }
      // Every other popup becomes a panel tab without an opener link.
      events.onPanelPopup(details.url);
      return { action: "deny" };
    });
    guest.on("did-create-window", (window, details) => {
      // A popup window has no browser layer, so its pages never attach a `<webview>`.
      window.webContents.on("will-attach-webview", (event: ElectronCancelableEvent) =>
        event.preventDefault(),
      );
      if (active) {
        window.showInactive();
        events.onPopupWindow(window, details.url);
      }
    });

    guest.once("destroyed", () => {
      if (!active) {
        return;
      }
      release();
      events.onDestroyed();
    });

    return {
      guest,
      connection,
      targetId: targetInfo.targetId,
      release,
    };
  } catch (cause) {
    release();
    throw cause;
  }
};

/** Opens one flat CDP session on the page of a binding. */
export const openGuestCdpSession = (
  connection: BrowserGuestBinding["connection"],
  targetId: string,
) => attachCdpTargetSession(connection, { targetId, parentSessionId: "" });
