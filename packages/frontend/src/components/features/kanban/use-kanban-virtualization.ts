import type { KanbanColumn as KanbanColumnData } from "@openducktor/workflows";
import type { KanbanTaskCardView } from "@openducktor/contracts";
import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from "react";
import {
  buildVirtualColumnLayout,
  findVirtualWindowRange,
  getVirtualWindowEdgeOffsets,
  resolveVirtualViewportWindow,
  type VirtualWindowRange,
} from "@/components/features/kanban/kanban-column-virtualization";
import type { CardLayout } from "@openducktor/frontend-core/tasks/board/kanban-task-footer";

const VIRTUALIZATION_MIN_TASK_COUNT = 30;
/** The heights of the parts of a card, until the card is measured. */
const ESTIMATED_CARD_HEIGHTS_PX = {
  normal: { card: 114, footer: 42, shortcuts: 24 },
  compact: { card: 66, footer: 34, shortcuts: 26 },
} satisfies Record<KanbanTaskCardView, { card: number; footer: number; shortcuts: number }>;
const VIRTUAL_CARD_GAP_PX = 12;
const VIRTUAL_OVERSCAN_PX = 360;

type UseKanbanVirtualizationArgs = {
  tasks: KanbanColumnData["tasks"];
  taskCardView?: KanbanTaskCardView;
  cardLayoutsByTaskId: ReadonlyMap<string, CardLayout>;
};

