// The session list of the sidebar: session-navigation-list.tsx and session-navigation-rail.tsx
// show the same entries in four groups. Sources: session-navigation-read-model.ts for the groups,
// session-navigation-parts.tsx for the dot and the attention pills, and
// workspace-activity-badges.ts of packages/frontend-core for the badges of the workspace rail.
import type { RuntimeKind } from "../../sample/models";
import type { WorkspaceName } from "../../sample/workspace";
import { type KeyLabels, type KeyPlatform, keyPlatform } from "../keys";
import type { DotState, LaneId, RoleId } from "../vocabulary";

/** The groups in the order of the list. */
const NAV_GROUPS = ["needs_you", "running", "recent", "snoozed"] as const;
export type NavGroupId = (typeof NAV_GROUPS)[number];

const NAV_GROUP_LABELS = {
  needs_you: "Needs you",
  running: "Running",
  recent: "Recent",
  snoozed: "Snoozed",
} satisfies Record<NavGroupId, string>;

/** The workflow tone of a task session, which colors its role icon as the workflow rail does. */
export type NavTone = "in_progress" | "done" | "available" | "rejected" | "waiting_input";

/** Why a session needs you. */
export type Attention = "Question" | "Permission" | "Blocked";

/**
 * The snooze of a session. `left` is the time until it wakes, as sessionSnoozeTimeLeft writes it,
 * such as 45m, 3h, or 2d. An indefinite snooze has no time.
 */
type NavSnooze = { left: string | null };

/** The groups that start folded: SESSION_NAVIGATION_GROUPS_FOLDED_AT_START of the read model. */
const FOLDED_AT_START: readonly NavGroupId[] = ["snoozed"];

/** A session in the list: a task session with its role, or a chat. */
export type NavEntry = {
  /** The name that the scenes use to find the entry. */
  id: string;
  workspace: WorkspaceName;
  title: string;
  /**
   * The runtime of the session, which the row shows. A draft that keeps the default model of the
   * repository has none, as session-navigation-read-model.ts gives it no runtime.
   */
  runtime?: RuntimeKind | undefined;
  /**
   * The runtime that a later step gives the session: the runtime of a new session, or the runtime
   * that a handoff moves the session to. The markup holds its icon hidden.
   */
  laterRuntime?: RuntimeKind;
  /** A task session. A chat has no role, no task status, and no tone. */
  role?: RoleId;
  status?: LaneId;
  tone?: NavTone;
  /** A scene clears the attention when you answer. */
  attention?: Attention | undefined;
  running?: boolean;
  unread?: boolean;
  /** The short time of a settled session, such as 6m. */
  time?: string;
  selected?: boolean;
  /** You snoozed the session, so it shows in Snoozed until it wakes or needs you. */
  snooze?: NavSnooze | undefined;
  /**
   * The row has the snooze button of session-row-snooze-button.tsx, which takes the place of the
   * time while the row has `data-hover` or the button has `data-open`.
   */
  snoozable?: boolean;
  /** The session runs a repository action or another command in a terminal. */
  commands?: boolean;
  /**
   * A new workspace session: its draft before the first message, or the session while it starts.
   * The row shows the Draft or the Starting badge, and a draft shows the icon of a new session.
   */
  draft?: DraftState | undefined;
  /** The session does not show yet, or no longer shows, so the markup hides it. */
  later?: boolean;
};

/** The state of a new workspace session in the list. */
export type DraftState = "draft" | "starting";

/** The badge labels of a new workspace session, from session-navigation-list.tsx. */
export const DRAFT_LABELS = {
  draft: "Draft",
  starting: "Starting",
} as const satisfies Record<DraftState, string>;

/**
 * The fields of an entry that a scene changes. A new session gets its title from its message, and
 * its runtime when the host saves it.
 */
export type NavPatch = Partial<Omit<NavEntry, "id" | "workspace" | "laterRuntime" | "role">>;

/** A session that needs you goes first, also when you snoozed it. A snoozed one can still run. */
export function navGroup(entry: NavEntry): NavGroupId {
  if (entry.attention) return "needs_you";
  if (entry.snooze) return "snoozed";
  return entry.running ? "running" : "recent";
}

/** A group of the list. Needs you and Running show also when they are empty. */
export type NavGroupView = {
  group: NavGroupId;
  label: string;
  entries: NavEntry[];
  /** The number of entries that show. A later entry does not count. */
  count: number;
  hidden: boolean;
};

