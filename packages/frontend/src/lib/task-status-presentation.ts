import type { SharedBoardState, WorkflowTone } from "@openducktor/contracts";
import {
  statusTone,
  type TaskStatusTone,
} from "@openducktor/frontend-core/tasks/presentation/task-status-presentation";

/**
 * The surfaces of a board lane. A light lane takes a wash and an edge of its hue. A dark lane has no fill
 * and a faint outline, because a dark or faint hue looks dark and dull on a dark page. Its hue shows in the
 * accent bar and in the edge and text of its count. A dark empty lane is a faint dashed outline.
 */
type KanbanLaneTheme = {
  boardSurfaceClass: string;
  headerSurfaceClass: string;
  headerAccentClass: string;
  collapsedAccentClass?: string;
  countBadgeClass: string;
  emptyStateClass: string;
};

/** The lanes of the board loading shell, before any board state is known. */
export const LOADING_LANE_THEME: KanbanLaneTheme = {
  boardSurfaceClass: "border-border/90 dark:border-board-lane-border bg-pane/55",
  headerSurfaceClass: "bg-pane/70",
  headerAccentClass: "bg-muted/0",
  countBadgeClass: "border-input bg-card text-foreground dark:bg-transparent",
  emptyStateClass:
    "border-input/80 bg-card/70 text-muted-foreground dark:border-board-lane-empty-border dark:bg-board-lane-empty dark:text-board-lane-empty-foreground",
};

