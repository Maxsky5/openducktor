import { afterEach, expect, test } from "bun:test";
import { EventEmitter, once } from "node:events";
import { connect, type Socket } from "node:net";
import { PassThrough } from "node:stream";
import type { DevicePageEvent, PortForwardInput } from "@openducktor/contracts";
import { Effect } from "effect";
import type { DevicePreviewCommand } from "../../shared/electron-bridge-contract";
import { createDevicePreviews, type PreviewWindow } from "./device-preview";
import {
  createEngineHarness,
  FakeGuest,
  TAB_ID,
  WORKSPACE_ID,
} from "./electron-browser-engine.test-support";

const INPUT: PortForwardInput = {
  serverId: "local",
  workspaceId: WORKSPACE_ID,
  runnerId: "22222222-2222-4222-8222-222222222222",
  runnerName: "vps",
  url: "http://localhost:3000/",
};

/** The OpenDucktor window that shows the tabs. */
class FakeWindow extends EventEmitter implements PreviewWindow {
  readonly sent: DevicePageEvent[] = [];
  isDestroyed(): boolean {
    return false;
  }
  send(_channel: string, event: DevicePageEvent): void {
    this.sent.push(event);
  }
}

/** The page calls `window.open`. */
const openWindow = (page: FakeGuest, url: string) =>
  page.windowOpenHandler?.({ url, disposition: "foreground-tab" });

const cleanups: Array<() => void> = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
});

const createHarness = (prepare: () => Promise<void> = async () => {}) => {
  const pages = new Map<string, { page: FakeGuest; partition: string }>();
  const window = new FakeWindow();
  const proxyPorts: number[] = [];
  const connections: { port: number; stream: PassThrough }[] = [];
  const session = createEngineHarness().workspaceSession;
  let access: AbortController | null = null;
  const previews = createDevicePreviews(
    {
      addPreview: ({ tabId, partition }) => {
        const page = new FakeGuest(pages.size, session);
        pages.set(tabId, { page, partition });
        return page;
      },
      closeTab: (tabId) => Effect.sync(() => pages.get(tabId)?.page.destroy()),
    },
    {
      preview: (_input, lifetime) => {
        access = lifetime;
        return ({ port }) => {
          // The runner side of the tunnel sends each byte back.
          const stream = new PassThrough();
          connections.push({ port, stream });
          return stream;
        };
      },
    },
    async (_partition, port) => {
      proxyPorts.push(port);
      await prepare();
    },
  );
  cleanups.push(() => access?.abort());
  const run = (command: DevicePreviewCommand, sender = window) => previews.run(sender, command);
  return {
    window,
    pages,
    proxyPorts,
    connections,
    run,
    open: () => run({ type: "open", tabId: TAB_ID, input: INPUT }),
    revokeRunner: () => access?.abort(),
    livePages: () => [...pages.values()].filter(({ page }) => !page.destroyed).length,
  };
};

/** Connects to a loopback port of the runner, as the browser session does. */
const connectThroughProxy = async (proxyPort: number): Promise<Socket> => {
  const socket = connect(proxyPort, "127.0.0.1");
  cleanups.push(() => socket.destroy());
  await once(socket, "connect");
  socket.write(Uint8Array.of(5, 1, 0));
  await once(socket, "data");
  socket.write(Uint8Array.of(5, 1, 0, 1, 127, 0, 0, 1, 3000 >> 8, 3000 & 255));
  await once(socket, "data");
  return socket;
};

const proxyRefuses = async (proxyPort: number): Promise<boolean> => {
  const socket = connect(proxyPort, "127.0.0.1");
  return new Promise((resolve) => {
    socket.once("error", () => resolve(true));
    socket.once("connect", () => {
      socket.destroy();
      resolve(false);
    });
  });
};

