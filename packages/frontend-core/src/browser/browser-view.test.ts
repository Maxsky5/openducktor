import { expect, test } from "bun:test";
import { createBrowserViewStreams } from "../test-support/browser-view-streams";
import { createTestHostConnection } from "../test-support/test-client-connection";
import { createBrowserTabSummaryFixture } from "../test-support/browser-tab-fixtures";
import type { BrowserTabEventListener } from "../connection/host-connection";
import { livePageStatus, openBrowserView, runnerBrowserTabs } from "./browser-view";

test("equal tab IDs on different runners have independent lifetimes and frame tabs stay local", async () => {
  const first = createBrowserTabSummaryFixture();
  const second = { ...first, runnerId: crypto.randomUUID() };
  const listeners = new Set<BrowserTabEventListener>();
  const host = createTestHostConnection({
    client: {
      browserTabsList: async () => ({
        tabs: [
          first,
          second,
          createBrowserTabSummaryFixture({ tabId: crypto.randomUUID(), page: "frame" }),
        ],
      }),
      browserStateRead: async () => ({ kind: "ready", engine: "chrome_for_testing" }),
    },
    subscribeBrowserTabEvents: async (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  });
  const a = runnerBrowserTabs(host, first.runnerId, false, false);
  const b = runnerBrowserTabs(host, second.runnerId, false, false);
  await Promise.all([a.start(), b.start()]);
  expect([...a.getSnapshot().tabs.values()]).toEqual([first]);
  for (const listener of listeners)
    listener({
      type: "tab_closed",
      runnerId: first.runnerId,
      tabId: first.tabId,
      owner: first.owner,
    });
  expect(a.getSnapshot().tabs.size).toBe(0);
  b.stop();
  expect([...b.getSnapshot().tabs.values()]).toEqual([second]);
  a.stop();
});

test("a view discards input before admission, during a prompt and after it closes", async () => {
  const { connectRunnerStream, streams, input } = createBrowserViewStreams();
  const host = createTestHostConnection({ connectRunnerStream });
  const errors: string[] = [];
  const view = openBrowserView(host, createBrowserTabSummaryFixture(), {
    ready() {},
    inputChanged() {},
    onPicture(_picture, _body, frame) {
      frame.shown();
    },
    onMessage(message) {
      if (message.type === "protocol_error") errors.push(message.failure.code);
    },
    failed(message) {
      throw new Error(message);
    },
  });
  const type = (text: string) => view.send({ type: "insert_text", text });
  const stream = streams[0]!;
  const page = (acceptsInput: boolean) =>
    stream.send({ type: "page_state", acceptsInput, cursor: "text", editable: true });
  type("before");
  await stream.opened;
  stream.admit();
  page(true);
  type("before the first picture");
  stream.send({ type: "picture", pictureId: 1, width: 800, height: 600 }, new Uint8Array([255]));
  await Promise.resolve();
  page(false);
  type("blocked");
  view.send({ type: "picker", enabled: true });
  view.send({ type: "picker", enabled: false });
  await Promise.resolve();
  page(true);
  type("x".repeat(65_537));
  expect(errors).toEqual(["message_too_large"]);
  type("allowed");
  view.close();
  type("after");
  expect(input).toEqual([
    { type: "picture_shown", pictureId: 1 },
    { type: "picker", enabled: false },
    { type: "insert_text", text: "allowed" },
  ]);
});

test("clipboard replies need a matching, unused Copy or Cut request on this view", async () => {
  const { connectRunnerStream, streams, input } = createBrowserViewStreams();
  const copied: string[] = [];
  const failures: string[] = [];
  const view = openBrowserView(
    createTestHostConnection({ connectRunnerStream }),
    createBrowserTabSummaryFixture(),
    {
      ready() {},
      inputChanged() {},
      onPicture(_picture, _body, frame) {
        frame.shown();
      },
      onMessage(message) {
        if (message.type === "copied") copied.push(message.text);
      },
      failed(message) {
        failures.push(message);
      },
    },
  );
  const stream = streams[0]!;
  await stream.opened;
  stream.admit();
  stream.send({ type: "page_state", acceptsInput: true, cursor: "text", editable: true });
  stream.send({ type: "picture", pictureId: 1, width: 800, height: 600 }, new Uint8Array([255]));
  const reply = (requestId: number, text: string, cut?: true) =>
    stream.send({ type: "copied", requestId, text, ...(cut && { cut }) });
  reply(1, "unsolicited");
  view.send({ type: "copy", cut: false });
  await Promise.resolve();
  expect(input.at(-1)).toEqual({ type: "copy", cut: false, requestId: 1 });
  reply(1, "wrong operation", true);
  reply(2, "wrong id");
  reply(1, "selected");
  reply(1, "duplicate");
  view.send({ type: "copy", cut: true });
  reply(1, "old");
  reply(2, "cut", true);
  view.send({ type: "copy", cut: false });
  stream.fail({ kind: "host", response: { message: "Chrome stopped unexpectedly." } });
  reply(3, "late");
  expect(copied).toEqual(["selected", "cut"]);
  expect(failures).toEqual(["Chrome stopped unexpectedly."]);
});

test("live view status offers only actions that can recover the page", () => {
  const live = createBrowserTabSummaryFixture();
  const stopped = { ...live, live: false };
  const downloading = {
    kind: "downloading",
    version: "1",
    receivedBytes: 1,
    totalBytes: 2,
  } as const;
  const failed = {
    kind: "failed" as const,
    reason: "Start failed",
    missingLibraries: [],
    canRetryDownload: true,
  };
  expect(livePageStatus(stopped, downloading, null, "Old error", true, "VPS")?.retry).toBeNull();
  expect(livePageStatus(live, null, "Access revoked", "Lost", false, "VPS")?.retry).toBeNull();
  expect(livePageStatus(stopped, failed, null, null, true, "VPS")?.retry).toBe("start");
  expect(livePageStatus(live, null, null, "Lost stream", false, "VPS")?.retry).toBe("view");
});