const TASK_STATUS_PRESENTATION = {
  neutral: {
    laneTheme: {
      boardSurfaceClass: "border-border/90 dark:border-board-lane-border bg-pane/60",
      headerSurfaceClass: "bg-pane/80",
      headerAccentClass: "bg-muted/0",
      collapsedAccentClass: "bg-faint-45",
      countBadgeClass: "border-input bg-card text-foreground dark:bg-transparent",
      emptyStateClass:
        "border-input bg-card/80 text-muted-foreground dark:border-board-lane-empty-border dark:bg-board-lane-empty dark:text-board-lane-empty-foreground",
    },
  },
  pending: {
    laneTheme: {
      boardSurfaceClass:
        "border-violet-200/90 dark:border-lane-pending-border bg-violet-50/55 dark:bg-lane-pending-surface",
      headerSurfaceClass: "bg-violet-50/75 dark:bg-pending-surface/80",
      headerAccentClass: "bg-violet-500",
      countBadgeClass:
        "border-violet-300 bg-card text-violet-700 dark:border-pending-border dark:bg-transparent dark:text-violet-300",
      emptyStateClass:
        "border-violet-300 bg-card/80 text-violet-700 dark:border-board-lane-empty-border dark:bg-board-lane-empty dark:text-board-lane-empty-foreground",
    },
  },
  info: {
    laneTheme: {
      boardSurfaceClass:
        "border-sky-200/90 dark:border-lane-info-border bg-sky-50/55 dark:bg-lane-info-surface",
      headerSurfaceClass: "bg-sky-50/75 dark:bg-info-surface/80",
      headerAccentClass: "bg-sky-500",
      countBadgeClass:
        "border-sky-300 bg-card text-sky-700 dark:border-info-border dark:bg-transparent dark:text-sky-300",
      emptyStateClass:
        "border-sky-300 bg-card/80 text-sky-700 dark:border-board-lane-empty-border dark:bg-board-lane-empty dark:text-board-lane-empty-foreground",
    },
  },
  warning: {
    laneTheme: {
      boardSurfaceClass:
        "border-amber-200/90 dark:border-lane-warning-border bg-amber-50/55 dark:bg-lane-warning-surface",
      headerSurfaceClass: "bg-amber-50/75 dark:bg-warning-surface/80",
      headerAccentClass: "bg-amber-500",
      countBadgeClass:
        "border-amber-300 bg-card text-amber-700 dark:border-warning-border dark:bg-transparent dark:text-amber-300",
      emptyStateClass:
        "border-amber-300 bg-card/80 text-amber-700 dark:border-board-lane-empty-border dark:bg-board-lane-empty dark:text-board-lane-empty-foreground",
    },
  },
  destructive: {
    laneTheme: {
      boardSurfaceClass:
        "border-rose-200/90 dark:border-lane-destructive-border bg-rose-50/55 dark:bg-lane-destructive-surface",
      headerSurfaceClass: "bg-rose-50/75 dark:bg-destructive-surface/80",
      headerAccentClass: "bg-rose-500",
      countBadgeClass:
        "border-rose-300 bg-card text-rose-700 dark:border-destructive-border dark:bg-transparent dark:text-rose-300",
      emptyStateClass:
        "border-rose-300 bg-card/80 text-rose-700 dark:border-board-lane-empty-border dark:bg-board-lane-empty dark:text-board-lane-empty-foreground",
    },
  },
  review: {
    laneTheme: {
      boardSurfaceClass:
        "border-indigo-200/90 dark:border-lane-review-border bg-indigo-50/55 dark:bg-lane-review-surface",
      headerSurfaceClass: "bg-indigo-50/75 dark:bg-review-surface/80",
      headerAccentClass: "bg-indigo-500",
      countBadgeClass:
        "border-indigo-300 bg-card text-indigo-700 dark:border-review-border dark:bg-transparent dark:text-indigo-300",
      emptyStateClass:
        "border-indigo-300 bg-card/80 text-indigo-700 dark:border-board-lane-empty-border dark:bg-board-lane-empty dark:text-board-lane-empty-foreground",
    },
  },
  approval: {
    laneTheme: {
      boardSurfaceClass:
        "border-cyan-200/90 dark:border-lane-approval-border bg-cyan-50/55 dark:bg-lane-approval-surface",
      headerSurfaceClass: "bg-cyan-50/75 dark:bg-approval-surface/80",
      headerAccentClass: "bg-cyan-500",
      countBadgeClass:
        "border-cyan-300 bg-card text-cyan-700 dark:border-approval-border dark:bg-transparent dark:text-cyan-300",
      emptyStateClass:
        "border-cyan-300 bg-card/80 text-cyan-700 dark:border-board-lane-empty-border dark:bg-board-lane-empty dark:text-board-lane-empty-foreground",
    },
  },
  success: {
    laneTheme: {
      boardSurfaceClass:
        "border-green-200/90 dark:border-lane-success-border bg-green-50/55 dark:bg-lane-success-surface",
      headerSurfaceClass: "bg-green-50/75 dark:bg-success-surface/80",
      headerAccentClass: "bg-green-500",
      countBadgeClass:
        "border-green-300 bg-card text-green-700 dark:border-success-border dark:bg-transparent dark:text-green-300",
      emptyStateClass:
        "border-green-300 bg-card/80 text-green-700 dark:border-board-lane-empty-border dark:bg-board-lane-empty dark:text-board-lane-empty-foreground",
    },
  },
} satisfies Record<WorkflowTone, { laneTheme: KanbanLaneTheme }>;

/** The one style of a task status badge, from the badge tokens of its status family. */
const STATUS_TONE_BADGE_CLASS_NAMES = {
  neutral:
    "font-semibold border-neutral-badge-border bg-neutral-badge text-neutral-badge-foreground",
  pending:
    "font-semibold border-pending-badge-border bg-pending-badge text-pending-badge-foreground",
  info: "font-semibold border-info-badge-border bg-info-badge text-info-badge-foreground",
  warning:
    "font-semibold border-warning-badge-border bg-warning-badge text-warning-badge-foreground",
  destructive:
    "font-semibold border-destructive-badge-border bg-destructive-badge text-destructive-badge-foreground",
  review: "font-semibold border-review-badge-border bg-review-badge text-review-badge-foreground",
  approval:
    "font-semibold border-approval-badge-border bg-approval-badge text-approval-badge-foreground",
  success:
    "font-semibold border-success-badge-border bg-success-badge text-success-badge-foreground",
} satisfies Record<TaskStatusTone, string>;

export const toneBadgeClassName = (tone: TaskStatusTone): string =>
  STATUS_TONE_BADGE_CLASS_NAMES[tone];

export const statusBadgeClassName = (status: SharedBoardState): string =>
  toneBadgeClassName(statusTone(status));

export const laneTheme = (tone: WorkflowTone): KanbanLaneTheme =>
  TASK_STATUS_PRESENTATION[tone].laneTheme;
