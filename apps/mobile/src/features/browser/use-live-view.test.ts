import "@openducktor/frontend-core/test-support/dom-environment";
import { expect, test } from "bun:test";
import { act, renderHook } from "@testing-library/react";
import { createTestHostConnection } from "@openducktor/frontend-core/test-support/test-client-connection";
import { createBrowserTabSummaryFixture } from "@openducktor/frontend-core/test-support/browser-tab-fixtures";
import { createBrowserViewStreams } from "@openducktor/frontend-core/test-support/browser-view-streams";
import type { BrowserViewServerMessage } from "@openducktor/contracts";
import type { PageCommand } from "@/rich-content/isolated-page/browser-messages";
import { useLiveView } from "./use-live-view";

function mountView(video?: Parameters<typeof useLiveView>[0]["video"]) {
  const { connectRunnerStream, streams, input } = createBrowserViewStreams();
  const commands: PageCommand[] = [];
  const clipboard: string[] = [];
  const notices: string[] = [];
  const tab = createBrowserTabSummaryFixture();
  const host = createTestHostConnection({
    connectRunnerStream,
    client: { browserTabSetViewport: async ({ viewport }) => ({ ...tab, viewport }) },
  });
  const options = {
    host,
    tab,
    video,
    reason: null,
    claim: true,
    copy(text: string) {
      clipboard.push(text);
    },
    notify(message: string) {
      notices.push(message);
    },
  };
  const { result, unmount, rerender } = renderHook(
    (props: { instanceId: string; screen: boolean }) => useLiveView({ ...options, ...props }),
    { initialProps: { instanceId: "first", screen: true } },
  );
  const send = (message: BrowserViewServerMessage) => streams.at(-1)!.send(message);
  const state = (editable: boolean) =>
    send({ type: "page_state", editable, acceptsInput: true, cursor: "text" });
  const firstPicture = async () => {
    result.current.handle.current = { post: (message) => commands.push(message), focus() {} };
    await act(async () => result.current.onReady());
    act(() => {
      streams.at(-1)!.admit();
      state(false);
      streams
        .at(-1)!
        .send({ type: "picture", pictureId: 1, width: 100, height: 100 }, new Uint8Array([255]));
    });
    expect(result.current.accepts).toBe(false);
    const picture = commands.pop();
    if (picture?.type !== "picture") throw new Error("Missing first picture");
    return { type: "picture_shown", pictureId: picture.pictureId } as const;
  };
  const ready = async () => {
    const shown = await firstPicture();
    await act(async () => result.current.onMessage(shown));
    expect(result.current.accepts).toBe(true);
  };
  const tap = async () => {
    await act(async () => result.current.onMessage({ type: "touch", action: "tap", x: 10, y: 15 }));
    const release = input.at(-1);
    if (release?.type !== "pointer" || release.action !== "up" || release.tapId === undefined)
      throw new Error("Missing tap ID on release");
    return release.tapId;
  };
  return {
    result,
    ready,
    firstPicture,
    streams,
    input,
    commands,
    clipboard,
    notices,
    state,
    send,
    tap,
    rerender: (instanceId: string, screen = true) => rerender({ instanceId, screen }),
    unmount,
  };
}

test("covering the tab pauses its stream but keeps the painted page for the return", async () => {
  const { result, ready, rerender, streams, unmount } = mountView();
  try {
    await ready();
    const key = result.current.pageKey;
    rerender("first", false);
    expect(result.current.session.current).toBeNull();
    rerender("first");
    expect(streams).toHaveLength(2);
    expect(result.current.pageKey).toBe(key);
    expect(result.current.hasPicture).toBe(true);
    expect(result.current.accepts).toBe(false);
    act(() => result.current.onRestart());
    expect(result.current.hasPicture).toBe(false);
  } finally {
    unmount();
  }
});

test("Fit panel waits for layout and only claims again on request after a stream failure", async () => {
  const { result, ready, streams, input, unmount } = mountView();
  try {
    await ready();
    result.current.setBounds({ width: 0, height: 0 });
    expect(input.some((message) => message.type === "page_area")).toBe(false);
    const size = { width: 390, height: 700 };
    await act(async () => result.current.setBounds(size));
    act(() => streams[0]!.end());
    expect(result.current.failure).toContain("ended");
    expect(result.current.accepts).toBe(false);
    act(() => result.current.retry());
    await ready();
    expect(result.current.failure).toBe("");
    await act(async () => result.current.setViewport(null));
    expect(input.filter((message) => message.type === "page_area")).toEqual([
      { type: "page_area", ...size, claim: true },
      { type: "page_area", ...size, claim: false },
      { type: "page_area", ...size, claim: true },
    ]);
  } finally {
    unmount();
  }
});

test("a fixed viewport selected before the view opens supersedes pending Fit panel requests", async () => {
  const { result, ready, input, unmount } = mountView();
  try {
    await result.current.setViewport(null);
    await result.current.setViewport({ width: 390, height: 844 });
    result.current.setBounds({ width: 700, height: 174 });
    await ready();
    expect(input.filter((message) => message.type === "page_area")).toEqual([
      { type: "page_area", width: 700, height: 174, claim: false },
    ]);
  } finally {
    unmount();
  }
});

test("a delayed WebView confirmation cannot enable input on a replacement runner", async () => {
  const { result, firstPicture, streams, rerender, unmount } = mountView();
  try {
    const previous = await firstPicture();
    rerender("second");
    expect(streams[0]!.signal.aborted).toBe(true);
    const current = await firstPicture();
    act(() => result.current.onMessage(previous));
    expect(result.current.accepts).toBe(false);
    act(() => result.current.onMessage(current));
    expect(result.current.accepts).toBe(true);
  } finally {
    unmount();
  }
});

