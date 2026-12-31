import {
  BROWSER_TEXT_LIMIT,
  browserEngineNotReadyMessage,
  type BrowserEngineState,
  BROWSER_TEXT_LIMIT_MESSAGE,
  browserViewServerSchema,
  createBrowserViewReader,
  encodeBrowserViewFrame,
  encodeHostChannelFrame,
  encodeHostChannelBytesFrame,
  splitHostChannelFrame,
  streamSocketServerFrameSchema,
  STREAM_CHUNK_BYTES,
  type BrowserViewClientMessage,
  type BrowserViewServerMessage,
  type BrowserTabSummary,
  type RunnerSummary,
  REMOTE_BROWSER_CAPABILITY,
} from "@openducktor/contracts";
import { HostChannelRequestError } from "@openducktor/contracts/channel";
import type { HostConnection } from "../connection/host-connection";
import { errorMessage } from "../lib/errors";
import { createBrowserTabsStore } from "./browser-tabs-store";

export function browserUnavailable(host: HostConnection, runner: RunnerSummary): string | null {
  if (runner.status === "revoked")
    return `Access to ${runner.displayName} was revoked. Register the runner again.`;
  if (runner.status !== "online") return `Runner offline. Start ${runner.displayName} to continue.`;
  if (host.hasCapability && !host.hasCapability(REMOTE_BROWSER_CAPABILITY))
    return "Update the server to use live browser tabs.";
  if (!runner.capabilities.includes(REMOTE_BROWSER_CAPABILITY))
    return `Update ${runner.displayName} to use live browser tabs.`;
  return null;
}

export function livePageStatus(
  tab: BrowserTabSummary,
  engine: BrowserEngineState | null,
  blocked: string | null,
  issue: string | null,
  opening: boolean,
  runnerName: string,
): { message: string; retry: "start" | "reload" | "view" | null } | null {
  if (blocked) return { message: blocked, retry: null };
  if (tab.prompts.length) return null;
  if (!tab.live && engine) {
    const message = browserEngineNotReadyMessage(engine);
    if (message)
      return {
        message: runnerName + " · " + message,
        retry: engine.kind === "failed" ? "start" : null,
      };
  }
  const problem = tab.error?.message || issue;
  if (problem) {
    const retry = !tab.live ? "start" : tab.error ? "reload" : "view";
    return { message: runnerName + " · " + problem, retry };
  }
  if (!tab.live || opening) return { message: "Opening the page…", retry: null };
  return null;
}

export function runnerBrowserTabs(
  host: HostConnection,
  runnerId: string,
  own: boolean,
  frames: boolean,
) {
  return createBrowserTabsStore({
    shows: (tab) => tab.runnerId === runnerId && (tab.page === "host" || frames),
    readTabs: async () =>
      (await host.client.browserTabsList(runnerId)).tabs.filter((tab) => tab.runnerId === runnerId),
    readEngine: () => host.client.browserStateRead(runnerId),
    subscribe: (listener) =>
      host.subscribeBrowserTabEvents((event) => {
        if (
          !("type" in event) ||
          event.runnerId === runnerId ||
          (event.runnerId === undefined && own)
        )
          listener(event);
      }),
  });
}

type Picture = Extract<BrowserViewServerMessage, { type: "picture" }>;
export type BrowserViewInput =
  | Exclude<BrowserViewClientMessage, { type: "copy" }>
  | { type: "copy"; cut: boolean };
type Send = (message: BrowserViewInput) => void;

export type BrowserViewRenderer = {
  onPicture(
    picture: Picture,
    bytes: Uint8Array,
    frame: { signal: AbortSignal; shown(): void; fail(error: Error): void },
  ): void;
  onMessage(message: Exclude<BrowserViewServerMessage, Picture>, send: Send): void;
};

