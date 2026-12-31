import { z } from "zod";
import { once } from "node:events";
import { createServer, type Socket } from "node:net";
import electron, { type WebContents } from "electron";
import { portForwardInputSchema, type PortForwardInput } from "@openducktor/contracts";
import { loopbackLink } from "@openducktor/frontend-core/browser/browser-links";
import {
  previewDestination,
  previewConnected,
} from "@openducktor/frontend-core/browser/preview-tunnel";
import type { ElectronHostChannelServer } from "../electron-host-channel-server";
import { HARDENED_GUEST_PREFERENCES, refusedBrowserPageScheme } from "./electron-browser-policy";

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

export async function openDevicePreview(
  owner: WebContents,
  forwards: Forwards,
  value: PortForwardInput,
) {
  const input = portForwardInputSchema.parse(value);
  const url = loopbackLink(input.url);
  if (!url || new URL(url).username || new URL(url).password)
    throw new Error("Use a loopback web address.");
  const lifetime = new AbortController();
  const connect = forwards.preview(input, lifetime);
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
  const close = () => lifetime.abort();
  owner.once("destroyed", close);
  lifetime.signal.addEventListener(
    "abort",
    () => {
      owner.off("destroyed", close);
      proxy.close();
      for (const socket of sockets) socket.destroy();
    },
    { once: true },
  );
  try {
    proxy.listen(0, "127.0.0.1");
    await once(proxy, "listening", { signal: lifetime.signal });
    const address = z.object({ port: z.number() }).parse(proxy.address());
    const session = electron.session.fromPartition("preview-" + crypto.randomUUID());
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
      proxyRules: "socks5://127.0.0.1:" + address.port,
      proxyBypassRules: "*,<-loopback>",
    });
    lifetime.signal.throwIfAborted();
    const window = new electron.BrowserWindow({
      width: 1152,
      height: 820,
      show: false,
      webPreferences: { ...HARDENED_GUEST_PREFERENCES, session },
    });
    lifetime.signal.addEventListener(
      "abort",
      () => {
        if (!window.isDestroyed()) window.destroy();
      },
      { once: true },
    );
    window.once("closed", close);
    const page = window.webContents;
    page.setWindowOpenHandler(() => ({ action: "deny" }));
    page.on("will-navigate", (event, to) => {
      if (refusedBrowserPageScheme(to)) event.preventDefault();
    });
    page.on("before-input-event", (event, key) => {
      if (key.type !== "keyDown" || !(key.meta || key.control)) return;
      switch (key.key.toLowerCase()) {
        case "[":
          page.navigationHistory.goBack();
          break;
        case "]":
          page.navigationHistory.goForward();
          break;
        case "r":
          page.reload();
          break;
        default:
          return;
      }
      event.preventDefault();
    });
    await page.loadURL(url);
    page.on("did-fail-load", (_event, _code, description, _url, mainFrame) => {
      if (!mainFrame || description === "ERR_ABORTED" || lifetime.signal.aborted) return;
      void electron.dialog
        .showMessageBox(window, {
          type: "error",
          message: "Cannot load the preview on " + input.runnerName + ".",
          detail: "Check the address, runner and dev server, then reload the page.",
          buttons: ["Reload", "Close"],
          cancelId: 1,
          signal: lifetime.signal,
        })
        .then(({ response }) => {
          if (lifetime.signal.aborted) return;
          if (response === 0) page.reload();
          else close();
        })
        .catch((cause: unknown) => {
          console.error("Could not show the preview error.", cause);
          close();
        });
    });
    window.show();
  } catch (cause) {
    close();
    throw new Error(
      "Cannot open the local preview on " + input.runnerName + ". Check the runner and dev server.",
      { cause },
    );
  }
}
