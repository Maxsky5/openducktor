import { Columns3, Plus, SlidersHorizontal } from "lucide-react";
import {
  type FocusEvent,
  type ReactElement,
  type RefObject,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
} from "react";
import { KanbanCollapsedColumn } from "@/components/features/kanban/kanban-collapsed-column";
import { KanbanColumn } from "@/components/features/kanban/kanban-column";
import {
  focusCardControl,
  getControlKey,
  hasLostFocus,
} from "@/components/features/kanban/use-kanban-card-focus";
import { Button } from "@/components/ui/button";
import { TooltipProvider } from "@/components/ui/tooltip";
import { ShortcutButton } from "@/features/shortcuts/shortcut-controls";
import { cn } from "@/lib/utils";
import { KanbanBoardLoadingShell } from "./kanban-board-loading-shell";
import type { KanbanPageContentModel } from "./kanban-page-model-types";

type KanbanPageContentProps = {
  model: KanbanPageContentModel;
};

type BoardDisplayState = {
  isBoardLoading: boolean;
  showBlockingLoader: boolean;
  showNoMatch: boolean;
  showEmptyBoard: boolean;
};

function resolveBoardDisplayState(model: KanbanPageContentModel): BoardDisplayState {
  const hasMatchingTasks = model.columns.some((column) => column.tasks.length > 0);
  const isBoardLoading = !model.loadError && (model.isLoadingTasks || model.isSwitchingWorkspace);
  const showBlockingLoader = isBoardLoading && !model.hasLoadedTasks;
  const showNoMatch =
    !model.loadError && model.filter.isActive && !hasMatchingTasks && !showBlockingLoader;
  const showEmptyBoard =
    !model.loadError &&
    !showBlockingLoader &&
    !showNoMatch &&
    !hasMatchingTasks &&
    model.emptyColumnDisplay === "hidden" &&
    model.columns.length > 0;
  return { isBoardLoading, showBlockingLoader, showNoMatch, showEmptyBoard };
}

function useKanbanBoardFocusRepair(
  boardRef: RefObject<HTMLElement | null>,
  columns: KanbanPageContentModel["columns"],
) {
  const focusRef = useRef<{
    element: HTMLElement;
    taskId: string;
    control: string;
  } | null>(null);
  const onFocusCapture = (event: FocusEvent<HTMLElement>): void => {
    const element = event.target;
    const taskId =
      element instanceof HTMLElement
        ? element.closest("[data-kanban-task-id]")?.getAttribute("data-kanban-task-id")
        : null;
    const control = element instanceof HTMLElement ? getControlKey(element) : null;
    focusRef.current =
      element instanceof HTMLElement && taskId && control ? { element, taskId, control } : null;
  };
  const onBlurCapture = (event: FocusEvent<HTMLElement>): void => {
    if (
      event.relatedTarget instanceof HTMLElement &&
      !event.relatedTarget.closest("[data-kanban-task-id]")
    )
      focusRef.current = null;
  };
  const repairFocus = useCallback(() => {
    const focused = focusRef.current;
    const board = boardRef.current;
    if (!focused || !board || !hasLostFocus(focused.element)) return;
    focusRef.current = null;
    const card = Array.from(
      board.querySelectorAll<HTMLElement>("article[data-kanban-task-id]"),
    ).find((element) => element.dataset.kanbanTaskId === focused.taskId);
    if (card) {
      focusCardControl(card, focused.control);
      return;
    }
    const destination = columns.find((column) =>
      column.tasks.some((task) => task.id === focused.taskId),
    );
    const lane = Array.from(board.querySelectorAll<HTMLElement>("[data-kanban-lane-id]")).find(
      (element) => element.dataset.kanbanLaneId === destination?.id,
    );
    (lane ?? board).focus();
  }, [boardRef, columns]);
  useLayoutEffect(() => {
    repairFocus();
  });
  // Virtual scrolling can remove a card without rendering this board again.
  useEffect(() => {
    const board = boardRef.current;
    if (!board) return;
    const observer = new MutationObserver(repairFocus);
    observer.observe(board, { childList: true, subtree: true });
    return () => observer.disconnect();
  }, [boardRef, repairFocus]);

  return { onFocusCapture, onBlurCapture };
}

