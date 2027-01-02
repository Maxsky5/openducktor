import { z } from "zod";
import { once } from "node:events";
import { createServer, type Socket } from "node:net";
import electron, { type WebContents } from "electron";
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
  devicePreviewCommandSchema,
  ELECTRON_DEVICE_PREVIEW_EVENT_CHANNEL,
} from "../../shared/electron-bridge-contract";
import type { ElectronBrowserEngine } from "./electron-browser-engine";
import { refusedBrowserPageScheme } from "./electron-browser-policy";

type Forwards = ElectronHostChannelServer["forwards"];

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

type DevicePreview = {
  readonly owner: WebContents;
  readonly lifetime: AbortController;
  page: WebContents | null;
};

/** The state of a page for the tab that shows it. The page URL is empty until the first load. */
const readPage = (page: WebContents, url: string, error: BrowserTabError | null): DevicePage => ({
  url: error?.url ?? (page.getURL() || url),
  title: page.getTitle() || null,
  loading: page.isLoading(),
  canGoBack: page.navigationHistory.canGoBack(),
  canGoForward: page.navigationHistory.canGoForward(),
  error,
});

/** Reports each change of a page to its window, until the page ends. */
const followPage = (
  page: WebContents,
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

/**
 * The pages of other runners that this computer renders. The browser engine places each page in
 * the panel of its tab. A page reaches the loopback ports of its runner through a tunnel, and it
 * ends with its tab, its window document, or the access to its runner.
 */
export const createDevicePreviews = (
  engine: Pick<ElectronBrowserEngine, "addPreview" | "closeTab">,
) => {
  const previews = new Map<string, DevicePreview>();

  const open = async (
    owner: WebContents,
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
    const preview: DevicePreview = { owner, lifetime, page: null };
    previews.set(tabId, preview);
    const send = (page: DevicePage | null) => {
      if (!owner.isDestroyed()) owner.send(ELECTRON_DEVICE_PREVIEW_EVENT_CHANNEL, { tabId, page });
    };
    const close = () => lifetime.abort();
    owner.once("destroyed", close);
    owner.once("did-navigate", close);
    lifetime.signal.addEventListener(
      "abort",
      () => {
        owner.off("destroyed", close);
        owner.off("did-navigate", close);
        previews.delete(tabId);
        if (preview.page && !preview.page.isDestroyed()) Effect.runSync(engine.closeTab(tabId));
        send(null);
      },
      { once: true },
    );
    try {
      const partition = "preview-" + crypto.randomUUID();
      await createPreviewSession(partition, await startPreviewProxy(connect, lifetime));
      lifetime.signal.throwIfAborted();
      const view = engine.addPreview({ tabId, workspaceId: input.workspaceId, partition });
      const page = electron.webContents.fromId(view.webContents.id);
      if (!page) throw new Error("The page closed before it could load.");
      preview.page = page;
      page.once("destroyed", close);
      page.setWindowOpenHandler(() => ({ action: "deny" }));
      page.on("will-navigate", (event, to) => {
        if (refusedBrowserPageScheme(to)) event.preventDefault();
      });
      followPage(page, { ...input, url }, send);
      // The tab shows a load error, which `did-fail-load` reports.
      page.loadURL(url).catch(() => undefined);
    } catch (cause) {
      close();
      throw new Error(
        "Cannot open the local preview on " +
          input.runnerName +
          ". Check the runner and dev server.",
        { cause },
      );
    }
  };

  const navigate = (page: WebContents, navigation: BrowserNavigation): void => {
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
    async run(owner: WebContents, forwards: Forwards, value: DevicePreviewCommand): Promise<void> {
      const command = devicePreviewCommandSchema.parse(value);
      if (command.type === "open") return open(owner, forwards, command.tabId, command.input);
      const preview = previews.get(command.tabId);
      if (command.type === "close") {
        if (preview?.owner === owner) preview.lifetime.abort();
        return;
      }
      if (!preview?.page || preview.owner !== owner)
        throw new Error("This page is closed. Open the link again.");
      navigate(preview.page, command.navigation);
    },
  };
};
