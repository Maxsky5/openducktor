import { bindShortcutGuest } from "../electron-shortcut-ipc";
import { BROWSER_BLANK_URL, type BrowserViewport } from "@openducktor/contracts";
import {
  answerOnce,
  BrowserEngineError,
  type BrowserEngineEvent,
  type BrowserEnginePort,
  type BrowserEngineTabSpec,
} from "@openducktor/host";
import { Effect } from "effect";
import { electronBrowserPartition } from "../../shared/electron-browser-partitions";
import { errorMessage } from "../../effect/electron-errors";
import {
  captureGuestScreenshot,
  capturePageImage,
  type ElectronPngDecoder,
} from "./electron-browser-capture";
import type {
  EngineTab,
  PanelEngineTab,
  PendingPermissionRequest,
  PopupWindowEngineTab,
} from "./electron-browser-engine-tab";
import { scaleBox } from "./electron-browser-geometry";
import { createPagePlacement } from "./electron-browser-page-placement";
import { createElectronPermissionRequests } from "./electron-browser-permission-requests";
import { createElectronMainWindows } from "./electron-browser-windows";
import { createBrowserDownloads } from "./electron-browser-downloads";
import {
  type BrowserGuestBinding,
  type ElectronBrowserGuest,
  type ElectronPopupWindow,
  attachGuestDebugger,
  forwardGuestShortcuts,
  openGuestCdpSession,
  prepareBrowserGuest,
} from "./electron-browser-guest";
import type { ElectronViewBox, ElectronViewPoint } from "./electron-browser-geometry";
import type { ElectronBrowserView, ElectronBrowserViewPort } from "./electron-browser-view-port";
import {
  configureBrowserPartitionSession,
  createBrowserPermissionGrants,
  type ElectronBrowserPartitionSession,
  permissionOrigin,
} from "./electron-browser-session";

export type ElectronBrowserEngineInput = {
  platform: string;
  viewPort: ElectronBrowserViewPort;
  partitionSession(partition: string): ElectronBrowserPartitionSession;
  downloadsDirectory(): string;
  fileExists(filePath: string): boolean;
  showItemInFolder(filePath: string): void;
  /** The DevTools frontend URL of a tab, or `null` while the DevTools endpoint is not running. */
  devToolsFrontendUrl(tabId: string): string | null;
  decodePng: ElectronPngDecoder;
  /** Tells a window the pan of a page that it shows, in DIP of the window. */
  sendPan(windowId: number, tabId: string, pan: ElectronViewPoint): void;
  newId(): string;
  reportFailure(operation: string, cause: unknown): void;
};

type ElectronCertificateError = {
  readonly webContentsId: number;
  readonly url: string;
  readonly error: string;
  readonly isMainFrame: boolean;
  readonly callback: (trusted: boolean) => void;
};

/** The browser engine of the app, with the parts that the main process drives. */
export type ElectronBrowserEngine = BrowserEnginePort & {
  /** A new OpenDucktor window. Its loaded renderer makes the engine ready. */
  addMainWindow(webContentsId: number): void;
  setMainWindowLoaded(webContentsId: number, loaded: boolean): void;
  removeMainWindow(webContentsId: number): void;
  isMainWindow(webContentsId: number): boolean;
  /** Places the page of a panel tab in its window, or takes it out of the window. */
  setSurface(
    senderId: number,
    tabId: string,
    input: {
      readonly visible: boolean;
      /** A host overlay covers the shown page. It keeps drawing, but the user cannot see it. */
      readonly covered?: boolean | undefined;
      /** The page area of the slot. A page with a viewport keeps its own size in it. */
      readonly bounds?: ElectronViewBox | undefined;
    },
  ): Effect.Effect<void, BrowserEngineError>;
  /** Pans a page that the window shows, in DIP. The engine keeps the pan inside the page. */
  setPan(
    senderId: number,
    tabId: string,
    pan: ElectronViewPoint,
  ): Effect.Effect<void, BrowserEngineError>;
  /** Gives the keyboard focus to a page that the user asked for. */
  focusPage(senderId: number, tabId: string): Effect.Effect<void, BrowserEngineError>;
  /** A PNG data URL of the page as it shows, for a snapshot under a host overlay. */
  capturePage(tabId: string): Effect.Effect<string, BrowserEngineError>;
  hasLiveTab(tabId: string): boolean;
  /**
   * Adds a panel page that the main process drives itself, such as a local preview. The engine
   * places it like any other panel page. The host gets no event of it and cannot open a session.
   * `closeTab` ends it, as does the end of its page.
   */
  addPreview(spec: {
    readonly tabId: string;
    readonly workspaceId: string;
    readonly partition: string;
  }): ElectronBrowserView;
  /** Handles the app `certificate-error` event. Returns true when the page belongs to a tab. */
  handleCertificateError(input: ElectronCertificateError): boolean;
};

