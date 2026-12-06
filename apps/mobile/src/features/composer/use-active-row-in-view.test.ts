import "@openducktor/frontend-core/test-support/dom-environment";
import { describe, expect, mock, test } from "bun:test";
import { act, renderHook } from "@testing-library/react";
import type { LayoutChangeEvent } from "react-native";
import { useActiveRowInView } from "./use-active-row-in-view";

const ROW_HEIGHT = 48;

const listLayout = (height: number) =>
  // SAFETY: the hook reads only `nativeEvent.layout.height` of a layout event.
  ({ nativeEvent: { layout: { x: 0, y: 0, width: 300, height } } }) as LayoutChangeEvent;

const renderList = (activeIndex: number) => {
  const scrollTo = mock((_options: { y: number; animated: boolean }) => {});
  const view = renderHook(({ index }) => useActiveRowInView(index), {
    initialProps: { index: activeIndex },
  });
  // SAFETY: the hook calls only `scrollTo` of the scroll view.
  view.result.current.scrollRef.current = { scrollTo } as never;
  return { view, scrollTo };
};

describe("useActiveRowInView", () => {
  test("scrolls to the highlighted row when its place arrives after the move", () => {
    const { view, scrollTo } = renderList(0);
    act(() => view.result.current.onListLayout(listLayout(256)));
    view.rerender({ index: 19 });
    expect(scrollTo).not.toHaveBeenCalled();

    act(() => view.result.current.onRowLayout(19, { top: 19 * ROW_HEIGHT, height: ROW_HEIGHT }));

    expect(scrollTo).toHaveBeenCalledWith({ y: 20 * ROW_HEIGHT - 256, animated: false });
  });

  test("scrolls again when the list gets smaller and hides the highlighted row", () => {
    const { view, scrollTo } = renderList(4);
    act(() => view.result.current.onListLayout(listLayout(256)));
    act(() => view.result.current.onRowLayout(4, { top: 4 * ROW_HEIGHT, height: ROW_HEIGHT }));
    expect(scrollTo).not.toHaveBeenCalled();

    act(() => view.result.current.onListLayout(listLayout(120)));

    expect(scrollTo).toHaveBeenCalledWith({ y: 5 * ROW_HEIGHT - 120, animated: false });
  });

  test("does not scroll for another row that gets its place", () => {
    const { view, scrollTo } = renderList(0);
    act(() => view.result.current.onListLayout(listLayout(256)));
    act(() => view.result.current.onRowLayout(19, { top: 19 * ROW_HEIGHT, height: ROW_HEIGHT }));
    expect(scrollTo).not.toHaveBeenCalled();
  });
});