export function openBrowserView(
  host: HostConnection,
  tab: Pick<BrowserTabSummary, "runnerId" | "tabId">,
  listener: BrowserViewRenderer & {
    ready(): void;
    inputChanged(accepts: boolean): void;
    failed(reason: string): void;
  },
) {
  const controller = new AbortController();
  const { signal } = controller;
  const read = createBrowserViewReader(48 * 1024 * 1024);
  let socket: Awaited<ReturnType<NonNullable<HostConnection["connectRunnerStream"]>>> | undefined;
  let credit = 0;
  let connected = false;
  let permitted = false;
  let pictured = false;
  let drawing = false;
  let waiting: { message: Picture; body: Uint8Array } | null = null;
  let nextCopy = 0;
  let pendingCopy: { requestId: number; cut: boolean } | null = null;
  let queued = 0;
  let sending = false;
  const queue: Uint8Array[] = [];
  function close() {
    if (signal.aborted) return;
    controller.abort();
    socket?.close();
    pendingCopy = null;
    queue.length = 0;
    waiting = null;
  }
  function fail(error: Error) {
    if (signal.aborted) return;
    close();
    listener.failed(errorMessage(error));
  }
  async function flush() {
    if (sending || !socket) return;
    sending = true;
    while (credit && queue.length && !signal.aborted) {
      const first = queue[0]!;
      const size = Math.min(first.length, credit, STREAM_CHUNK_BYTES);
      credit -= size;
      queued -= size;
      if (size === first.length) queue.shift();
      else queue[0] = first.subarray(size);
      await socket.send(encodeHostChannelBytesFrame({ type: "data" }, first.subarray(0, size)));
    }
    sending = false;
  }
  function send(message: BrowserViewInput) {
    if (!connected || signal.aborted) return;
    if (
      !(permitted && pictured) &&
      message.type !== "video" &&
      message.type !== "picture_shown" &&
      message.type !== "page_area" &&
      !(message.type === "picker" && !message.enabled) &&
      message.type !== "anchors"
    )
      return;
    if ("text" in message && message.text && message.text.length > BROWSER_TEXT_LIMIT) {
      listener.onMessage(
        {
          type: "protocol_error",
          tabId: tab.tabId,
          failure: { code: "message_too_large", message: BROWSER_TEXT_LIMIT_MESSAGE },
        },
        send,
      );
      return;
    }
    // Only the latest local clipboard action may replace the device clipboard.
    let request: BrowserViewClientMessage;
    if (message.type === "copy") {
      pendingCopy = { requestId: ++nextCopy, cut: message.cut };
      request = { type: "copy", ...pendingCopy };
    } else request = message;
    const bytes = encodeBrowserViewFrame(request);
    queued += bytes.length;
    if (queued > 1024 * 1024) {
      fail(new Error("The connection cannot keep up with page input. Reopen this view."));
      return;
    }
    queue.push(bytes);
    void flush().catch(fail);
  }
  function receive(message: BrowserViewServerMessage, body: Uint8Array | null) {
    if (message.type !== "picture") {
      if (body) throw new Error();
      if (message.type === "page_state" && permitted !== message.acceptsInput) {
        permitted = message.acceptsInput;
        listener.inputChanged(permitted && pictured);
      }
      if (message.type === "copied") {
        if (pendingCopy?.requestId !== message.requestId || pendingCopy.cut !== !!message.cut)
          return;
        pendingCopy = null;
        if (!message.text) return;
      }
      listener.onMessage(message, send);
      return;
    }
    if (!body) throw new Error();
    if (message.codec === "vp8") waiting = null;
    else if (drawing) {
      waiting = { message, body };
      return;
    }
    drawing = !message.codec;
    listener.onPicture(message, body, {
      signal,
      fail,
      shown() {
        if (signal.aborted) return;
        if (!pictured) {
          pictured = true;
          listener.inputChanged(permitted);
        }
        send({ type: "picture_shown", pictureId: message.pictureId });
        drawing = false;
        if (waiting) {
          const next = waiting;
          waiting = null;
          receive(next.message, next.body);
        }
      },
    });
  }
  function onFrame(bytes: Uint8Array) {
    if (signal.aborted) return;
    try {
      const { header, body } = splitHostChannelFrame(bytes);
      const frame = streamSocketServerFrameSchema.parse(JSON.parse(header));
      switch (frame.type) {
        case "credit":
          credit += frame.bytes;
          if (!connected) {
            connected = true;
            listener.ready();
          }
          void flush().catch(fail);
          return;
        case "data":
          if (!body) throw new Error();
          for (const part of read(body)) {
            const message = browserViewServerSchema.parse(JSON.parse(part.header));
            receive(message, part.body);
          }
          return;
        case "failed":
          fail(new HostChannelRequestError(frame.error));
          return;
        case "end":
          fail(new Error("The runner ended this view."));
          return;
      }
    } catch {
      fail(new Error("Invalid browser view data. Update the server and runner."));
    }
  }
  async function start() {
    if (!host.connectRunnerStream) throw new Error("Update this client to use browser views.");
    socket = await host.connectRunnerStream(signal, onFrame, () =>
      fail(new Error("The browser connection closed.")),
    );
    if (signal.aborted) {
      socket.close();
      return;
    }
    await socket.send(
      encodeHostChannelFrame({
        type: "open",
        runnerId: tab.runnerId,
        resource: { purpose: "browser_view", tabId: tab.tabId, clientId: socket.clientId },
      }),
    );
  }
  void start().catch(fail);
  return {
    send,
    close,
    get ready() {
      return connected && !signal.aborted;
    },
  };
}