const tabNotFound = (operation: string, tabId: string) =>
  new BrowserEngineError({
    code: "tab_not_found",
    operation,
    message: "The browser engine has no tab with this ID.",
    tabId,
  });

const pageNotReady = (operation: string, tabId: string) =>
  new BrowserEngineError({
    code: "not_ready",
    operation,
    message: "The page of this tab is not ready yet. Try again in a moment.",
    tabId,
  });

/**
 * The Electron browser engine. Each panel tab is a `WebContentsView` that the engine creates and
 * places. A popup window tab keeps its page in the popup window. The host drives each page over
 * the page `webContents.debugger`.
 *
 * A view that no panel shows stays detached, and costs no frames. While a wake hold is open, the
 * engine keeps it drawing in the invisible keeper window instead. The engine never calls
 * `webContents.focus()` except for `focusPage`. A CDP input command thus reaches the page without
 * a focus change of any window.
 */
export const createElectronBrowserEngine = (
  input: ElectronBrowserEngineInput,
): ElectronBrowserEngine => {
  const tabs = new Map<string, EngineTab>();
  const tabByGuest = new Map<number, string>();
  const preparedWorkspaces = new Set<string>();
  const listeners = new Set<(event: BrowserEngineEvent) => void>();
  const grants = createBrowserPermissionGrants();

  const emit = (event: BrowserEngineEvent): void => {
    for (const listener of Array.from(listeners)) {
      listener(event);
    }
  };

  const downloads = createBrowserDownloads({
    directory: input.downloadsDirectory,
    fileExists: input.fileExists,
    newId: input.newId,
    report: (tabId, download) => emit({ type: "download_updated", tabId, download }),
  });

  const windows = createElectronMainWindows((state) => emit({ type: "state_changed", state }));

  const permissionRequests = createElectronPermissionRequests({ tabs, emit });

  const prepareWorkspace = (workspaceId: string): void => {
    if (preparedWorkspaces.has(workspaceId)) {
      return;
    }
    preparedWorkspaces.add(workspaceId);
    configureBrowserPartitionSession({
      session: input.partitionSession(electronBrowserPartition(workspaceId)),
      workspaceId,
      grants,
      tabOf: (webContentsId) => tabByGuest.get(webContentsId) ?? null,
      askPermission: permissionRequests.ask,
      startDownload: downloads.start,
      onSchemeRefused: (tabId, scheme) => emit({ type: "scheme_refused", tabId, scheme }),
    });
  };

  const releaseBinding = (tab: EngineTab): void => {
    const binding = tab.binding;
    if (binding === null) {
      return;
    }
    tab.binding = null;
    tabByGuest.delete(binding.guest.id);
    binding.release();
    permissionRequests.end(tab, true);
  };

  /** The state that every tab starts with. */
  const tabBase = (tabId: string, workspaceId: string, url: string) => ({
    tabId,
    workspaceId,
    url,
    binding: null,
    wakeHolds: 0,
    permissionRequests: new Set<PendingPermissionRequest>(),
    allowUnloadOnce: false,
  });

  const addPanelTab = (
    tabId: string,
    workspaceId: string,
    url: string,
    viewport: BrowserViewport | null,
  ): PanelEngineTab => {
    const tab: PanelEngineTab = {
      ...tabBase(tabId, workspaceId, url),
      surface: "panel",
      view: null,
      placement: createPagePlacement(viewport),
      focusOnShow: false,
    };
    tabs.set(tabId, tab);
    return tab;
  };

  /** A popup window follows its window, so it has no page size. */
  const addPopupWindowTab = (
    tabId: string,
    workspaceId: string,
    url: string,
    popupWindow: ElectronPopupWindow,
  ): PopupWindowEngineTab => {
    const tab: PopupWindowEngineTab = {
      ...tabBase(tabId, workspaceId, url),
      surface: "popup_window",
      popupWindow,
    };
    tabs.set(tabId, tab);
    return tab;
  };

  /** Shows a view in its window. Otherwise it draws in the keeper while held awake, or detaches. */
  const applyView = (tab: EngineTab): void => {
    // An agent action keeps its page unthrottled while it runs. A popup window has its page in
    // the binding, not in a view.
    const view = tab.surface === "panel" ? tab.view : null;
    const guest = view?.webContents ?? tab.binding?.guest ?? null;
    if (guest !== null && !guest.isDestroyed()) {
      guest.setBackgroundThrottling(tab.wakeHolds === 0);
    }
    if (tab.surface !== "panel" || view === null) {
      return;
    }
    const { placement } = tab;
    const shown = placement.layout();
    if (shown !== null) {
      if (input.viewPort.showInWindow(view, shown.windowId, shown.layout)) {
        const change = placement.takePanChange();
        if (change !== null) input.sendPan(change.windowId, tab.tabId, change.pan);
        if (tab.focusOnShow && !shown.layout.covered) {
          tab.focusOnShow = false;
          view.webContents.focus();
        }
        return;
      }
      // The window closed while the renderer still listed its tabs.
      placement.hide();
    }
    // A detached view draws no frame, and a CDP screenshot waits for one. While a wake hold is
    // open, the keeper window keeps the page drawing. An idle page stays detached and costs no
    // frames, like a background tab.
    if (tab.wakeHolds > 0) {
      input.viewPort.keepInKeeper(view, placement.pageSize());
    } else {
      input.viewPort.detach(view, placement.pageSize());
    }
  };

  /** A tab that the panels show, or a typed failure for a gone tab or a popup window tab. */
  const panelTab = (
    tabId: string,
    operation: string,
  ): Effect.Effect<PanelEngineTab, BrowserEngineError> =>
    Effect.suspend(() => {
      const tab = tabs.get(tabId);
      if (!tab) return Effect.fail(tabNotFound(operation, tabId));
      if (tab.surface !== "panel") {
        return Effect.fail(
          new BrowserEngineError({
            code: "unsupported",
            operation,
            message: "A popup window tab shows in its own popup window and follows its size.",
            tabId,
          }),
        );
      }
      return Effect.succeed(tab);
    });

  // A release ends only the hold that its acquire took, on the same tab. A hold on a tab that
  // does not exist yet, or a release after the tab closed, changes nothing.
  const holdWake = (tabId: string) =>
    Effect.acquireRelease(
      Effect.sync(() => {
        const tab = tabs.get(tabId);
        if (tab) {
          tab.wakeHolds += 1;
          applyView(tab);
        }
        return tab;
      }),
      (held) =>
        Effect.sync(() => {
          if (held !== undefined && tabs.get(tabId) === held && held.wakeHolds > 0) {
            held.wakeHolds -= 1;
            applyView(held);
          }
        }),
    );

  /** A screenshot waits for a frame, so the page draws while it runs, also when no panel shows it. */
  const whileAwake = <A, E>(tabId: string, effect: Effect.Effect<A, E>): Effect.Effect<A, E> =>
    Effect.scoped(holdWake(tabId).pipe(Effect.andThen(effect)));

  /** Takes the pages out of a window that lost its renderer, so the window shows none. */
  const detachWindowViews = (webContentsId: number): void => {
    for (const tab of tabs.values()) {
      if (tab.surface === "panel" && tab.placement.layout()?.windowId === webContentsId) {
        tab.placement.hide();
        tab.focusOnShow = false;
        applyView(tab);
      }
    }
  };

  /** Lets the shortcut router find the window that shows the page of a tab. */
  const bindShortcuts = (tab: EngineTab, guest: ElectronBrowserGuest) =>
    bindShortcutGuest(guest.id, () => ({
      windowId: tab.surface === "panel" ? (tab.placement.layout()?.windowId ?? null) : null,
      tabId: tab.tabId,
    }));

  /** Takes control of a page and reports the tab as attached. */
  const attachGuest = (
    tab: EngineTab,
    guest: ElectronBrowserGuest,
  ): Effect.Effect<boolean, BrowserEngineError> =>
    Effect.gen(function* () {
      const binding = yield* Effect.tryPromise({
        try: () =>
          prepareBrowserGuest(
            guest,
            {
              forwardShortcuts: tab.surface === "panel",
              onSchemeRefused: (scheme) =>
                emit({ type: "scheme_refused", tabId: tab.tabId, scheme }),
              consumeUnloadAllowance: () => {
                const allowed = tab.allowUnloadOnce;
                tab.allowUnloadOnce = false;
                return allowed;
              },
              onUnloadHeld: () => emit({ type: "navigation_held", tabId: tab.tabId, url: null }),
              onPanelPopup: (url) => openPopup(tab, url, null),
              onPopupWindow: (window, url) => openPopup(tab, url, window),
              onFrameDocumentEnded: (isMainFrame) => permissionRequests.end(tab, isMainFrame),
              // A popup window follows its window, so only a panel page pans.
              onWheelPan:
                tab.surface === "panel"
                  ? (deltaX) => {
                      const view = tab.view;
                      if (view === null || view.webContents.isDestroyed()) return;
                      const zoom = view.webContents.getZoomFactor();
                      if (tab.placement.panBy(deltaX * zoom)) applyView(tab);
                    }
                  : null,
              onNotification: ({ title, body }) => {
                const origin = permissionOrigin(guest.getURL());
                if (origin !== null && grants.isGranted(tab.workspaceId, origin, "notifications")) {
                  emit({ type: "page_notification", tabId: tab.tabId, origin, title, body });
                }
              },
              onDestroyed: () => {
                if (tabs.get(tab.tabId) !== tab) {
                  releaseBinding(tab);
                  return;
                }
                // The engine owns the view, so a destroyed page ends its tab.
                removeTab(tab);
                emit({ type: "tab_ended", tabId: tab.tabId });
              },
            },
            input.platform,
          ),
        catch: (cause) =>
          new BrowserEngineError({
            code: "operation_failed",
            operation: "electron.browser.attach_guest",
            message: `OpenDucktor could not attach to the page: ${errorMessage(cause)}`,
            tabId: tab.tabId,
          }),
      });
      if (tabs.get(tab.tabId) !== tab) {
        binding.release();
        return false;
      }
      releaseBinding(tab);
      const releaseShortcut = bindShortcuts(tab, guest);
      tab.binding = {
        ...binding,
        release: () => {
          releaseShortcut();
          binding.release();
        },
      };
      tabByGuest.set(guest.id, tab.tabId);
      emit({ type: "tab_attached", tabId: tab.tabId });
      return true;
    });

  /** A popup in a popup window keeps `window.opener`. A panel popup has no opener link. */
  const openPopup = (opener: EngineTab, url: string, window: ElectronPopupWindow | null): void => {
    // A panel popup starts with the page size of its opener.
    const openerViewport = opener.surface === "panel" ? opener.placement.viewport : null;
    const tabId = input.newId();
    const tab: EngineTab =
      window === null
        ? addPanelTab(tabId, opener.workspaceId, url, openerViewport)
        : addPopupWindowTab(tabId, opener.workspaceId, url, window);
    emit({
      type: "popup_opened",
      openerTabId: opener.tabId,
      tabId: tab.tabId,
      url,
      surface: tab.surface,
      keepsOpener: window !== null,
      viewport: tab.surface === "panel" ? tab.placement.viewport : null,
    });
    if (tabs.get(tab.tabId) !== tab) {
      return;
    }
    // A popup window keeps its page. A panel popup gets a view like any other panel tab.
    const page =
      tab.surface === "panel"
        ? openPanelPage(tab, "electron.browser.popup_tab")
        : attachGuest(tab, tab.popupWindow.webContents).pipe(Effect.asVoid);
    Effect.runFork(
      page.pipe(
        Effect.catch((cause) =>
          Effect.sync(() => {
            input.reportFailure("electron.browser.popup.attach", cause);
            // A popup window cannot attach again, for example after it closed during the attach,
            // so its tab ends here and frees its place in the tab limit.
            if (tabs.get(tab.tabId) === tab) {
              endPage(tab);
              emit({ type: "tab_ended", tabId: tab.tabId });
            } else if (window !== null && !window.isDestroyed()) {
              window.destroy();
            }
          }),
        ),
      ),
    );
  };

  /** Creates, attaches, and loads the view of a panel tab. */
  const openPanelPage = (
    tab: PanelEngineTab,
    operation: string,
  ): Effect.Effect<void, BrowserEngineError> =>
    Effect.gen(function* () {
      prepareWorkspace(tab.workspaceId);
      const view = yield* Effect.try({
        try: () => input.viewPort.create(electronBrowserPartition(tab.workspaceId)),
        catch: (cause) =>
          new BrowserEngineError({
            code: "operation_failed",
            operation,
            message: `OpenDucktor could not create the page: ${errorMessage(cause)}`,
            tabId: tab.tabId,
          }),
      });
      tab.view = view;
      // A surface request can arrive before the view exists, from a popup tab that the renderer
      // learned about first. The request waits in the tab until the view is here.
      applyView(tab);
      // A new `WebContentsView` has no renderer until a navigation starts, and a CDP command that
      // needs the renderer waits for one. Load a blank page first: it starts the renderer and
      // leaves the notification script installed before the page of the tab loads.
      view.webContents.loadURL(BROWSER_BLANK_URL).catch(() => undefined);
      const attached = yield* attachGuest(tab, view.webContents);
      if (!attached) {
        yield* Effect.fail(
          new BrowserEngineError({
            code: "operation_failed",
            operation,
            message: "The page closed before OpenDucktor could open it.",
            tabId: tab.tabId,
          }),
        );
      }
      // Load errors show in the tab: the host reads them from its CDP session.
      view.webContents.loadURL(tab.url).catch(() => undefined);
    });

  /** The guest binding of a tab whose page runs. */
  const pageBinding = (tabId: string, operation: string) =>
    Effect.suspend(() => {
      const tab = tabs.get(tabId);
      if (!tab) return Effect.fail(tabNotFound(operation, tabId));
      const binding = tab.binding;
      if (binding === null || binding.guest.isDestroyed()) {
        return Effect.fail(pageNotReady(operation, tabId));
      }
      return Effect.succeed(binding);
    });

  /** Runs a capture of the page while it draws, also when no panel shows it. */
  const captureOf = <Capture>(
    tabId: string,
    operation: string,
    capture: (connection: BrowserGuestBinding["connection"]) => Promise<Capture>,
  ): Effect.Effect<Capture, BrowserEngineError> =>
    pageBinding(tabId, operation).pipe(
      Effect.flatMap(({ connection }) =>
        whileAwake(
          tabId,
          Effect.tryPromise({
            try: () => capture(connection),
            catch: (cause) =>
              new BrowserEngineError({
                code: "operation_failed",
                operation,
                message: `OpenDucktor could not capture the page: ${errorMessage(cause)}`,
                tabId,
                cause,
              }),
          }),
        ),
      ),
    );

  const removeTab = (tab: EngineTab): void => {
    tabs.delete(tab.tabId);
    releaseBinding(tab);
    downloads.forgetTab(tab.tabId);
    if (tab.surface === "panel" && tab.view !== null) {
      input.viewPort.close(tab.view);
    }
  };

  const endPage = (tab: EngineTab): void => {
    removeTab(tab);
    if (tab.surface === "popup_window" && !tab.popupWindow.isDestroyed()) {
      tab.popupWindow.destroy();
    }
  };

  /** Fails when the sender is not an OpenDucktor window. */
  const requireSenderWindow = (
    senderId: number,
    tabId: string,
    operation: string,
  ): Effect.Effect<void, BrowserEngineError> =>
    Effect.suspend(() => {
      if (windows.has(senderId)) {
        return Effect.void;
      }
      return Effect.fail(
        new BrowserEngineError({
          code: "operation_failed",
          operation,
          message: "Only an OpenDucktor window can show browser tabs.",
          tabId,
        }),
      );
    });

  /** A panel tab that a request of an OpenDucktor window places. */
  const surfaceOf = (
    senderId: number,
    tabId: string,
    operation: string,
  ): Effect.Effect<PanelEngineTab, BrowserEngineError> =>
    requireSenderWindow(senderId, tabId, operation).pipe(
      Effect.andThen(panelTab(tabId, operation)),
    );

  return {
    kind: "electron_webview",
    installer: null,
    windows: {
      showPopupWindow: (tabId) =>
        Effect.suspend(() => {
          const operation = "electron.browser.show_popup_window";
          const tab = tabs.get(tabId);
          if (!tab) return Effect.fail(tabNotFound(operation, tabId));
          const window = tab.surface === "popup_window" ? tab.popupWindow : null;
          if (window === null || window.isDestroyed()) {
            return Effect.fail(
              new BrowserEngineError({
                code: "operation_failed",
                operation,
                message: "The popup window is closed.",
                tabId,
              }),
            );
          }
          window.show();
          window.focus();
          return Effect.void;
        }),
      revealDownload: (tabId, downloadId) =>
        Effect.suspend(() => {
          const filePath = downloads.path(tabId, downloadId);
          if (filePath === null) {
            return Effect.fail(
              new BrowserEngineError({
                code: "operation_failed",
                operation: "electron.browser.reveal_download",
                message: "This tab has no such download.",
                tabId,
              }),
            );
          }
          input.showItemInFolder(filePath);
          return Effect.void;
        }),
    },
    panels: {
      reveal: (tabId, box) =>
        panelTab(tabId, "electron.browser.reveal").pipe(
          Effect.map((tab) => {
            // The page reports CSS px, and its zoom gives the DIP of each CSS px.
            const view = tab.view;
            if (view === null || view.webContents.isDestroyed()) return;
            const zoom = view.webContents.getZoomFactor();
            if (tab.placement.reveal(scaleBox(box, zoom))) applyView(tab);
          }),
        ),
    },
    defaultUserPage: "host",
    devTools: {
      frontendUrl: (tabId) =>
        Effect.suspend(() => {
          const operation = "electron.browser.devtools_url";
          if (!tabs.has(tabId)) return Effect.fail(tabNotFound(operation, tabId));
          const url = input.devToolsFrontendUrl(tabId);
          return url === null
            ? Effect.fail(
                new BrowserEngineError({
                  code: "not_ready",
                  operation,
                  message: "The DevTools endpoint is not running.",
                  tabId,
                }),
              )
            : Effect.succeed(url);
        }),
    },
    state: windows.state,
    createTab: (spec: BrowserEngineTabSpec) =>
      Effect.suspend(() => {
        if (tabs.has(spec.tabId)) {
          return Effect.fail(
            new BrowserEngineError({
              code: "operation_failed",
              operation: "electron.browser.create_tab",
              message: "A browser tab with this ID already exists.",
              tabId: spec.tabId,
            }),
          );
        }
        const tab = addPanelTab(spec.tabId, spec.workspaceId, spec.url, spec.viewport);
        return openPanelPage(tab, "electron.browser.create_tab").pipe(
          Effect.onError(() =>
            Effect.sync(() => {
              if (tabs.get(tab.tabId) === tab) {
                removeTab(tab);
              }
            }),
          ),
        );
      }),
    setViewport: (tabId, viewport) =>
      panelTab(tabId, "electron.browser.set_viewport").pipe(
        Effect.map((tab) => {
          const changed = tab.placement.setViewport(viewport);
          applyView(tab);
          return changed;
        }),
      ),
    closeTab: (tabId) =>
      Effect.suspend(() => {
        const tab = tabs.get(tabId);
        if (!tab) return Effect.fail(tabNotFound("electron.browser.close_tab", tabId));
        endPage(tab);
        return Effect.void;
      }),
    setSurface: (senderId, tabId, surface) =>
      Effect.gen(function* () {
        const operation = "electron.browser.set_surface";
        yield* requireSenderWindow(senderId, tabId, operation);
        // On shutdown the engine forgets its tabs before each page surface unmounts and asks to
        // hide its tab. A tab that the engine does not have shows nowhere, so the hide is done.
        if (!surface.visible && !tabs.has(tabId)) {
          return;
        }
        const tab = yield* panelTab(tabId, operation);
        if (!surface.visible) {
          tab.placement.hide();
          tab.focusOnShow = false;
          applyView(tab);
          return;
        }
        const bounds = surface.bounds;
        if (bounds === undefined || bounds.width <= 0 || bounds.height <= 0) {
          return yield* new BrowserEngineError({
            code: "operation_failed",
            operation,
            message: "A shown page needs a box with a width and a height.",
            tabId,
          });
        }
        tab.placement.show(
          senderId,
          {
            x: Math.round(bounds.x),
            y: Math.round(bounds.y),
            width: Math.round(bounds.width),
            height: Math.round(bounds.height),
          },
          surface.covered === true,
        );
        applyView(tab);
      }),
    setPan: (senderId, tabId, pan) =>
      Effect.gen(function* () {
        const tab = yield* surfaceOf(senderId, tabId, "electron.browser.set_pan");
        // A pan at a page edge, or on a page that fits, places nothing.
        if (tab.placement.panTo(pan)) applyView(tab);
      }),
    focusPage: (senderId, tabId) =>
      Effect.gen(function* () {
        const tab = yield* surfaceOf(senderId, tabId, "electron.browser.focus_page");
        if (tab.view === null) {
          return yield* new BrowserEngineError({
            code: "not_ready",
            operation: "electron.browser.focus_page",
            message: "This page does not show in the window yet.",
            tabId,
          });
        }
        const shown = tab.placement.layout();
        if (shown?.windowId !== senderId || shown.layout.covered) {
          // An overlay can cover the page when a dialog closes and asks for the focus again. Keep
          // the request until the page shows, so the dialog close does not lose the focus.
          tab.focusOnShow = true;
          return;
        }
        tab.view.webContents.focus();
      }),
    capturePage: (tabId) => captureOf(tabId, "electron.browser.capture_page", capturePageImage),
    openSession: (tabId) =>
      Effect.gen(function* () {
        const operation = "electron.browser.open_session";
        const { connection, targetId } = yield* pageBinding(tabId, operation);
        if (targetId === null) return yield* tabNotFound(operation, tabId);
        return yield* Effect.acquireRelease(
          Effect.tryPromise({
            try: () => openGuestCdpSession(connection, targetId),
            catch: (cause) =>
              new BrowserEngineError({
                code: "operation_failed",
                operation,
                message: `OpenDucktor could not open a CDP session on the page: ${errorMessage(cause)}`,
                tabId,
              }),
          }),
          (session) => Effect.promise(() => session.close()),
        );
      }),
    holdWake,
    reloadPage: (tabId, ignoreCache) =>
      pageBinding(tabId, "electron.browser.reload_page").pipe(
        Effect.map(({ guest }) => {
          // A page reload of the top frame keeps the host CDP session.
          if (ignoreCache) guest.reloadIgnoringCache();
          else guest.reload();
        }),
      ),
    captureScreenshot: (tabId, params) =>
      captureOf(tabId, "electron.browser.capture_screenshot", (connection) =>
        captureGuestScreenshot(connection, input.decodePng, params),
      ),
    allowNextUnload: (tabId) =>
      Effect.suspend(() => {
        const tab = tabs.get(tabId);
        if (!tab) return Effect.fail(tabNotFound("electron.browser.allow_unload", tabId));
        tab.allowUnloadOnce = true;
        return Effect.void;
      }),
    revokeSitePermissions: (workspaceId, origin, permission) =>
      Effect.sync(() => grants.revoke(workspaceId, origin, permission)),
    deleteWorkspaceProfile: (workspaceId) =>
      Effect.tryPromise({
        try: async () => {
          const session = input.partitionSession(electronBrowserPartition(workspaceId));
          await session.clearData();
          await session.clearStorageData();
          await session.clearCache();
          grants.clearWorkspace(workspaceId);
        },
        catch: (cause) =>
          new BrowserEngineError({
            code: "operation_failed",
            operation: "electron.browser.delete_profile",
            message: `OpenDucktor could not delete the browser data of the workspace: ${errorMessage(cause)}`,
            cause,
          }),
      }),
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    dispose: () =>
      Effect.sync(() => {
        for (const tab of Array.from(tabs.values())) {
          endPage(tab);
        }
        input.viewPort.closeKeeper();
        listeners.clear();
      }),
    addMainWindow: windows.add,
    setMainWindowLoaded: (webContentsId, loaded) => {
      if (!loaded) detachWindowViews(webContentsId);
      windows.setLoaded(webContentsId, loaded);
    },
    removeMainWindow: (webContentsId) => {
      windows.remove(webContentsId);
      if (windows.size() === 0) {
        // The app quits when its last OpenDucktor window closes. A keeper window would keep
        // `window-all-closed` from firing, so the pages end and the keeper closes first. The tabs
        // stay saved, so the next start restores them like a normal service disposal does.
        for (const tab of Array.from(tabs.values())) {
          endPage(tab);
        }
        input.viewPort.closeKeeper();
        return;
      }
      detachWindowViews(webContentsId);
    },
    isMainWindow: windows.has,
    hasLiveTab: (tabId) => (tabs.get(tabId)?.binding?.targetId ?? null) !== null,
    addPreview: ({ tabId, workspaceId, partition }) => {
      if (tabs.has(tabId)) throw new Error("A browser tab with this ID already exists.");
      const view = input.viewPort.create(partition);
      const guest = view.webContents;
      const tab = addPanelTab(tabId, workspaceId, BROWSER_BLANK_URL, null);
      tab.view = view;
      const connection = attachGuestDebugger(guest);
      const releaseShortcut = bindShortcuts(tab, guest);
      tab.binding = {
        guest,
        connection,
        targetId: null,
        release: () => {
          releaseShortcut();
          connection.close("released");
        },
      };
      forwardGuestShortcuts(guest, input.platform, () => tab.binding !== null);
      guest.once("destroyed", () => {
        if (tabs.get(tabId) === tab) removeTab(tab);
      });
      applyView(tab);
      return view;
    },
    handleCertificateError({ webContentsId, url, error, isMainFrame, callback }) {
      const tabId = tabByGuest.get(webContentsId);
      const tab = tabId === undefined ? undefined : tabs.get(tabId);
      if (!tab) {
        return false;
      }
      let host: string;
      try {
        host = new URL(url).hostname;
      } catch {
        callback(false);
        return true;
      }
      emit({
        type: "certificate_error",
        tabId: tab.tabId,
        url,
        host,
        error,
        mainFrame: isMainFrame,
        respond: answerOnce(callback),
      });
      return true;
    },
  };
};