for (const loss of ["background", "foreground"] as const) {
  test(`a ${loss} page loss waits for the replacement WebView before reconnecting`, async () => {
    const { result, ready, streams, commands, unmount } = mountView();
    try {
      await ready();
      const page = result.current;
      act(() => page.onMessage({ type: "focus", active: true }));
      act(() => {
        if (loss === "background") page.onRestart();
        else page.onFailure("The browser page stopped.");
      });
      expect(streams[0]!.signal.aborted).toBe(true);
      expect(result.current.typing).toBe(false);
      expect(result.current.accepts).toBe(false);
      if (loss === "foreground") {
        expect(result.current.pageFailure).toBe("The browser page stopped.");
        act(() => result.current.retry());
      }
      expect(result.current.pageFailure).toBeNull();
      expect(result.current.pageKey).not.toBe(page.pageKey);
      act(() => {
        page.onReady();
        result.current.keyboard(true);
      });
      expect(commands).toEqual([]);
      expect(streams).toHaveLength(1);
      await ready();
      expect(streams).toHaveLength(2);
    } finally {
      unmount();
    }
  });
}

test("only the latest local tap controls the keyboard across focus changes", async () => {
  const { ready, commands, state, send, tap, unmount } = mountView();
  try {
    await ready();
    const first = await tap();
    act(() => send({ type: "tap_result", tapId: first, editable: true }));
    const second = await tap();
    act(() => {
      state(false);
      state(true);
      state(true);
    });
    expect(commands).toEqual([{ type: "keyboard", open: true }]);
    act(() => send({ type: "tap_result", tapId: second, editable: true }));
    const superseded = await tap();
    const outside = await tap();
    act(() => {
      send({ type: "tap_result", tapId: superseded, editable: true });
      send({ type: "tap_result", tapId: outside, editable: false });
      state(true);
    });
    expect(commands).toEqual([
      { type: "keyboard", open: true },
      { type: "keyboard", open: true },
      { type: "keyboard", open: false },
    ]);
  } finally {
    unmount();
  }
});

test("a slow display draws only the newest waiting picture and confirms it", async () => {
  const { result, firstPicture, streams, input, commands, unmount } = mountView();
  try {
    const first = await firstPicture();
    const stream = streams[0]!;
    for (const pictureId of [2, 3, 4]) {
      stream.send(
        { type: "picture", pictureId, width: pictureId * 100, height: 600 },
        new Uint8Array([255]),
      );
    }
    expect(commands).toHaveLength(0);
    await act(async () => result.current.onMessage(first));
    expect(commands).toHaveLength(1);
    const last = commands[0];
    if (last?.type !== "picture") throw new Error("Missing final picture");
    expect(last.width).toBe(400);
    await act(async () =>
      result.current.onMessage({ type: "picture_shown", pictureId: last.pictureId }),
    );
    expect(input.filter((m) => m.type === "picture_shown")).toEqual([
      { type: "picture_shown", pictureId: 1 },
      { type: "picture_shown", pictureId: 4 },
    ]);
  } finally {
    unmount();
  }
});

test("deliver dependent video frames in order and ignore late native callbacks after reconnect", async () => {
  const ids: number[] = [];
  const offsets: number[] = [];
  const { result, streams, state, input, commands, rerender, unmount } = mountView({
    ready: true,
    layout(rect) {
      offsets.push(rect.left);
    },
    async decode(id) {
      ids.push(id);
    },
  });
  const start = () => {
    streams.at(-1)!.admit();
    state(false);
    for (const pictureId of [1, 2, 3])
      streams
        .at(-1)!
        .send(
          { type: "picture", codec: "vp8", pictureId, width: 412, height: 600 },
          Uint8Array.of(pictureId),
        );
  };
  try {
    result.current.handle.current = {
      post(message) {
        commands.push(message);
      },
      focus() {},
    };
    await act(async () => result.current.onReady());
    await act(async () => start());
    expect(input[0]).toEqual({ type: "video", codec: "vp8" });
    expect(ids).toEqual([1, 2, 3]);
    const beforePan = result.current;
    act(() => {
      for (const left of [-10, -20, -30])
        result.current.onMessage({ type: "layout", left, top: 0, width: 824, height: 1200 });
    });
    expect(offsets).toEqual([-10, -20, -30]);
    expect(result.current).toBe(beforePan);
    expect(commands).toEqual([{ type: "video", width: 412, height: 600 }]);
    await act(async () => result.current.onPicture(2));
    expect(input.at(-1)).toEqual({ type: "picture_shown", pictureId: 2 });
    rerender("second");
    await act(async () => start());
    act(() => result.current.onPicture(3));
    expect(result.current.accepts).toBe(false);
    await act(async () => result.current.onPicture(6));
    expect(result.current.accepts).toBe(true);
    expect(input.at(-1)).toEqual({ type: "picture_shown", pictureId: 3 });
  } finally {
    unmount();
  }
});

test("Copy preserves the clipboard on an empty selection and ignores stale replies", async () => {
  const { result, ready, send, clipboard, notices, unmount } = mountView();
  try {
    await ready();
    const copy = () => result.current.session.current!.send({ type: "copy", cut: false });
    copy();
    send({ type: "copied", requestId: 1, text: "Overview" });
    copy();
    send({ type: "copied", requestId: 1, text: "stale" });
    send({ type: "copied", requestId: 2, text: "" });
    expect(clipboard).toEqual(["Overview"]);
    expect(notices).toHaveLength(1);
    expect(notices[0]).toContain("drag");
  } finally {
    unmount();
  }
});
