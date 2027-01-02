import { z } from "zod";
import { once } from "node:events";
import { createServer, type Socket } from "node:net";
import electron from "electron";
import type {
  BrowserNavigation,
  BrowserTabError,
  DevicePage,
  PortForwardInput,
} from "@openducktor/contracts";
import { Effect } from "effect";
import { loopbackLink } from "@openducktor/frontend-core/browser/browser-links";
import {
  previewDestination,
  previewConnected,
} from "@openducktor/frontend-core/browser/preview-tunnel";
import type { ElectronHostChannelServer } from "../electron-host-channel-server";
import {
  type DevicePreviewCommand,
  type DevicePreviewEvent,
  devicePreviewCommandSchema,
  ELECTRON_DEVICE_PREVIEW_EVENT_CHANNEL,
} from "../../shared/electron-bridge-contract";
import type { ElectronBrowserEngine } from "./electron-browser-engine";
import type { GuestWindowOpenDetails } from "./electron-browser-guest";
import type { ElectronCancelableEvent } from "./electron-debugger-cdp-connection";
import type { ElectronBrowserView } from "./electron-browser-view-port";
import { refusedBrowserPageScheme } from "./electron-browser-policy";

type Forwards = Pick<ElectronHostChannelServer["forwards"], "preview">;

/** The Electron `WebContents` API of the OpenDucktor window that shows the tabs. */
export type PreviewWindow = {
  isDestroyed(): boolean;
  send(channel: string, event: DevicePreviewEvent): void;
  once(event: "destroyed", listener: () => void): void;
  once(event: "did-navigate", listener: () => void): void;
  off(event: "destroyed", listener: () => void): void;
  off(event: "did-navigate", listener: () => void): void;
};

/** The Electron `WebContents` API of a page that a preview uses. */
export type PreviewPage = {
  readonly navigationHistory: {
    canGoBack(): boolean;
    canGoForward(): boolean;
    goBack(): void;
    goForward(): void;
  };
  getTitle(): string;
  getURL(): string;
  isDestroyed(): boolean;
  isLoading(): boolean;
  loadURL(url: string): Promise<void>;
  reload(): void;
  stop(): void;
  setWindowOpenHandler(handler: (details: GuestWindowOpenDetails) => { action: "deny" }): void;
  once(event: "destroyed", listener: () => void): void;
  on(event: "will-navigate", listener: (event: ElectronCancelableEvent, url: string) => void): void;
  on(
    event: "did-start-navigation",
    listener: (details: { isMainFrame: boolean; isSameDocument: boolean }) => void,
  ): void;
  on(event: "did-start-loading", listener: () => void): void;
  on(event: "did-stop-loading", listener: () => void): void;
  on(event: "did-navigate", listener: () => void): void;
  on(event: "did-navigate-in-page", listener: () => void): void;
  on(event: "page-title-updated", listener: () => void): void;
  on(event: "render-process-gone", listener: () => void): void;
  on(
    event: "did-fail-load",
    listener: (
      event: ElectronCancelableEvent,
      code: number,
      description: string,
      url: string,
      isMainFrame: boolean,
    ) => void,
  ): void;
};

async function relay(socket: Socket, connect: ReturnType<Forwards["preview"]>) {
  const deadline = AbortSignal.timeout(10000);
  const destination = await previewDestination({
    async readExactly(length) {
      while (!socket.destroyed) {
        const part: unknown = socket.read(length);
        if (Buffer.isBuffer(part)) return part;
        // Each read depends on how many bytes the last socket event supplied.
        // react-doctor-disable-next-line react-doctor/async-await-in-loop
        await once(socket, "readable", { signal: deadline });
      }
      throw new Error("The browser closed the proxy connection.");
    },
    async write(bytes) {
      socket.write(bytes);
    },
  });

  const remote = connect(destination);
  socket.once("close", () => remote.destroy());
  remote.once("error", () => socket.destroy());
  socket.write(previewConnected);
  socket.pipe(remote).pipe(socket);
}

/** One SOCKS listener and one browser session. A page and the pages that it opens share them. */
type Tunnel = {
  readonly owner: PreviewWindow;
  readonly input: PortForwardInput;
  readonly partition: string;
  readonly lifetime: AbortController;
  readonly tabIds: Set<string>;
};

type DevicePreview = { readonly tunnel: Tunnel; page: PreviewPage | null };

/** The Electron parts of a preview, which a test replaces. */
type DevicePreviewPlatform = {
  prepareSession(partition: string, proxyPort: number): Promise<void>;
  pageOf(view: ElectronBrowserView): PreviewPage | undefined;
};

