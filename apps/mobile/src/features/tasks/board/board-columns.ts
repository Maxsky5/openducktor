import { type ResolvedTaskCard as TaskCard } from "@openducktor/workflows";
import { TASK_CLOSED_STATE, type KanbanEmptyColumnDisplay } from "@openducktor/contracts";
import type { KanbanColumn, KanbanColumnId } from "@openducktor/workflows";

/**
 * The short name of each lane in the phone lane rail, where a lane has about 44 points. The lane
 * header under the rail shows the full desktop title.
 */
/** A board column as the app shows it. */
export type BoardColumn = {
  id: KanbanColumnId;
  title: string;
  shortLabel: string;
  /** The column of the core `closed` state, which keeps Done tasks for the host setting. */
  closed: boolean;
  acceptsNewTask?: boolean;
  tone: KanbanColumn["tone"];
  tasks: TaskCard[];
  /** The host Kanban setting shows this empty column as a narrow marker. */
  collapsed: boolean;
  /** Why an empty column is empty, when the filters or the Done setting explain it. */
  emptyMessage: string | null;
};

type BuildBoardColumnsInput = {
  /** All board tasks, in their display order within each column. */
  columns: readonly KanbanColumn[];
  /** The tasks to keep when the search or a filter is active. */
  matchingTasks?: readonly TaskCard[] | undefined;
  emptyColumnDisplay: KanbanEmptyColumnDisplay;
  /** How many days the host keeps Done tasks on the board. Zero hides them. */
  doneVisibleDays: number;
  creationStateId?: string | null;
};

const doneEmptyMessage = (doneVisibleDays: number): string => {
  if (doneVisibleDays === 0) {
    return "The host Kanban setting hides Done tasks. Change it in the desktop or web app.";
  }
  const days = doneVisibleDays === 1 ? "1 day" : `${doneVisibleDays} days`;
  return `Done tasks show here for ${days} after they close.`;
};

const emptyMessage = (
  column: KanbanColumn,
  {
    doneVisibleDays,
    matchingTasks,
  }: Pick<BuildBoardColumnsInput, "doneVisibleDays" | "matchingTasks">,
): string | null => {
  if (matchingTasks) return "No task in this lane matches the search and filters.";
  if (column.id === TASK_CLOSED_STATE) return doneEmptyMessage(doneVisibleDays);
  return null;
};

/**
 * The visible columns. Empty columns follow the host Kanban setting: they show, collapse, or
 * hide. The host keeps Done tasks for its Done visibility setting, so the Done column shows only
 * the tasks that the host returns.
 */
export const buildBoardColumns = (input: BuildBoardColumnsInput): BoardColumn[] => {
  const matchingIds = input.matchingTasks && new Set(input.matchingTasks.map((task) => task.id));
  return input.columns.flatMap((column) => {
    const tasks = matchingIds
      ? column.tasks.filter((task) => matchingIds.has(task.id))
      : column.tasks;
    const empty = tasks.length === 0;
    if (empty && input.emptyColumnDisplay === "hidden") return [];
    return [
      {
        id: column.id,
        title: column.title,
        shortLabel: column.shortLabel ?? column.title,
        closed: column.id === TASK_CLOSED_STATE,
        acceptsNewTask: column.id === input.creationStateId,
        tone: column.tone,
        tasks,
        collapsed: empty && input.emptyColumnDisplay === "collapsed",
        emptyMessage: empty ? emptyMessage(column, input) : null,
      },
    ];
  });
};

/** The column to show on a phone: the chosen one while it is visible, else the first one. */
export const resolveSelectedColumnId = (
  columns: readonly BoardColumn[],
  chosen: KanbanColumnId | null,
): KanbanColumnId | null => {
  if (chosen !== null && columns.some((column) => column.id === chosen)) return chosen;
  return columns[0]?.id ?? null;
};

/** The accessible name of a column choice, such as "In Progress, 3 tasks". */
export const columnChoiceLabel = (column: Pick<BoardColumn, "title" | "tasks">): string =>
  `${column.title}, ${column.tasks.length === 1 ? "1 task" : `${column.tasks.length} tasks`}`;
