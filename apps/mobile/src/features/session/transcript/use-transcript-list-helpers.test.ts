import "@openducktor/frontend-core/test-support/dom-environment";
import { describe, expect, jest, test } from "bun:test";
import type { FlashListRef } from "@shopify/flash-list";
import type { SessionHistoryPaginationState } from "@openducktor/frontend-core/types/agent-orchestrator";
import { act, renderHook } from "@testing-library/react";
import type { TranscriptListItem } from "./transcript-list-items";
import { useTranscriptAutoPagination, useTranscriptSlotPrep } from "./use-transcript-list-helpers";

const PAGE: SessionHistoryPaginationState = {
  hasEarlier: true,
  nextBeforeMessageId: "cursor-1",
  loadingEarlier: false,
  earlierError: null,
};

const placeAt = (fromTop: number, viewportHeight = 700) => ({
  fromTop,
  fromBottom: 5000,
  viewportHeight,
});

type TestList = Pick<
  FlashListRef<TranscriptListItem>,
  "getLayout" | "getAbsoluteLastScrollOffset" | "getChildContainerDimensions" | "getWindowSize"
>;

/** A list at rest at its latest message, with `height` of content on a 700-point screen. */
const listOf = (height: number) => {
  const list: TestList = {
    getLayout: () => ({ x: 0, y: 0, width: 400, height: 100 }),
    getAbsoluteLastScrollOffset: () => 0,
    getChildContainerDimensions: () => ({ width: 400, height }),
    getWindowSize: () => ({ width: 400, height: 700 }),
  };
  // SAFETY: `readListPlace`, the only reader of the list here, calls the members of `TestList` only.
  return list as FlashListRef<TranscriptListItem>;
};

const renderPagination = (
  initial: Partial<{
    historyPagination: SessionHistoryPaginationState;
    rowsLength: number;
    isModelPending: boolean;
    settled: boolean;
  }> = {},
  latestList: FlashListRef<TranscriptListItem> | null = null,
) => {
  let loads = 0;
  const onLoadEarlier = () => {
    loads += 1;
  };
  const shownSlotRef = { current: "latestA" as const };
  const listRefs = {
    latestA: { current: latestList },
    latestB: { current: null },
    firstA: { current: null },
    firstB: { current: null },
  };
  const base = { historyPagination: PAGE, rowsLength: 100, isModelPending: false, settled: true };
  const hook = renderHook(
    (props: typeof base) =>
      useTranscriptAutoPagination({ ...props, onLoadEarlier, shownSlotRef, listRefs }),
    { initialProps: { ...base, ...initial } },
  );
  return { hook, base, loads: () => loads };
};

describe("useTranscriptAutoPagination", () => {
  test("loads the next page two screens before the top", () => {
    const { hook, loads } = renderPagination();
    hook.result.current.maybeLoadEarlier("latestA", placeAt(1500));
    expect(loads()).toBe(0);
    hook.result.current.maybeLoadEarlier("latestA", placeAt(1399));
    expect(loads()).toBe(1);
  });

  test("keeps a minimum distance on a low screen", () => {
    const { hook, loads } = renderPagination();
    hook.result.current.maybeLoadEarlier("latestA", placeAt(1100, 300));
    expect(loads()).toBe(1);
  });

  test("waits for the rows of the last page and for the first layout", () => {
    const { hook, base, loads } = renderPagination({ isModelPending: true });
    hook.result.current.maybeLoadEarlier("latestA", placeAt(0));
    hook.rerender({ ...base, rowsLength: 0 });
    hook.result.current.maybeLoadEarlier("latestA", placeAt(0));
    hook.rerender(base);
    hook.result.current.maybeLoadEarlier("latestA", placeAt(0, 0));
    expect(loads()).toBe(0);
    hook.result.current.maybeLoadEarlier("latestA", placeAt(0));
    expect(loads()).toBe(1);
  });

  test("does not load from the list of the first rows, during a load, or after a failure", () => {
    const { hook, base, loads } = renderPagination();
    hook.result.current.maybeLoadEarlier("firstA", placeAt(0));
    for (const change of [
      { loadingEarlier: true },
      { hasEarlier: false },
      { earlierError: "The host did not answer." },
    ]) {
      hook.rerender({ ...base, historyPagination: { ...PAGE, ...change } });
      hook.result.current.maybeLoadEarlier("latestA", placeAt(0));
    }
    expect(loads()).toBe(0);
  });
});

describe("useTranscriptAutoPagination after a page", () => {
  test("waits for the end of the opening slide, then loads", () => {
    const { hook, base, loads } = renderPagination({ settled: false }, listOf(1500));
    hook.result.current.maybeLoadEarlier("latestA", placeAt(0));
    expect(loads()).toBe(0);
    hook.rerender(base);
    expect(loads()).toBe(1);
  });

  test("loads again when the page leaves the height of the list unchanged", () => {
    const { hook, base, loads } = renderPagination({}, listOf(1500));
    expect(loads()).toBe(1);

    hook.rerender({ ...base, historyPagination: { ...PAGE, loadingEarlier: true } });
    expect(loads()).toBe(1);
    hook.rerender({
      ...base,
      historyPagination: { ...PAGE, nextBeforeMessageId: "cursor-2" },
    });
    expect(loads()).toBe(2);

    // The same page again, such as after a streamed message, does not load.
    hook.rerender({
      ...base,
      rowsLength: 101,
      historyPagination: { ...PAGE, nextBeforeMessageId: "cursor-2" },
    });
    expect(loads()).toBe(2);
  });

  test("stops once the top is far away", () => {
    const { hook, base, loads } = renderPagination({}, listOf(9000));
    hook.rerender({
      ...base,
      historyPagination: { ...PAGE, nextBeforeMessageId: "cursor-2" },
    });
    expect(loads()).toBe(0);
  });
});

describe("useTranscriptSlotPrep", () => {
  test("mounts the lists that wait only after the scroll rests", () => {
    jest.useFakeTimers();
    try {
      const { result } = renderHook(() => useTranscriptSlotPrep());
      // A fling reports a place in each frame.
      for (let elapsed = 0; elapsed < 1000; elapsed += 100) {
        act(() => {
          result.current.prepareAtRest(["latestB", "firstA"]);
          jest.advanceTimersByTime(100);
        });
      }
      expect([...result.current.ready]).toEqual(["latestA"]);
      act(() => {
        jest.advanceTimersByTime(200);
      });
      expect([...result.current.ready]).toEqual(["latestA", "latestB", "firstA"]);
    } finally {
      jest.useRealTimers();
    }
  });

  test("a scroll event near the start cancels the lists of the event before it", () => {
    jest.useFakeTimers();
    try {
      const { result } = renderHook(() => useTranscriptSlotPrep());
      act(() => {
        result.current.prepareAtRest(["latestB", "firstA"]);
        jest.advanceTimersByTime(150);
        result.current.prepareAtRest([]);
        jest.advanceTimersByTime(1000);
      });
      expect([...result.current.ready]).toEqual(["latestA"]);
    } finally {
      jest.useRealTimers();
    }
  });
});