/** The state of a page for the tab that shows it. The page URL is empty until the first load. */
const readPage = (page: PreviewPage, url: string, error: BrowserTabError | null): DevicePage => ({
  url: error?.url ?? (page.getURL() || url),
  title: page.getTitle() || null,
  loading: page.isLoading(),
  canGoBack: page.navigationHistory.canGoBack(),
  canGoForward: page.navigationHistory.canGoForward(),
  error,
});

/** Reports each change of a page to its window, until the page ends. */
const followPage = (
  page: PreviewPage,
  input: PortForwardInput,
  report: (state: DevicePage) => void,
): void => {
  let error: BrowserTabError | null = null;
  const update = () => {
    if (!page.isDestroyed()) report(readPage(page, input.url, error));
  };
  page.on("did-start-navigation", ({ isMainFrame, isSameDocument }) => {
    if (isMainFrame && !isSameDocument) error = null;
    update();
  });
  page.on("did-start-loading", update);
  page.on("did-stop-loading", update);
  page.on("did-navigate", update);
  page.on("did-navigate-in-page", update);
  page.on("page-title-updated", update);
  page.on("did-fail-load", (_event, _code, description, url, mainFrame) => {
    if (!mainFrame || description === "ERR_ABORTED") return;
    error = {
      kind: "load_failed",
      url,
      message: `Cannot load this page on ${input.runnerName}. Check the address, runner and dev server, then reload the page. (${description})`,
    };
    update();
  });
  page.on("render-process-gone", () => {
    error = { kind: "crashed", url: page.getURL(), message: "Reload the page to start it again." };
    update();
  });
};

/** A session that sends only loopback requests through the tunnel to the runner. */
async function createPreviewSession(partition: string, proxyPort: number) {
  const session = electron.session.fromPartition(partition);
  // Chromium omits unspecified addresses from its implicit loopback proxy list.
  session.webRequest.onBeforeRequest((request, done) => {
    const { hostname, protocol } = new URL(request.url);
    done({ cancel: hostname === "0.0.0.0" || hostname === "[::]" || protocol === "file:" });
  });
  session.setPermissionCheckHandler(() => false);
  session.setPermissionRequestHandler((_contents, _permission, answer) => answer(false));
  session.on("will-download", (event) => event.preventDefault());
  await session.setProxy({
    mode: "fixed_servers",
    proxyRules: "socks5://127.0.0.1:" + proxyPort,
    proxyBypassRules: "*,<-loopback>",
  });
}

/** Starts the SOCKS listener of one preview. It ends with the preview. */
async function startPreviewProxy(
  connect: ReturnType<Forwards["preview"]>,
  lifetime: AbortController,
): Promise<number> {
  const sockets = new Set<Socket>();
  const proxy = createServer((socket) => {
    if (sockets.size >= 64) {
      socket.destroy();
      return;
    }
    sockets.add(socket);
    socket.once("close", () => sockets.delete(socket));
    socket.on("error", () => socket.destroy());
    void relay(socket, connect).catch(() => socket.destroy());
  });
  lifetime.signal.addEventListener(
    "abort",
    () => {
      proxy.close();
      for (const socket of sockets) socket.destroy();
    },
    { once: true },
  );
  proxy.listen(0, "127.0.0.1");
  await once(proxy, "listening", { signal: lifetime.signal });
  return z.object({ port: z.number() }).parse(proxy.address()).port;
}

const electronPlatform: DevicePreviewPlatform = {
  prepareSession: createPreviewSession,
  pageOf: (view) => electron.webContents.fromId(view.webContents.id),
};

/**
 * The pages of other runners that this computer renders. The browser engine places each page in
 * the panel of its tab. A page reaches the loopback ports of its runner through a tunnel, and it
 * ends with its tab, its window document, or the access to its runner. A tunnel ends with its last
 * page.
 */
