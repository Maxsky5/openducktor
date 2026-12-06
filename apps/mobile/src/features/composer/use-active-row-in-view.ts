import { type ComponentRef, useCallback, useEffect, useRef } from "react";
import type {
  LayoutChangeEvent,
  NativeScrollEvent,
  NativeSyntheticEvent,
  ScrollView,
} from "react-native";
import { type ListViewport, type RowFrame, scrollOffsetToShowRow } from "./suggestion-list-scroll";

/**
 * Keeps the highlighted row of a suggestion list in view. It checks the row when a hardware arrow
 * key moves the highlight, when the row gets its place, and when the list changes its height,
 * because a row can get its place after the highlight moved to it.
 */
export function useActiveRowInView(activeIndex: number) {
  const scrollRef = useRef<ComponentRef<typeof ScrollView>>(null);
  const rows = useRef(new Map<number, RowFrame>());
  const viewport = useRef<ListViewport>({ offset: 0, height: 0 });
  const activeRef = useRef(activeIndex);

  const showActiveRow = useCallback(() => {
    const row = rows.current.get(activeRef.current);
    const offset = row ? scrollOffsetToShowRow(row, viewport.current) : null;
    if (offset === null) return;
    scrollRef.current?.scrollTo({ y: offset, animated: false });
    viewport.current = { ...viewport.current, offset };
  }, []);

  useEffect(() => {
    activeRef.current = activeIndex;
    showActiveRow();
  }, [activeIndex, showActiveRow]);

  const onListLayout = useCallback(
    (event: LayoutChangeEvent) => {
      viewport.current = { ...viewport.current, height: event.nativeEvent.layout.height };
      showActiveRow();
    },
    [showActiveRow],
  );
  const onScroll = useCallback((event: NativeSyntheticEvent<NativeScrollEvent>) => {
    viewport.current = { ...viewport.current, offset: event.nativeEvent.contentOffset.y };
  }, []);
  const onRowLayout = useCallback(
    (index: number, frame: RowFrame) => {
      rows.current.set(index, frame);
      if (index === activeRef.current) showActiveRow();
    },
    [showActiveRow],
  );
  return { scrollRef, onListLayout, onScroll, onRowLayout };
}
