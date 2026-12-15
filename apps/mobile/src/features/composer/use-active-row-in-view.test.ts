import "@openducktor/frontend-core/test-support/dom-environment";
import { describe, expect, mock, test } from "bun:test";
import { act, renderHook } from "@testing-library/react";
import type { LayoutChangeEvent, NativeScrollEvent, NativeSyntheticEvent } from "react-native";
import { useActiveRowInView } from "./use-active-row-in-view";

const ROW_HEIGHT = 48;
const nextFrame = () => new Promise<number>((resolve) => requestAnimationFrame(resolve));

const listLayout = (height: number) =>
  // SAFETY: the hook reads only `nativeEvent.layout.height` of a layout event.
  ({ nativeEvent: { layout: { x: 0, y: 0, width: 300, height } } }) as LayoutChangeEvent;

const renderList = (activeIndex: number | null) => {
  const scrollTo = mock((_options: { y: number; animated: boolean }) => {});
  const view = renderHook(({ index, query }) => useActiveRowInView(index, query), {
    initialProps: { index: activeIndex, query: "" },
  });
  // SAFETY: the hook calls only `scrollTo` of the scroll view.
  view.result.current.scrollRef.current = { scrollTo } as never;
  return { view, scrollTo };
};

describe("useActiveRowInView", () => {
  test("starts a standalone search error at the top after the last match disappears", async () => {
    const { view, scrollTo } = renderList(0);
    act(() => {
      view.result.current.onListLayout(listLayout(190));
      view.result.current.onRowLayout(0, { top: 78, height: 50 });
    });
    await nextFrame();
    view.rerender({ index: null, query: "unknown" });
    act(() => view.result.current.onListLayout(listLayout(44)));
    await nextFrame();
    expect(scrollTo).toHaveBeenLastCalledWith({ y: 0, animated: false });

    scrollTo.mockClear();
    view.rerender({ index: 0, query: "" });
    expect(scrollTo).not.toHaveBeenCalled();
  });

  test("returns from the error to the same selection when the user types", async () => {
    const { view, scrollTo } = renderList(0);
    act(() => {
      view.result.current.onListLayout(listLayout(48));
      view.result.current.onRowLayout(0, { top: 0, height: 48 });
    });
    await nextFrame();
    // SAFETY: the hook reads only the vertical scroll offset.
    const scroll = {
      nativeEvent: { contentOffset: { y: 96 } },
    } as NativeSyntheticEvent<NativeScrollEvent>;
    act(() => view.result.current.onScroll(scroll));
    expect(scrollTo).not.toHaveBeenCalled();
    view.rerender({ index: 0, query: "haiku" });
    expect(scrollTo).toHaveBeenLastCalledWith({ y: 0, animated: false });
  });

  test("scrolls once with the final row positions when a notice arrives with the matches", async () => {
    const { view, scrollTo } = renderList(0);
    act(() => {
      view.result.current.onListLayout(listLayout(48));
      view.result.current.onRowLayout(0, { top: 0, height: 48 });
      view.result.current.onRowLayout(0, { top: 98, height: 48 });
    });
    expect(scrollTo).not.toHaveBeenCalled();
    await nextFrame();
    expect(scrollTo).toHaveBeenCalledTimes(1);
    expect(scrollTo).toHaveBeenCalledWith({ y: 98, animated: false });
  });

  test("keeps a notice intact or starts at the first match", async () => {
    const { view, scrollTo } = renderList(0);
    act(() => view.result.current.onListLayout(listLayout(190)));
    act(() => view.result.current.onRowLayout(0, { top: 100, height: 75 }));
    await nextFrame();
    expect(scrollTo).not.toHaveBeenCalled();

    act(() => view.result.current.onListLayout(listLayout(120)));
    await nextFrame();
    expect(scrollTo).toHaveBeenLastCalledWith({ y: 100, animated: false });

    act(() => view.result.current.onListLayout(listLayout(190)));
    await nextFrame();
    expect(scrollTo).toHaveBeenLastCalledWith({ y: 0, animated: false });
  });

  test("scrolls to the highlighted row when its place arrives after the move", async () => {
    const { view, scrollTo } = renderList(0);
    act(() => view.result.current.onListLayout(listLayout(256)));
    view.rerender({ index: 19, query: "" });
    await nextFrame();
    expect(scrollTo).not.toHaveBeenCalled();

    act(() => view.result.current.onRowLayout(19, { top: 19 * ROW_HEIGHT, height: ROW_HEIGHT }));
    await nextFrame();

    expect(scrollTo).toHaveBeenCalledWith({ y: 20 * ROW_HEIGHT - 256, animated: false });
  });

  test("scrolls again when the list gets smaller and hides the highlighted row", async () => {
    const { view, scrollTo } = renderList(4);
    act(() => view.result.current.onListLayout(listLayout(256)));
    act(() => view.result.current.onRowLayout(4, { top: 4 * ROW_HEIGHT, height: ROW_HEIGHT }));
    await nextFrame();
    expect(scrollTo).not.toHaveBeenCalled();

    act(() => view.result.current.onListLayout(listLayout(120)));
    await nextFrame();

    expect(scrollTo).toHaveBeenCalledWith({ y: 5 * ROW_HEIGHT - 120, animated: false });
  });

  test("does not scroll for another row that gets its place", async () => {
    const { view, scrollTo } = renderList(0);
    act(() => view.result.current.onListLayout(listLayout(256)));
    act(() => view.result.current.onRowLayout(19, { top: 19 * ROW_HEIGHT, height: ROW_HEIGHT }));
    await nextFrame();
    expect(scrollTo).not.toHaveBeenCalled();
  });
});