export function KanbanPageContent({ model }: KanbanPageContentProps): ReactElement {
  const boardRef = useRef<HTMLElement>(null);
  const { onFocusCapture, onBlurCapture } = useKanbanBoardFocusRepair(boardRef, model.columns);
  const { isBoardLoading, showBlockingLoader, showNoMatch, showEmptyBoard } =
    resolveBoardDisplayState(model);

  return (
    <section
      ref={boardRef}
      tabIndex={-1}
      aria-label="Kanban board"
      onFocusCapture={onFocusCapture}
      onBlurCapture={onBlurCapture}
      className="relative min-h-0 min-w-0 flex-1 outline-none focus-visible:ring-2 focus-visible:ring-ring"
      aria-busy={isBoardLoading}
    >
      {model.loadError ? (
        <p role="alert" className="p-4 text-sm text-destructive">
          {model.loadError}
        </p>
      ) : null}
      <KanbanBoardNoMatch
        visible={showNoMatch}
        onClear={() => {
          model.filter.onClear();
          // Clear filters hides itself, so focus moves to the board.
          boardRef.current?.focus();
        }}
      />
      {/*
        Keep lanes mounted so search changes retain their scroll position. A new workspace mounts
        new lanes, so its board starts at its first lane. The scroller is the containing block of
        the positioned content of its lanes, such as screen reader text, so that content scrolls
        with the lanes and does not widen the page.
      */}
      {showEmptyBoard ? (
        <KanbanBoardEmptyState
          onCreateTask={model.onCreateTask}
          isTaskCreationDisabled={model.isTaskCreationDisabled ?? false}
          onOpenKanbanSettings={model.onOpenKanbanSettings}
        />
      ) : (
        <div
          key={model.workspaceId}
          className={cn(
            "relative min-h-full w-full max-w-full overflow-x-auto overflow-y-visible transition-opacity duration-150",
            model.showHorizontalScrollbars === false && "hide-scrollbar",
            showBlockingLoader ? "opacity-0" : "opacity-100",
          )}
        >
          <TooltipProvider delayDuration={120}>
            <div className="flex min-h-full min-w-max items-start gap-4">
              {model.columns.map((column) => renderColumn(column, model))}
              {/* The end gutter: a scroller drops the right padding of its content, so the gap to
                  this empty item keeps the last lane off the window edge. */}
              <div aria-hidden="true" className="w-0 shrink-0 self-stretch" />
            </div>
          </TooltipProvider>
        </div>
      )}

      {showBlockingLoader ? (
        <KanbanBoardLoadingShell
          label={model.isSwitchingWorkspace ? "Switching repository..." : "Loading tasks..."}
          testId="kanban-loading-overlay"
        />
      ) : null}
    </section>
  );
}

type KanbanBoardNoMatchProps = {
  visible: boolean;
  onClear: () => void;
};

/**
 * The message and Clear filters when no loaded task matches. The live region stays mounted, so a
 * screen reader reads the message when it comes.
 */
function KanbanBoardNoMatch({ visible, onClear }: KanbanBoardNoMatchProps): ReactElement {
  return (
    <div className={cn(visible && "flex flex-col items-center gap-3 px-4 py-4 text-center")}>
      <p role="status" className="text-sm text-muted-foreground">
        {visible ? "No tasks match your search or filters" : null}
      </p>
      {visible ? (
        <Button type="button" variant="outline" onClick={onClear}>
          Clear filters
        </Button>
      ) : null}
    </div>
  );
}

type KanbanBoardEmptyStateProps = {
  onCreateTask?: (() => void) | undefined;
  isTaskCreationDisabled: boolean;
  onOpenKanbanSettings?: (() => void) | undefined;
};

/**
 * Shown when hidden empty columns leave no lanes on an unfiltered board.
 */
function KanbanBoardEmptyState({
  onCreateTask,
  isTaskCreationDisabled,
  onOpenKanbanSettings,
}: KanbanBoardEmptyStateProps): ReactElement {
  return (
    <div className="flex min-h-full w-full items-center justify-center pr-4">
      <div className="flex max-w-sm flex-col items-center gap-3 px-6 py-14 text-center">
        <span className="flex size-10 items-center justify-center rounded-full bg-muted text-muted-foreground">
          <Columns3 className="size-5" aria-hidden="true" />
        </span>
        <div className="flex flex-col gap-1">
          <h3 className="text-sm font-semibold text-foreground">No tasks to show</h3>
          <p className="text-sm text-muted-foreground">
            Empty columns are hidden. Create a task, or adjust Kanban settings to show empty columns
            or older Done tasks.
          </p>
        </div>
        {onCreateTask || onOpenKanbanSettings ? (
          <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
            {onCreateTask ? (
              <ShortcutButton
                shortcutId="new-task"
                type="button"
                disabled={isTaskCreationDisabled}
                onClick={onCreateTask}
              >
                <Plus data-icon="inline-start" aria-hidden="true" />
                New task
              </ShortcutButton>
            ) : null}
            {onOpenKanbanSettings ? (
              <Button type="button" variant="outline" onClick={onOpenKanbanSettings}>
                <SlidersHorizontal data-icon="inline-start" aria-hidden="true" />
                Kanban settings
              </Button>
            ) : null}
          </div>
        ) : null}
      </div>
    </div>
  );
}

type Column = KanbanPageContentModel["columns"][number];

function renderColumn(column: Column, model: KanbanPageContentModel): ReactElement | null {
  if (column.tasks.length === 0 && model.emptyColumnDisplay === "hidden") {
    return null;
  }

  if (column.tasks.length === 0 && model.emptyColumnDisplay === "collapsed") {
    return (
      <KanbanCollapsedColumn
        key={column.id}
        column={column}
        workflows={model.mixedBoard?.columnWorkflows.get(column.id) ?? null}
      />
    );
  }

  return (
    <KanbanColumn
      key={column.id}
      column={column}
      taskCardView={model.taskCardView}
      mixedBoard={model.mixedBoard}
      pendingState={model.pendingState}
      taskSessionsByTaskId={model.taskSessionsByTaskId}
      historicalSessionsByTaskId={model.historicalSessionsByTaskId}
      mergedTargetByTaskId={model.mergedTargetByTaskId}
      autoCloseFailureByTaskId={model.autoCloseFailureByTaskId}
      activeTaskSessionContextByTaskId={model.activeTaskSessionContextByTaskId}
      taskActivityStateByTaskId={model.taskActivityStateByTaskId}
      onOpenDetails={model.onOpenDetails}
    />
  );
}
