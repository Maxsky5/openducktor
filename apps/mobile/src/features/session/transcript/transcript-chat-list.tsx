import type { AgentChatTranscriptRow } from "@openducktor/frontend-core/sessions/transcript/agent-chat-transcript-model";
import {
  NO_TOOL_RUNS,
  readToolRunClassifier,
} from "@openducktor/frontend-core/sessions/transcript/tool-runs";
import { useDevicePreferences } from "@/app-shell/app-services";
import type { AgentSessionIdentity } from "@openducktor/frontend-core/types/agent-orchestrator";
import { type FlashListRef, type ListRenderItemInfo, type ViewToken } from "@shopify/flash-list";
import { FlashList } from "@/ui/flash-list";
import {
  type ComponentRef,
  memo,
  type ReactElement,
  type ReactNode,
  type Ref,
  type RefObject,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  type AccessibilityActionEvent,
  type AccessibilityActionInfo,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
  findNodeHandle,
  type LayoutChangeEvent,
  Platform,
  type StyleProp,
  StyleSheet,
  View,
  type ViewStyle,
} from "react-native";
import { useScreenSettled } from "@/navigation/screen-settled";
import { KEYBOARD_DISMISS_ON_DRAG } from "@/ui/keyboard-dismiss";
import Animated, {
  Easing,
  type LayoutAnimation,
  type LayoutAnimationsValues,
  useReducedMotion,
  withTiming,
} from "react-native-reanimated";
import { StyleSheet as ThemedStyleSheet } from "react-native-unistyles";
import {
  type CellIndex,
  CellIndexProvider,
  cellStartOffset,
  createFoldMotionController,
  FOLD_MOTION_END_MS,
  FOLD_MOTION_MS,
  type FoldMotion,
  type FoldMotionList,
  FoldMotionListProvider,
  FoldMotionProvider,
  foldMotion as newFoldMotion,
  isBelowPivot,
  useFoldMotion,
} from "./transcript-fold-motion";
import { redrawOnScroll } from "../../../../modules/openducktor-scroll";
import { BOTTOM_EDGE_HEIGHT, isAtTranscriptBottom } from "./transcript-follow";
import { type GlideHandle, GlideView } from "./glide-view";
import { readTranscriptGrowth, readTranscriptTail, type TranscriptTail } from "./transcript-growth";
import { messageParts } from "./transcript-message-parts";
import {
  createTranscriptListBuilder,
  topRowIndex,
  type TranscriptListItem,
  type TranscriptListItems,
  type TranscriptListKind,
} from "./transcript-list-items";
import { type ListPlace, placeOf, readListPlace } from "./transcript-list-slots";
import { TranscriptTopEdge } from "./transcript-earlier-edge";
import { TranscriptShownContext } from "./transcript-notice-context";
import { TranscriptRow } from "./transcript-row";
import type { RowStateStore } from "./transcript-row-state";
import { messageRowKind, type PresentToolCall } from "./transcript-row-type";
import { type TranscriptFullView, TranscriptRowsProvider } from "./transcript-rows-context";
import { createVisibleRowsStore, rowKeysNearViewport } from "./transcript-visibility";
import { useTranscriptRowsContext } from "./use-transcript-rows";

export type TranscriptChatListProps = {
  kind: TranscriptListKind;
  rows: readonly AgentChatTranscriptRow[];
  /** True for the list on screen. A hidden list waits at its start, ready for a jump. */
  shown: boolean;
  listRef: RefObject<FlashListRef<TranscriptListItem> | null>;
  /** The items of the list, for the jumps to a row. */
  itemsRef: RefObject<TranscriptListItems | null>;
  rowState: RowStateStore;
  presentToolCall: PresentToolCall;
  onOpenSubagent: (identity: AgentSessionIdentity) => void;
  openFullView: (view: TranscriptFullView) => void;
  /** The list moved, or its content changed size. A list reports a full place when it shows. */
  onPlace: (place: ListPlace, scrolled: boolean) => void;
  /** The list on screen came to rest after a drag or a fling. */
  onRest: () => void;
  /** The transcript index of the row at the top of the screen. */
  onTopRow: (rowIndex: number) => void;
  accessibilityActions: readonly AccessibilityActionInfo[];
  onAccessibilityAction: (event: AccessibilityActionEvent) => void;
};

const keyExtractor = (item: TranscriptListItem): string => item.key;

// The render function never changes, so a change of the streaming message or of a Subagent
// count renders only the rows that read it, not every mounted cell.
const renderItem = ({ item }: ListRenderItemInfo<TranscriptListItem>): ReactElement => {
  switch (item.kind) {
    case "bottom_edge":
      return BOTTOM_SPACE;
    case "top_edge":
      return <TranscriptTopEdge />;
    default:
      return <TranscriptRow item={item} />;
  }
};

