import {
  AGENT_SESSION_BACKGROUND_DOT_CLASS,
  AGENT_SESSION_BACKGROUND_TEXT_CLASS,
} from "@/lib/agent-session-background-styles";
import { AGENT_WORKFLOW_TONE_ICON_CLASSES } from "@/lib/agent-workflow-styles";
import { cn } from "@/lib/utils";
import {
  type SessionEntryDotTone,
  type SessionEntryTitleTone,
  isSessionEntryWaitingOnBackground,
  sessionEntryIconTone,
} from "@openducktor/frontend-core/sessions/navigation/session-entry-presentation";
import type {
  SessionNavigationEntry,
  SessionNavigationGroupId,
} from "@openducktor/frontend-core/sessions/navigation/session-navigation-read-model";

export const SESSION_GROUP_ICON_CLASSES = {
  needs_you: "text-warning-accent",
  running: "text-info-accent",
  recent: "text-sidebar-muted-foreground",
  snoozed: "text-sidebar-muted-foreground",
} satisfies Record<SessionNavigationGroupId, string>;

export const SESSION_GROUP_COUNT_CLASSES = {
  needs_you: "bg-warning-surface text-warning-muted",
  running: "bg-info-surface text-info-muted",
  recent: "bg-muted text-sidebar-foreground",
  snoozed: "bg-muted text-sidebar-foreground",
} satisfies Record<SessionNavigationGroupId, string>;

/** The read state dots. A running session shows the running dot instead. */
export const SESSION_DOT_CLASSES = {
  input_unread: "bg-status-input-unread",
  input_read: "bg-status-input-read",
  running: "bg-status-running",
  background: AGENT_SESSION_BACKGROUND_DOT_CLASS,
  unread: "bg-status-unread",
  read: "bg-status-read",
} satisfies Record<SessionEntryDotTone, string>;

/** The title shows attention when the session needs you, and dims when it is read. */
export const SESSION_TITLE_CLASSES = {
  attention: "text-warning-muted",
  attention_read: "text-warning-read-foreground",
  read: "text-sidebar-read-foreground",
  default: "text-foreground",
} satisfies Record<SessionEntryTitleTone, string>;

/**
 * Task role colors follow the workflow rail. Known attention always keeps its warning cue, dimmer
 * when the row does not show at full strength, as its title.
 */
export const sessionEntryIconClassName = (
  entry: SessionNavigationEntry,
  fullStrength: boolean,
): string => {
  const tone = sessionEntryIconTone(entry, fullStrength);
  if (tone === "attention") return "text-warning-muted";
  if (tone === "attention_read") return "text-warning-read-foreground";
  if (tone === "muted") return "text-sidebar-muted-foreground";
  if (tone === "background") return AGENT_SESSION_BACKGROUND_TEXT_CLASS;
  return AGENT_WORKFLOW_TONE_ICON_CLASSES[tone];
};

/** The edge of a row at rest. The dark theme sets its width to 0, so only a viewed row has one. */
const REST_RING = "ring-(length:--session-row-ring)";

/**
 * A selection strengthens its section's surface instead of replacing its state color. A running
 * session that waits on background tasks keeps a running surface in the calmer violet Background
 * colors. The theme sets the edge width, the shadow, and the fills of a row. A dark row at rest has
 * no edge and no fill, and the viewed row takes the tint of its state. A list row keeps its hover
 * fill while the pointer is on its actions.
 */
export const sessionEntrySurfaceClassName = (
  entry: SessionNavigationEntry,
  selected: boolean,
): string => {
  const frame = "shadow-(--session-row-shadow) ring-inset focus-visible:ring-3";
  if (entry.attention.length > 0) {
    return cn(
      frame,
      "text-warning-surface-foreground focus-visible:ring-warning-ring",
      selected
        ? "bg-warning-surface-selected ring-3 ring-warning-accent hover:bg-warning-surface-selected"
        : `bg-warning-surface ${REST_RING} ring-warning-border hover:bg-warning-surface-hover group-hover/session-row:bg-warning-surface-hover`,
    );
  }
  if (isSessionEntryWaitingOnBackground(entry)) {
    return cn(
      frame,
      "text-pending-surface-foreground focus-visible:ring-pending-ring",
      selected
        ? "bg-pending-surface-selected ring-3 ring-pending-accent hover:bg-pending-surface-selected"
        : `bg-pending-surface ${REST_RING} ring-pending-border hover:bg-session-row-pending-hover group-hover/session-row:bg-session-row-pending-hover`,
    );
  }
  if (entry.status.kind === "running") {
    return cn(
      frame,
      "text-info-surface-foreground focus-visible:ring-info-ring",
      selected
        ? "bg-info-surface-selected ring-3 ring-info-accent hover:bg-info-surface-selected"
        : `bg-info-surface ${REST_RING} ring-info-border hover:bg-session-row-info-hover group-hover/session-row:bg-session-row-info-hover`,
    );
  }
  return cn(
    frame,
    "text-sidebar-foreground focus-visible:ring-sidebar-ring",
    selected
      ? "bg-session-row-selected ring-3 ring-sidebar-foreground hover:bg-session-row-selected"
      : `bg-sidebar ${REST_RING} ring-sidebar-border hover:bg-session-row-hover group-hover/session-row:bg-session-row-hover`,
  );
};

/** The workspace name of a row. On the amber surface of a session that needs you, it is stronger. */
export const sessionEntryWorkspaceClassName = (entry: SessionNavigationEntry): string =>
  entry.attention.length > 0 ? "text-sidebar-foreground" : "text-sidebar-muted-foreground";

/**
 * The read state of a row, in every theme and for every kind of row: a session that you did not
 * read has a bold title and a bold icon, and a read one has a medium title and a regular icon.
 */
export const sessionEntryTitleWeightClassName = (unread: boolean): string =>
  unread ? "font-bold" : "font-medium";

/** The stroke width of the icon of a row, from its read state. */
export const sessionEntryIconStrokeWidth = (unread: boolean): number => (unread ? 2.75 : 2);

/** The surface classes of a session row. */
export const sessionRowClassName = (entry: SessionNavigationEntry, isSelected: boolean): string =>
  cn(
    "relative flex w-full min-w-0 flex-col rounded-md px-2.5 py-1.5 text-left outline-none",
    sessionEntrySurfaceClassName(entry, isSelected),
  );

/** The actions replace the time but sit beside attention badges. */
export const sessionRowMetadataClassName = (
  needsAttention: boolean,
  actionCount: number,
): string => {
  if (needsAttention) {
    return cn(
      "flex shrink-0",
      actionCount === 1 && "group-hover/session-row:pr-7",
      actionCount === 2 && "group-hover/session-row:pr-13",
    );
  }
  return cn(
    "flex shrink-0 justify-end",
    actionCount === 2 ? "min-w-12" : "min-w-5",
    actionCount > 0 &&
      "group-hover/session-row:invisible group-has-[[data-row-action][aria-expanded=true]]/session-row:invisible",
  );
};