/** The groups of the list, with their entries in the order of `entries`. */
export function navGroupViews(entries: readonly NavEntry[]): NavGroupView[] {
  return NAV_GROUPS.map((group) => {
    const members = entries.filter((entry) => navGroup(entry) === group);
    const count = members.filter((entry) => !entry.later).length;
    const hidden = (group === "recent" || group === "snoozed") && count === 0;
    return { group, label: NAV_GROUP_LABELS[group], entries: members, count, hidden };
  });
}

/** The dot of an entry. Attention comes first, then a running session, then the read state. */
export function navDot(entry: NavEntry): DotState {
  if (entry.attention) return entry.unread === false ? "input-read" : "input";
  if (entry.running) return "running";
  return entry.unread ? "unread" : "read";
}

/** The color of the row icon: attention first, then the workflow tone, then a running chat. */
export function navTone(entry: NavEntry): NavTone | undefined {
  if (entry.attention) return "waiting_input";
  if (entry.tone) return entry.tone;
  return entry.running ? "in_progress" : undefined;
}

/** The time of a row: the time until a snoozed session wakes. One that needs you or runs has none. */
export function navTime(entry: NavEntry): string | undefined {
  if (entry.attention) return undefined;
  if (entry.snooze) return entry.snooze.left ?? undefined;
  return entry.running ? undefined : entry.time;
}

/** The sessions of the sidebar, the scope of the list, and the groups that show collapsed. */
export type NavData = {
  scope: "current" | "all";
  entries: readonly NavEntry[];
  /** The folded groups. The default folds Snoozed, as the app does at its start. */
  collapsed?: readonly NavGroupId[];
  /**
   * The groups that the full sidebar leaves out, such as Recent in a short window. The scene still
   * moves sessions in and out of them.
   */
  omitted?: readonly NavGroupId[];
  /**
   * The session rows and the workspace tiles have their position hints, which show while the
   * window has `data-hints`, as the visitor holds Mod.
   */
  hints?: boolean;
};

/** The groups of the list that show folded. */
export const foldedGroups = (nav: NavData): readonly NavGroupId[] =>
  nav.collapsed ?? FOLDED_AT_START;

/**
 * The position of each session that shows, in the order of the sidebar and without the collapsed
 * groups, as numberedEntries of workspace-sidebar.tsx counts them. The first session is 1.
 */
export function navPositions(nav: NavData): ReadonlyMap<string, number> {
  const collapsed = foldedGroups(nav);
  const shown = navGroupViews(nav.entries)
    .filter((view) => !collapsed.includes(view.group))
    .flatMap((view) => view.entries.filter((entry) => !entry.later));
  return new Map(shown.map((entry, index) => [entry.id, index + 1]));
}

/** The Shift key in a position hint of a workspace. */
const SHIFT = { mac: "⇧", pc: "Shift" } as const satisfies Record<KeyPlatform, string>;

/**
 * The text of a position hint with the default keys, as PositionHint of position-hint.tsx writes
 * it: the digit of a session, and Shift with the digit of a workspace. A position after 10 has no
 * shortcut, so it shows its number.
 */
export function positionHint(
  family: "session" | "workspace",
  position: number,
  keys: KeyLabels,
): string {
  if (position > 10) return String(position);
  const digit = String(position % 10);
  return family === "workspace" ? `${SHIFT[keyPlatform(keys)]} ${digit}` : digit;
}

/** The badges of a workspace tile: a session waits for input, or a session runs. */
export type RailBadges = { input: boolean; running: boolean };

/**
 * The badges of the tile of `workspace`. A session that waits does not count as running. The
 * sample has no session outside the lists, so the badges follow the entries that show.
 */
export function railBadges(entries: readonly NavEntry[], workspace: WorkspaceName): RailBadges {
  const shown = entries.filter((entry) => !entry.later && entry.workspace === workspace);
  return {
    input: shown.some((entry) => entry.attention),
    running: shown.some((entry) => entry.running && !entry.attention),
  };
}

/** Whether you did not read the session: a session that needs you is unread until you read it. */
export const navUnread = (entry: NavEntry): boolean =>
  entry.attention ? entry.unread !== false : Boolean(entry.unread);
