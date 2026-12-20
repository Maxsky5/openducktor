import "@openducktor/frontend-core/test-support/dom-environment";
import { describe, expect, test } from "bun:test";
import { act, renderHook } from "@testing-library/react";
import type { ComposerSuggestion, ComposerTrigger } from "./composer-segments";
import { useDismissibleTrigger, useSuggestionKeys } from "./use-suggestion-keys";

const trigger = (query: string, rangeStart = 4): ComposerTrigger => ({
  kind: "pull_request",
  textSegmentId: "t0",
  query,
  rangeStart,
  rangeEnd: rangeStart + 1 + query.length,
});

const suggestion = (number: number): ComposerSuggestion => ({
  kind: "pull_request",
  id: `pull-request:${number}`,
  pullRequest: {
    number,
    title: `Fix ${number}`,
    url: `https://github.com/acme/app/pull/${number}`,
    state: "open",
  },
});

const key = (name: "up" | "down" | "tab" | "escape") => ({ nativeEvent: { key: name } });

describe("useDismissibleTrigger", () => {
  test("keeps the # text closed after Escape while the caret stays in it", () => {
    const { result, rerender } = renderHook<
      ReturnType<typeof useDismissibleTrigger>,
      { current: ComposerTrigger | null }
    >(({ current }) => useDismissibleTrigger(current), {
      initialProps: { current: trigger("") },
    });
    act(() => result.current.dismiss());
    expect(result.current.trigger).toBeNull();

    rerender({ current: trigger("4") });
    expect(result.current.trigger).toBeNull();

    rerender({ current: null });
    rerender({ current: trigger("") });
    expect(result.current.trigger).toEqual(trigger(""));
  });

  test("opens a new # at another place", () => {
    const { result, rerender } = renderHook(({ current }) => useDismissibleTrigger(current), {
      initialProps: { current: trigger("") },
    });
    act(() => result.current.dismiss());
    rerender({ current: trigger("", 10) });
    expect(result.current.trigger).toEqual(trigger("", 10));
  });
});

describe("useSuggestionKeys", () => {
  const items = [suggestion(42), suggestion(41), suggestion(40)];

  test("moves the highlight with the arrows and inserts it with Tab", () => {
    const picked: ComposerSuggestion[] = [];
    let dismissed = 0;
    const { result } = renderHook(() =>
      useSuggestionKeys({
        items,
        pick: (item) => picked.push(item),
        dismiss: () => dismissed++,
      }),
    );

    act(() => result.current.onHardwareNavigation(key("down")));
    act(() => result.current.onHardwareNavigation(key("down")));
    expect(result.current.activeIndex).toBe(2);
    act(() => result.current.onHardwareNavigation(key("down")));
    expect(result.current.activeIndex).toBe(0);
    act(() => result.current.onHardwareNavigation(key("up")));
    expect(result.current.activeIndex).toBe(2);

    act(() => result.current.onHardwareNavigation(key("tab")));
    expect(picked).toEqual([suggestion(40)]);
    act(() => result.current.onHardwareNavigation(key("escape")));
    expect(dismissed).toBe(1);
  });

  test("keeps the selection when a catalog refresh rebuilds the rows", () => {
    const picked: ComposerSuggestion[] = [];
    const { result, rerender } = renderHook(
      ({ ids }) =>
        useSuggestionKeys({
          items: ids.map(suggestion),
          pick: (item) => picked.push(item),
          dismiss: () => {},
        }),
      { initialProps: { ids: [42, 41] } },
    );
    act(() => result.current.onHardwareNavigation(key("down")));
    expect(result.current.activeIndex).toBe(1);
    rerender({ ids: [43, 42, 41] });
    expect(result.current.activeIndex).toBe(2);
    act(() => result.current.onHardwareNavigation(key("tab")));
    expect(picked).toEqual([suggestion(41)]);
  });

  test("clears the selection when a row disappears or the list closes", () => {
    const { result, rerender } = renderHook(
      ({ rows }) => useSuggestionKeys({ items: rows, pick: () => {}, dismiss: () => {} }),
      { initialProps: { rows: items } },
    );
    act(() => result.current.onHardwareNavigation(key("down")));
    expect(result.current.activeIndex).toBe(1);

    rerender({ rows: [suggestion(7), suggestion(6)] });
    expect(result.current.activeIndex).toBe(0);
    act(() => result.current.onHardwareNavigation(key("down")));
    rerender({ rows: [] });
    expect(result.current.activeIndex).toBe(0);
    rerender({ rows: [suggestion(7), suggestion(6)] });
    expect(result.current.activeIndex).toBe(0);
  });

  test("inserts nothing with Tab when the list has no row", () => {
    const picked: ComposerSuggestion[] = [];
    const { result } = renderHook(() =>
      useSuggestionKeys({ items: [], pick: (item) => picked.push(item), dismiss: () => {} }),
    );
    act(() => result.current.onHardwareNavigation(key("tab")));
    expect(picked).toEqual([]);
  });
});