/**
 * A transcript cell. When the list moved the cell for a resize, the cell starts at its old place
 * and glides to its new place on the UI thread. While a motion runs, the part of the pivot that
 * opens or folds lies under its neighbors, and the cells under the pivot on the screen are opaque,
 * so they cover that part while they move. At rest, a cell has no layer and no surface, so a cell
 * that the list recycles keeps its place among the native views.
 */
function TranscriptCell({
  ref,
  style,
  onLayout,
  index,
  children,
}: {
  ref?: Ref<ComponentRef<typeof View>>;
  style?: StyleProp<ViewStyle>;
  onLayout?: (event: LayoutChangeEvent) => void;
  index: number;
  children?: ReactNode;
}): ReactElement {
  const fold = useFoldMotion();
  const reducedMotion = useReducedMotion();
  const motion = reducedMotion ? null : fold;
  const offset = cellStartOffset(motion, index);
  // The start offset mounts with the new layout as a plain style, so Fabric shows both in one
  // frame. In the next phase, the offset goes back to zero and the layout animation glides the
  // cell home.
  const start = useMemo(
    () => (motion?.phase === "start" && offset !== 0 ? { top: offset } : null),
    [motion?.phase, offset],
  );
  const indexRef = useRef(index);
  useLayoutEffect(() => {
    indexRef.current = index;
  }, [index]);
  return (
    <View
      ref={ref}
      style={motion?.pivot === index ? [style, PIVOT_LAYER] : style}
      onLayout={onLayout}
    >
      <CellSurface
        start={start}
        glides={motion?.phase === "run" && offset !== 0}
        opaque={motion !== null && isBelowPivot(motion, index)}
        cellIndex={indexRef}
      >
        {children}
      </CellSurface>
    </View>
  );
}

// The pivot lies under the cells around it, so they cover the part that opens or folds.
const PIVOT_LAYER: ViewStyle = { zIndex: -1 };

type CellSurfaceProps = {
  start: ViewStyle | null;
  glides: boolean;
  opaque: boolean;
  cellIndex: CellIndex;
  children?: ReactNode;
};

/**
 * The content of a cell. The list renders a cell again each time it moves it, with new children
 * elements, so the content renders again only when one of its elements or its motion changes.
 */
const CellSurface = memo(
  function CellSurface({
    start,
    glides,
    opaque,
    cellIndex,
    children,
  }: CellSurfaceProps): ReactElement {
    return (
      <Animated.View
        style={[opaque ? cellStyles.surface : null, start]}
        {...(glides ? GLIDE_HOME : NO_GLIDE)}
      >
        <CellIndexProvider value={cellIndex}>{children}</CellIndexProvider>
      </Animated.View>
    );
  },
  (left, right) =>
    left.start === right.start &&
    left.glides === right.glides &&
    left.opaque === right.opaque &&
    left.cellIndex === right.cellIndex &&
    haveSameElements(left.children, right.children),
);

const haveSameElements = (left: ReactNode, right: ReactNode): boolean => {
  if (left === right) return true;
  if (!Array.isArray(left) || !Array.isArray(right) || left.length !== right.length) return false;
  return left.every((child, index) => child === right[index]);
};

/** Starts and ends gently, so no frame moves the rows much more than its neighbors. */
const GLIDE = { duration: FOLD_MOTION_MS, easing: Easing.bezier(0.4, 0, 0.2, 1) };

/**
 * The layout animation of the content of a cell. Reanimated runs it in the mount that changes the
 * layout, so it starts where that mount puts the content. Content that comes back from a start
 * offset to its place glides there. Any other change, such as a start offset or a new height,
 * shows at once.
 */
const glideHome = (values: LayoutAnimationsValues): LayoutAnimation => {
  "worklet";
  const home = values.targetOriginY === 0 && values.currentOriginY !== 0;
  return {
    initialValues: {
      originX: values.targetOriginX,
      originY: home ? values.currentOriginY : values.targetOriginY,
      width: values.targetWidth,
      height: values.targetHeight,
    },
    animations: home ? { originY: withTiming(0, GLIDE) } : {},
  };
};

const GLIDE_HOME = { layout: glideHome };
const NO_GLIDE = {};