export function useKanbanVirtualization({
  tasks,
  taskCardView = "normal",
  cardLayoutsByTaskId,
}: UseKanbanVirtualizationArgs): UseKanbanVirtualizationResult {
  const [containerElement, setContainerElement] = useState<HTMLDivElement | null>(null);
  const shouldVirtualize = tasks.length >= VIRTUALIZATION_MIN_TASK_COUNT;
  const contentRevisionsByTaskId = useMemo(
    () =>
      Object.fromEntries(
        tasks.map((task) => [task.id, cardLayoutsByTaskId.get(task.id)!.contentRevision]),
      ),
    [tasks, cardLayoutsByTaskId],
  );
  const contentKey = JSON.stringify(contentRevisionsByTaskId);
  const [heightCache, updateHeights] = useReducer(
    updateHeightCache,
    { contentKey, taskCardView, contentRevisionsByTaskId },
    newHeightCache,
  );
  const measurementVersion = heightCache.version;

  useEffect(() => {
    updateHeights({
      type: "sync-tasks",
      contentKey,
      taskCardView,
      contentRevisionsByTaskId,
    });
  }, [taskCardView, contentKey, contentRevisionsByTaskId]);

  const itemHeights = useMemo(() => {
    if (!shouldVirtualize) {
      return [];
    }

    const canUseMeasuredHeights = heightCache.taskCardView === taskCardView;
    const estimate = ESTIMATED_CARD_HEIGHTS_PX[taskCardView];
    return tasks.map((task) => {
      const { hasFooter, hasSessionShortcuts } = cardLayoutsByTaskId.get(task.id)!;
      const measuredHeight =
        canUseMeasuredHeights &&
        heightCache.contentRevisionsByTaskId[task.id] === contentRevisionsByTaskId[task.id]
          ? heightCache.heightsByTaskId[task.id]
          : undefined;
      return (
        measuredHeight ??
        estimate.card +
          (hasFooter ? estimate.footer : 0) +
          (hasSessionShortcuts ? estimate.shortcuts : 0)
      );
    });
  }, [
    heightCache.heightsByTaskId,
    heightCache.taskCardView,
    heightCache.contentRevisionsByTaskId,
    contentRevisionsByTaskId,
    cardLayoutsByTaskId,
    shouldVirtualize,
    taskCardView,
    tasks,
  ]);

  const virtualLayout = useMemo(
    () => buildVirtualColumnLayout(itemHeights, VIRTUAL_CARD_GAP_PX),
    [itemHeights],
  );
  const layoutKey = `${tasks.length}:${virtualLayout.totalHeight}:${itemHeights.join(",")}`;

  const [visibleRange, setVisibleRange] = useState<VirtualWindowRange>(() =>
    findVirtualWindowRange({
      itemOffsets: virtualLayout.itemOffsets,
      itemHeights,
      totalHeight: virtualLayout.totalHeight,
      viewportStart: -VIRTUAL_OVERSCAN_PX,
      viewportEnd: window.innerHeight + VIRTUAL_OVERSCAN_PX,
    }),
  );

  const syncViewportRef = useRef<() => void>(() => {});
  useEffect(() => {
    syncViewportRef.current = () => {
      if (!shouldVirtualize || !containerElement) {
        return;
      }

      const rect = containerElement.getBoundingClientRect();
      const scrollContainer = mainScrollContainer(containerElement);
      const containerRect = scrollContainer?.getBoundingClientRect();
      const viewportHeight = scrollContainer?.clientHeight ?? window.innerHeight;
      const { viewportStart, viewportEnd } = resolveVirtualViewportWindow({
        laneTop: rect.top,
        viewportTop: containerRect?.top ?? 0,
        viewportHeight,
      });

      const nextRange = findVirtualWindowRange({
        itemOffsets: virtualLayout.itemOffsets,
        itemHeights,
        totalHeight: virtualLayout.totalHeight,
        viewportStart: viewportStart - VIRTUAL_OVERSCAN_PX,
        viewportEnd: viewportEnd + VIRTUAL_OVERSCAN_PX,
      });

      setVisibleRange((current) => {
        if (
          current.startIndex === nextRange.startIndex &&
          current.endIndex === nextRange.endIndex
        ) {
          return current;
        }

        return nextRange;
      });
    };
  }, [containerElement, itemHeights, shouldVirtualize, virtualLayout]);

  useEffect(() => {
    if (!shouldVirtualize || !containerElement) {
      return;
    }

    return registerViewportSubscriber(containerElement, () => syncViewportRef.current());
  }, [containerElement, shouldVirtualize]);

  useEffect(() => {
    if (!shouldVirtualize || !containerElement) {
      return;
    }

    let frameHandle: number | null = null;
    const observer = new ResizeObserver(() => {
      if (frameHandle !== null) {
        return;
      }

      frameHandle = window.requestAnimationFrame(() => {
        frameHandle = null;
        updateHeights({ type: "invalidate" });
        syncViewportRef.current();
      });
    });

    observer.observe(containerElement);
    return () => {
      observer.disconnect();
      if (frameHandle !== null) {
        window.cancelAnimationFrame(frameHandle);
      }
    };
  }, [containerElement, shouldVirtualize]);

  // A layout change can move the visible window without a scroll event.
  useEffect(() => {
    if (!shouldVirtualize) {
      return;
    }

    syncViewportRef.current();
  }, [shouldVirtualize, layoutKey]);

  const onMeasuredHeight = useCallback(
    (taskId: string, nextHeight: number): void => {
      if (nextHeight <= 0 || !Object.hasOwn(contentRevisionsByTaskId, taskId)) {
        return;
      }

      updateHeights({
        type: "record-height",
        height: nextHeight,
        taskId,
        contentKey,
        taskCardView,
        contentRevision: contentRevisionsByTaskId[taskId]!,
      });
    },
    [contentKey, taskCardView, contentRevisionsByTaskId],
  );

  const renderModel = useMemo<KanbanVirtualizationRenderModel>(() => {
    if (!shouldVirtualize) {
      return {
        kind: "simple",
        visibleTasks: tasks,
      };
    }

    return {
      kind: "virtualized",
      totalHeight: virtualLayout.totalHeight,
      ...getVirtualWindowEdgeOffsets({
        range: visibleRange,
        itemOffsets: virtualLayout.itemOffsets,
        itemHeights,
        totalHeight: virtualLayout.totalHeight,
      }),
      visibleTasks: tasks.slice(visibleRange.startIndex, visibleRange.endIndex + 1),
    };
  }, [itemHeights, shouldVirtualize, tasks, virtualLayout, visibleRange]);

  return {
    containerRef: setContainerElement,
    renderModel,
    measurementVersion,
    onMeasuredHeight,
  };
}

type KanbanVirtualizedRenderModel = {
  kind: "virtualized";
  totalHeight: number;
  topSpacerHeight: number;
  bottomSpacerHeight: number;
  visibleTasks: KanbanColumnData["tasks"];
};

type KanbanSimpleRenderModel = {
  kind: "simple";
  visibleTasks: KanbanColumnData["tasks"];
};

type KanbanVirtualizationRenderModel = KanbanSimpleRenderModel | KanbanVirtualizedRenderModel;

type UseKanbanVirtualizationResult = {
  containerRef: (node: HTMLDivElement | null) => void;
  renderModel: KanbanVirtualizationRenderModel;
  measurementVersion: number;
  onMeasuredHeight: (taskId: string, height: number) => void;
};

type HeightCache = {
  heightsByTaskId: Record<string, number>;
  taskCardView: KanbanTaskCardView;
  contentKey: string;
  contentRevisionsByTaskId: Record<string, string>;
  version: number;
};