export const createDevicePreviews = (
  engine: Pick<ElectronBrowserEngine, "addPreview" | "closeTab">,
  platform = electronPlatform,
) => {
  const previews = new Map<string, DevicePreview>();

  const send = (owner: PreviewWindow, event: DevicePreviewEvent): void => {
    if (!owner.isDestroyed()) owner.send(ELECTRON_DEVICE_PREVIEW_EVENT_CHANNEL, event);
  };

  const close = (tabId: string): void => {
    const preview = previews.get(tabId);
    if (!preview) return;
    const { page, tunnel } = preview;
    previews.delete(tabId);
    tunnel.tabIds.delete(tabId);
    if (page && !page.isDestroyed()) Effect.runSync(engine.closeTab(tabId));
    send(tunnel.owner, { tabId, page: null });
    if (tunnel.tabIds.size === 0) tunnel.lifetime.abort();
  };

  const addTab = (tunnel: Tunnel, tabId: string): DevicePreview => {
    const preview: DevicePreview = { tunnel, page: null };
    previews.set(tabId, preview);
    tunnel.tabIds.add(tabId);
    return preview;
  };

  const loadPage = (preview: DevicePreview, tabId: string, url: string, opener?: string): void => {
    const { input, owner, partition } = preview.tunnel;
    const view = engine.addPreview({ tabId, workspaceId: input.workspaceId, partition });
    const page = platform.pageOf(view);
    if (!page) throw new Error("The page closed before it could load.");
    preview.page = page;
    page.once("destroyed", () => close(tabId));
    page.setWindowOpenHandler((details) => {
      if (!refusedBrowserPageScheme(details.url)) openPopup(preview.tunnel, tabId, details.url);
      return { action: "deny" };
    });
    page.on("will-navigate", (event, to) => {
      if (refusedBrowserPageScheme(to)) event.preventDefault();
    });
    // The window adds the tab of a popup with this event, so it comes before every other one.
    if (opener) send(owner, { tabId, page: readPage(page, url, null), openerTabId: opener });
    followPage(page, { ...input, url }, (state) => send(owner, { tabId, page: state }));
    // The tab shows a load error, which `did-fail-load` reports.
    page.loadURL(url).catch(() => undefined);
  };

  const openPopup = (tunnel: Tunnel, opener: string, url: string): void => {
    const tabId = crypto.randomUUID();
    try {
      loadPage(addTab(tunnel, tabId), tabId, loopbackLink(url) ?? url, opener);
    } catch (cause) {
      close(tabId);
      throw cause;
    }
  };

  const open = async (
    owner: PreviewWindow,
    forwards: Forwards,
    tabId: string,
    input: PortForwardInput,
  ): Promise<void> => {
    const url = loopbackLink(input.url);
    if (!url || new URL(url).username || new URL(url).password)
      throw new Error("Use a loopback web address.");
    if (previews.has(tabId)) throw new Error("A browser tab with this ID already exists.");
    const lifetime = new AbortController();
    const connect = forwards.preview(input, lifetime);
    const partition = "preview-" + crypto.randomUUID();
    const tunnel: Tunnel = { owner, input, partition, lifetime, tabIds: new Set() };
    const preview = addTab(tunnel, tabId);
    const end = () => lifetime.abort();
    owner.once("destroyed", end);
    owner.once("did-navigate", end);
    lifetime.signal.addEventListener(
      "abort",
      () => {
        owner.off("destroyed", end);
        owner.off("did-navigate", end);
        for (const id of tunnel.tabIds) close(id);
      },
      { once: true },
    );
    try {
      await platform.prepareSession(partition, await startPreviewProxy(connect, lifetime));
      lifetime.signal.throwIfAborted();
      loadPage(preview, tabId, url);
    } catch (cause) {
      end();
      throw new Error(
        "Cannot open the local preview on " +
          input.runnerName +
          ". Check the runner and dev server.",
        { cause },
      );
    }
  };

  const navigate = (page: PreviewPage, navigation: BrowserNavigation): void => {
    switch (navigation.kind) {
      case "address": {
        const scheme = refusedBrowserPageScheme(navigation.address);
        if (scheme) throw new Error(`A browser tab cannot open ${scheme} addresses.`);
        page.loadURL(loopbackLink(navigation.address) ?? navigation.address).catch(() => undefined);
        return;
      }
      case "back":
        return page.navigationHistory.goBack();
      case "forward":
        return page.navigationHistory.goForward();
      case "reload":
        return page.reload();
      case "stop":
        return page.stop();
    }
  };

  return {
    async run(
      owner: PreviewWindow,
      forwards: Forwards,
      value: DevicePreviewCommand,
    ): Promise<void> {
      const command = devicePreviewCommandSchema.parse(value);
      if (command.type === "open") return open(owner, forwards, command.tabId, command.input);
      const preview = previews.get(command.tabId);
      if (command.type === "close") {
        if (preview?.tunnel.owner === owner) close(command.tabId);
        return;
      }
      if (!preview?.page || preview.tunnel.owner !== owner)
        throw new Error("This page is closed. Open the link again.");
      navigate(preview.page, command.navigation);
    },
  };
};
