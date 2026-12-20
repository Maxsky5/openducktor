import type {
  SessionNavigationEntry,
  SessionNavigationGroup,
} from "@openducktor/frontend-core/sessions/navigation/session-navigation-read-model";

// The names that `SessionMotionScope` reads to find the rows, headers, and groups that move.

type SessionGroupId = SessionNavigationGroup["id"];

/** The key of a row in its list and in its motion. A draft keeps it when it saves. */
export const sessionMotionKey = (entry: SessionNavigationEntry): string =>
  entry.listKey ?? entry.key;

/** Names an element that moves: `row:<key>` or `header:<group>`. */
export const MOTION_ATTRIBUTE = "data-session-motion";
/**
 * Names the session of a row: `entry:<key>`. A row that has no last place under its own name, such
 * as a task row that becomes a snoozed row, moves from the last place of its session.
 */
export const ENTRY_ATTRIBUTE = "data-session-motion-entry";
/** Names the section of a group. */
export const GROUP_ATTRIBUTE = "data-session-motion-group";

/** The attributes of a row that moves. */
export const rowMotionProps = (entry: SessionNavigationEntry) => ({
  [MOTION_ATTRIBUTE]: `row:${sessionMotionKey(entry)}`,
  [ENTRY_ATTRIBUTE]: `entry:${entry.key}`,
});
/** The attributes of the header of a group, which moves. */
export const headerMotionProps = (groupId: SessionGroupId) => ({
  [MOTION_ATTRIBUTE]: `header:${groupId}`,
});
/** The attributes of the section of a group. */
export const groupMotionProps = (groupId: SessionGroupId) => ({ [GROUP_ATTRIBUTE]: groupId });