/**
 * One FlashList of the transcript, of one kind. The `latest` list is inverted: a streamed message
 * grows up from the bottom edge, the keyboard keeps the latest message in view, and earlier rows
 * mount at the far end of the list, where they move no row in view. So a scroll toward earlier
 * messages never moves the rows. The `first` list starts at the first message. FlashList mounts
 * the rows near the screen, measures them, reuses the views of the rows that leave for rows of the
 * same type, and keeps the rows in view in place when other rows change. A part that opens grows
 * down in both lists, except at the latest message, where the transcript keeps its bottom in
 * view. A hidden list stays mounted, so a jump to it shows its rows in the next frame.
 */
export const TranscriptChatList = memo(function TranscriptChatList({
  kind,
  rows,
  shown,
  listRef,
  itemsRef,
  rowState,
  presentToolCall,
  onOpenSubagent,
  openFullView,
  onPlace,
  onRest,
  onTopRow,
  accessibilityActions,
  onAccessibilityAction,
}: TranscriptChatListProps): ReactElement {
  const settled = useScreenSettled();
  const groupToolCalls = useDevicePreferences((state) => state.preferences.groupToolCalls);
  const [buildList] = useState(createTranscriptListBuilder);
  const partsOf = useCallback(
    (row: AgentChatTranscriptRow) => messageParts(row, presentToolCall),
    [presentToolCall],
  );
  const classify = useMemo(
    () => (groupToolCalls ? readToolRunClassifier(presentToolCall) : NO_TOOL_RUNS),
    [groupToolCalls, presentToolCall],
  );
  // The rows that open or fold move the cells of this list with a FLIP motion. New rows wait for
  // its end: each of its frames mounts the newest tree, also between two commits of the list, so a
  // row that comes during the motion would show at a wrong place for a frame.
  const [fold, setFold] = useState<{
    motion: FoldMotion;
    rows: readonly AgentChatTranscriptRow[];
  } | null>(null);
  const listRows = fold?.rows ?? rows;
  const rowsRef = useRef(listRows);
  useLayoutEffect(() => {
    rowsRef.current = listRows;
  }, [listRows]);
  const list = useMemo(
    () => buildList(kind, listRows, partsOf, classify),
    [buildList, classify, kind, listRows, partsOf],
  );
  const { items } = list;
  useLayoutEffect(() => {
    itemsRef.current = list;
  }, [itemsRef, list]);

  // Keep the non-inverted `first` list anchored on the reader's current visible row (falling back
  // to the previous first content row) when an earlier page prepends above it.
  const firstContentKeyRef = useRef<string | null>(null);
  const visibleContentKeyRef = useRef<string | null>(null);
  useLayoutEffect(() => {
    if (kind !== "first") return;
    const firstContent = items.find(
      (item) => item.kind !== "top_edge" && item.kind !== "bottom_edge",
    );
    const nextFirstKey = firstContent?.key ?? null;
    const prevFirstKey = firstContentKeyRef.current;
    firstContentKeyRef.current = nextFirstKey;
    if (!shown || prevFirstKey === null || prevFirstKey === nextFirstKey) return;
    const prevFirstIndex = items.findIndex((item) => item.key === prevFirstKey);
    if (prevFirstIndex <= 1) return;
    const anchorKey = visibleContentKeyRef.current ?? prevFirstKey;
    const anchorIndex = items.findIndex((item) => item.key === anchorKey);
    void listRef.current?.scrollToIndex({
      index: anchorIndex >= 0 ? anchorIndex : prevFirstIndex,
      viewPosition: 0,
      animated: false,
    });
  }, [items, kind, listRef, shown]);

  const foldMotion = fold?.motion ?? null;
  const [foldMotions] = useState(() =>
    createFoldMotionController((update) =>
      setFold((current) => {
        const motion = update(current?.motion ?? null);
        if (motion === (current?.motion ?? null)) return current;
        return motion && { motion, rows: current?.rows ?? rowsRef.current };
      }),
    ),
  );
  // The latest rows at the last commit, which tell how far new content moves the rows.
  const tail = useRef<TranscriptTail | null>(null);
  // The cells mounted their start offsets in the commit before this effect, so the next frame
  // runs the motion.
  useEffect(() => {
    if (foldMotion?.phase !== "start") return;
    const { id } = foldMotion;
    const frame = requestAnimationFrame(() => foldMotions.advance(id));
    return () => cancelAnimationFrame(frame);
  }, [foldMotion, foldMotions]);
  const foldList = useMemo<FoldMotionList>(
    () => ({
      motions: foldMotions,
      inverted: kind === "latest",
      firstVisibleIndex: () => listRef.current?.computeVisibleIndices().startIndex ?? 0,
      resizeRow: (index, delta) => {
        // The cells already move for this change, so it is no growth of the tail.
        tail.current = null;
        listRef.current?.resizeItem(index, delta);
      },
    }),
    [foldMotions, kind, listRef],
  );

  const reducedMotion = useReducedMotion();
  const glide = useRef<GlideHandle>(null);
  /**
   * Runs in each commit of the list layout. New content at the latest message moves the rows above
   * it up at once, so they start from their old place and glide up, as the desktop transcript does.
   */
  const onCommitLayout = useCallback(() => {
    const flashList = listRef.current;
    const items = itemsRef.current?.items;
    if (kind !== "latest" || !flashList || !items) return;
    const layoutOf = (index: number) => flashList.getLayout(index);
    const previous = tail.current;
    tail.current = readTranscriptTail(items, layoutOf);
    const followsLatest = isAtTranscriptBottom(flashList.getAbsoluteLastScrollOffset());
    if (!previous || !shown || !settled || reducedMotion || !followsLatest) return;
    const growth = readTranscriptGrowth(previous, items, layoutOf);
    if (!growth) return;
    // The list renders no row past this distance, so a longer glide would show empty space.
    if (growth.tail > 0) glide.current?.glideFrom(Math.min(growth.tail, DRAW_DISTANCE));
    if (growth.aboveIndex === null) return;
    // A row over the latest row, such as "Worked for", moves only the rows over it.
    foldMotions.start(
      newFoldMotion({
        id: foldMotions.nextId(),
        pivot: growth.aboveIndex,
        inverted: true,
        latestRowInView: true,
        delta: growth.inserted,
      }),
      FOLD_MOTION_END_MS,
    );
  }, [foldMotions, itemsRef, kind, listRef, reducedMotion, settled, shown]);

  // Images and isolated pages load only in the rows near the screen of the list on screen.
  const [visibleRows] = useState(createVisibleRowsStore);
  const viewableIndices = useRef<readonly number[]>([]);
  useEffect(() => {
    visibleRows.setVisible(shown ? rowKeysNearViewport(items, viewableIndices.current) : []);
  }, [items, shown, visibleRows]);

  // On Android, the scroll view draws each scroll in the frame of the layout change that caused
  // it. One call per list is enough.
  const redrawsOnScroll = useRef(false);
  const onLayout = useCallback(() => {
    if (Platform.OS !== "android" || redrawsOnScroll.current) return;
    const viewTag = findNodeHandle(listRef.current?.getNativeScrollRef() ?? null);
    if (viewTag === null || viewTag === undefined) return;
    redrawsOnScroll.current = true;
    void redrawOnScroll(viewTag);
  }, [listRef]);

  const context = useTranscriptRowsContext({
    visibleRows,
    rowState,
    presentToolCall,
    onOpenSubagent,
    openFullView,
  });
  // Each row type has its own views, so a reused view renders a row of the same kind.
  const getItemType = useCallback(
    (item: TranscriptListItem): string =>
      item.kind === "message"
        ? messageRowKind(item.message, presentToolCall).kind
        : item.kind === "message_part"
          ? `${item.look}_part`
          : item.kind,
    [presentToolCall],
  );

  const onScroll = useCallback(
    (event: NativeSyntheticEvent<NativeScrollEvent>) => {
      const { contentOffset, layoutMeasurement } = event.nativeEvent;
      const list = listRef.current;
      if (!list) return;
      // The first scroll event after a prepend still carries the content height before it.
      const contentHeight = list.getChildContainerDimensions().height;
      onPlace(placeOf(kind, contentOffset.y, contentHeight, layoutMeasurement.height), true);
    },
    [kind, listRef, onPlace],
  );
  // A new list has no scroll event, so its content size places the reader.
  const onContentSizeChange = useCallback(() => {
    const place = readListPlace(kind, listRef.current);
    if (place) onPlace(place, false);
  }, [kind, listRef, onPlace]);
  const shownRef = useRef(shown);
  const onRestShown = useCallback(() => {
    if (shownRef.current) onRest();
  }, [onRest]);
  const reportTopRow = useCallback(() => {
    const shownList = itemsRef.current;
    const top = shownList === null ? null : topRowIndex(shownList, viewableIndices.current);
    if (top !== null) onTopRow(top);
  }, [itemsRef, onTopRow]);
  const onViewableItemsChanged = useCallback(
    ({ viewableItems }: { viewableItems: ViewToken<TranscriptListItem>[] }) => {
      viewableIndices.current = viewableItems.flatMap((token) =>
        token.index === null ? [] : [token.index],
      );
      if (kind === "first" && shownRef.current) {
        const firstVisible = viewableItems.find(
          (token) => token.item.kind !== "top_edge" && token.item.kind !== "bottom_edge",
        );
        visibleContentKeyRef.current = firstVisible?.item.key ?? null;
      }
      if (!shownRef.current) return;
      visibleRows.setVisible(
        rowKeysNearViewport(itemsRef.current?.items ?? [], viewableIndices.current),
      );
      reportTopRow();
    },
    [itemsRef, kind, reportTopRow, visibleRows],
  );
  // A list that shows starts at its start, and reports where the reader is. A list that hides goes
  // back to its start in the next frame, so its rows there do not delay the frame of the jump.
  useLayoutEffect(() => {
    const list = listRef.current;
    const changed = shownRef.current !== shown;
    shownRef.current = shown;
    if (!changed || list === null) return;
    const toStart = () => {
      if (list.getAbsoluteLastScrollOffset() !== 0) {
        list.scrollToOffset({ offset: 0, animated: false });
      }
    };
    if (!shown) {
      visibleContentKeyRef.current = null;
      const frame = requestAnimationFrame(toStart);
      return () => cancelAnimationFrame(frame);
    }
    toStart();
    const { height } = list.getChildContainerDimensions();
    onPlace(placeOf(kind, 0, height, list.getWindowSize().height), true);
    reportTopRow();
    return undefined;
  }, [kind, listRef, onPlace, reportTopRow, shown]);

  return (
    <View
      style={[styles.frame, shown ? null : styles.hidden]}
      pointerEvents={shown ? "auto" : "none"}
      accessibilityElementsHidden={!shown}
      importantForAccessibility={shown ? "auto" : "no-hide-descendants"}
    >
      <TranscriptShownContext value={shown}>
        <TranscriptRowsProvider value={context}>
          <FoldMotionListProvider value={foldList}>
            <FoldMotionProvider value={foldMotion}>
              <GlideView ref={glide} style={styles.fill}>
                <FlashList
                  ref={listRef}
                  style={styles.overflows}
                  overrideProps={OVERFLOWS}
                  data={items}
                  inverted={kind === "latest"}
                  // During the slide, the list renders only the rows on the screen.
                  drawDistance={settled ? DRAW_DISTANCE : 0}
                  renderItem={renderItem}
                  CellRendererComponent={TranscriptCell}
                  keyExtractor={keyExtractor}
                  getItemType={getItemType}
                  onLayout={onLayout}
                  onCommitLayoutEffect={onCommitLayout}
                  onScroll={onScroll}
                  onContentSizeChange={onContentSizeChange}
                  onViewableItemsChanged={onViewableItemsChanged}
                  onScrollEndDrag={onRestShown}
                  onMomentumScrollEnd={onRestShown}
                  // As on desktop, no scroll bar: the list measures rows as they come near.
                  showsVerticalScrollIndicator={false}
                  // A drag closes the keyboard; a tap keeps it. The composer suggestions float over the
                  // transcript, and Android gives their taps to the list below them too.
                  keyboardDismissMode={KEYBOARD_DISMISS_ON_DRAG}
                  keyboardShouldPersistTaps="always"
                  // On Android, tapping a focusable element inside an embedded HTML preview WebView
                  // triggers ReactScrollView.requestChildFocus -> scrollToChild, jumping the transcript
                  // to align the entire tall WebView frame. Keep taps in place.
                  scrollsChildToFocus={false}
                  accessibilityLabel="Transcript"
                  accessibilityActions={accessibilityActions}
                  onAccessibilityAction={onAccessibilityAction}
                />
              </GlideView>
            </FoldMotionProvider>
          </FoldMotionListProvider>
        </TranscriptRowsProvider>
      </TranscriptShownContext>
    </View>
  );
});

// The surface of the screen, so a cell under the pivot covers the part of the pivot that moves.
const cellStyles = ThemedStyleSheet.create((theme) => ({
  surface: { backgroundColor: theme.colors.background },
}));

// The desktop transcript `pt-4 pb-4`.
const styles = StyleSheet.create({
  // The frame clips the list. The list itself does not, so the rows that leave at the top stay in
  // view while they glide.
  frame: { ...StyleSheet.absoluteFill, overflow: "hidden" },
  fill: { flex: 1 },
  overflows: { overflow: "visible" },
  hidden: { opacity: 0 },
  bottomSpace: { height: BOTTOM_EDGE_HEIGHT },
});
const OVERFLOWS = { style: styles.overflows };
const BOTTOM_SPACE = <View style={styles.bottomSpace} />;
/**
 * The distance in points past each edge of the screen that the list renders. Transcript rows vary
 * in height, so with the 250-point default a fast fling shows empty space until rows render.
 */
const DRAW_DISTANCE = 1000;