type HeightUpdate =
  | {
      type: "sync-tasks";
      contentKey: string;
      taskCardView: KanbanTaskCardView;
      contentRevisionsByTaskId: Record<string, string>;
    }
  | {
      type: "record-height";
      height: number;
      taskId: string;
      contentKey: string;
      taskCardView: KanbanTaskCardView;
      contentRevision: string;
    }
  | {
      type: "invalidate";
    };

const newHeightCache = ({
  contentKey,
  taskCardView = "normal",
  contentRevisionsByTaskId,
}: {
  contentKey: string;
  taskCardView: KanbanTaskCardView;
  contentRevisionsByTaskId: Record<string, string>;
}): HeightCache => ({
  heightsByTaskId: {},
  taskCardView,
  contentKey,
  contentRevisionsByTaskId,
  version: 0,
});

const updateHeightCache = (state: HeightCache, action: HeightUpdate): HeightCache => {
  if (action.type === "invalidate") {
    return {
      ...state,
      version: state.version + 1,
    };
  }

  if (action.type === "sync-tasks") {
    if (state.contentKey === action.contentKey && state.taskCardView === action.taskCardView) {
      return state;
    }

    if (state.taskCardView !== action.taskCardView) {
      return {
        heightsByTaskId: {},
        taskCardView: action.taskCardView,
        contentKey: action.contentKey,
        contentRevisionsByTaskId: action.contentRevisionsByTaskId,
        version: state.version + 1,
      };
    }

    const nextHeightsByTaskId: Record<string, number> = {};
    for (const [taskId, measuredHeight] of Object.entries(state.heightsByTaskId)) {
      if (
        Object.hasOwn(action.contentRevisionsByTaskId, taskId) &&
        state.contentRevisionsByTaskId[taskId] === action.contentRevisionsByTaskId[taskId]
      ) {
        nextHeightsByTaskId[taskId] = measuredHeight;
      }
    }

    return {
      heightsByTaskId: nextHeightsByTaskId,
      taskCardView: state.taskCardView,
      contentKey: action.contentKey,
      contentRevisionsByTaskId: action.contentRevisionsByTaskId,
      version: state.version + 1,
    };
  }

  // A queued frame can report an old height after the content or density changes.
  if (
    state.contentKey !== action.contentKey ||
    state.taskCardView !== action.taskCardView ||
    state.contentRevisionsByTaskId[action.taskId] !== action.contentRevision ||
    state.heightsByTaskId[action.taskId] === action.height
  ) {
    return state;
  }

  return {
    ...state,
    heightsByTaskId: {
      ...state.heightsByTaskId,
      [action.taskId]: action.height,
    },
    version: state.version + 1,
  };
};

/** The scroll container of the page, which every lane of the board shares. */
const mainScrollContainer = (element: HTMLElement): HTMLElement | null =>
  element.closest<HTMLElement>("[data-main-scroll-container='true']");

// All lanes share one set of viewport listeners. The first lane adds them and the last removes them.
const viewportSubscribers = new Set<() => void>();
let viewportScrollContainer: HTMLElement | null = null;
let viewportSyncFrameHandle: number | null = null;

const scheduleViewportSubscribersSync = (): void => {
  if (viewportSyncFrameHandle !== null) {
    return;
  }

  viewportSyncFrameHandle = window.requestAnimationFrame(() => {
    viewportSyncFrameHandle = null;
    for (const onSync of viewportSubscribers) {
      onSync();
    }
  });
};

const addViewportListeners = (element: HTMLElement): void => {
  viewportScrollContainer = mainScrollContainer(element);
  window.addEventListener("scroll", scheduleViewportSubscribersSync, { passive: true });
  window.addEventListener("resize", scheduleViewportSubscribersSync);
  viewportScrollContainer?.addEventListener("scroll", scheduleViewportSubscribersSync, {
    passive: true,
  });
};

const removeViewportListeners = (): void => {
  window.removeEventListener("scroll", scheduleViewportSubscribersSync);
  window.removeEventListener("resize", scheduleViewportSubscribersSync);
  viewportScrollContainer?.removeEventListener("scroll", scheduleViewportSubscribersSync);
  viewportScrollContainer = null;
  if (viewportSyncFrameHandle !== null) {
    window.cancelAnimationFrame(viewportSyncFrameHandle);
    viewportSyncFrameHandle = null;
  }
};

const registerViewportSubscriber = (element: HTMLElement, onSync: () => void): (() => void) => {
  if (viewportSubscribers.size === 0) addViewportListeners(element);
  viewportSubscribers.add(onSync);
  scheduleViewportSubscribersSync();

  return () => {
    viewportSubscribers.delete(onSync);
    if (viewportSubscribers.size === 0) removeViewportListeners();
  };
};
