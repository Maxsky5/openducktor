import { type ComponentRef, useCallback, useEffect, useRef } from "react";
import type {
  LayoutChangeEvent,
  NativeScrollEvent,
  NativeSyntheticEvent,
  ScrollView,
} from "react-native";
import { type ListViewport, type RowFrame, scrollOffsetToShowRow } from "./suggestion-list-scroll";

/**
 * Reveal the selected row on a new query, keyboard move or layout change.
 * A drag can show the error below the matches until the user types again.
 */
export function useActiveRowInView(activeIndex: number | null, query: string) {
  const scrollRef = useRef<ComponentRef<typeof ScrollView>>(null);
  const rows = useRef(new Map<number, RowFrame>());
  const viewport = useRef<ListViewport>({ offset: 0, height: 0 });
  const activeRef = useRef(activeIndex);
  const pendingFrame = useRef<number | null>(null);

  const showActiveRow = useCallback(() => {
    const index = activeRef.current;
    if (index === null) {
      // An error or empty state replaces the matches. Start with its first line after rotation.
      rows.current.clear();
      scrollRef.current?.scrollTo({ y: 0, animated: false });
      viewport.current.offset = 0;
      return;
    }
    const row = rows.current.get(index);
    if (!row) return;
    const offset = scrollOffsetToShowRow(row, viewport.current, index);
    if (offset === null) return;
    scrollRef.current?.scrollTo({ y: offset, animated: false });
    viewport.current = { ...viewport.current, offset };
  }, []);

  // Android clamps a scroll during layout to the previous content height.
  const revealAfterLayout = useCallback(() => {
    if (pendingFrame.current !== null) return;
    pendingFrame.current = requestAnimationFrame(() => {
      pendingFrame.current = null;
      showActiveRow();
    });
  }, [showActiveRow]);
  useEffect(
    () => () => {
      if (pendingFrame.current !== null) cancelAnimationFrame(pendingFrame.current);
      pendingFrame.current = null;
    },
    [],
  );

  useEffect(() => {
    activeRef.current = activeIndex;
    if (pendingFrame.current === null) showActiveRow();
  }, [activeIndex, query, showActiveRow]);

  const onListLayout = useCallback(
    (event: LayoutChangeEvent) => {
      viewport.current = { ...viewport.current, height: event.nativeEvent.layout.height };
      revealAfterLayout();
    },
    [revealAfterLayout],
  );
  const onScroll = useCallback((event: NativeSyntheticEvent<NativeScrollEvent>) => {
    viewport.current = { ...viewport.current, offset: event.nativeEvent.contentOffset.y };
  }, []);
  const onRowLayout = useCallback(
    (index: number, frame: RowFrame) => {
      rows.current.set(index, frame);
      if (index === activeRef.current) revealAfterLayout();
    },
    [revealAfterLayout],
  );
  return { scrollRef, onListLayout, onScroll, onRowLayout, showActiveRow };
}