test("a page reaches the port of its runner, and the close of its tab ends the tunnel", async () => {
  const { open, run, proxyPorts, connections, pages, window } = createHarness();
  await open();
  expect(pages.get(TAB_ID)?.page.loaded).toEqual([INPUT.url]);
  const socket = await connectThroughProxy(proxyPorts[0]!);
  socket.write("hello");
  expect(String((await once(socket, "data"))[0])).toBe("hello");
  expect(connections[0]?.port).toBe(3000);

  // Another window cannot end the page.
  await run({ type: "close", tabId: TAB_ID }, new FakeWindow());
  expect(pages.get(TAB_ID)?.page.destroyed).toBe(false);

  const closed = once(socket, "close");
  await run({ type: "close", tabId: TAB_ID });
  await closed;
  expect(pages.get(TAB_ID)?.page.destroyed).toBe(true);
  expect(connections[0]?.stream.destroyed).toBe(true);
  expect(window.sent.at(-1)).toEqual({ tabId: TAB_ID, page: null });
  expect(await proxyRefuses(proxyPorts[0]!)).toBe(true);
});

test("a page that another page opens shares its session, and the last page ends the tunnel", async () => {
  const { open, run, proxyPorts, pages, window, livePages } = createHarness();
  await open();
  const opener = pages.get(TAB_ID)!;
  expect(openWindow(opener.page, "http://0.0.0.0:3000/next")).toEqual({ action: "deny" });
  openWindow(opener.page, "file:///etc/passwd");
  expect(pages.size).toBe(2);
  const [popupId, popup] = [...pages].at(-1)!;
  expect(popup.partition).toBe(opener.partition);
  expect(popup.page.loaded).toEqual(["http://127.0.0.1:3000/next"]);
  expect(window.sent.find(({ tabId }) => tabId === popupId)?.openerTabId).toBe(TAB_ID);

  await run({ type: "close", tabId: TAB_ID });
  expect(livePages()).toBe(1);
  expect(await proxyRefuses(proxyPorts[0]!)).toBe(false);
  // The page closes itself, such as after a sign-in.
  popup.page.destroy();
  expect(await proxyRefuses(proxyPorts[0]!)).toBe(true);
});

test.each([
  { name: "the window loads a new document", end: "did-navigate" },
  { name: "the window closes", end: "destroyed" },
  { name: "the runner loses access", end: "revoke" },
])("all pages and the tunnel end when $name", async ({ end }) => {
  const { open, proxyPorts, pages, window, livePages, revokeRunner } = createHarness();
  await open();
  openWindow(pages.get(TAB_ID)!.page, "http://localhost:3000/next");
  expect(livePages()).toBe(2);
  if (end === "revoke") revokeRunner();
  else window.emit(end);
  expect(livePages()).toBe(0);
  expect(await proxyRefuses(proxyPorts[0]!)).toBe(true);
  expect(window.listenerCount("did-navigate") + window.listenerCount("destroyed")).toBe(0);
});

test("a tab that closes while its tunnel starts never gets a page", async () => {
  const ready = Promise.withResolvers<void>();
  const started = Promise.withResolvers<void>();
  const { open, run, proxyPorts, pages } = createHarness(() => {
    started.resolve();
    return ready.promise;
  });
  const opened = open();
  opened.catch(() => undefined);
  await started.promise;
  await run({ type: "close", tabId: TAB_ID });
  ready.resolve();
  await expect(opened).rejects.toThrow("vps");
  expect(pages.size).toBe(0);
  expect(await proxyRefuses(proxyPorts[0]!)).toBe(true);
});

test("a page reports each change of its state once", async () => {
  const { open, pages, window } = createHarness();
  await open();
  const { page } = pages.get(TAB_ID)!;
  page.title = "Dev app";
  page.emit("did-start-loading");
  page.emit("did-start-navigation", { isMainFrame: false, isSameDocument: false });
  page.emit("page-title-updated");
  expect(window.sent.map((event) => event.page?.title)).toEqual(["Dev app"]);
});
