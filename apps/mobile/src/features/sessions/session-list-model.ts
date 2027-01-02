import { SESSION_MENU_LABELS } from "@openducktor/frontend-core/workspace-sessions/workspace-session-menu";
import { titleCase } from "@/features/workflow/start-session/start-form-model";
import {
  SESSION_GROUP_LABELS,
  sessionEntryAccessibleName,
  sessionEntryRoleLabel,
  visibleSessionNavigationGroups,
} from "@openducktor/frontend-core/sessions/navigation/session-navigation-entry-labels";
import {
  type SessionEntryDotTone,
  type SessionEntryIconTone,
  type SessionEntryTitleTone,
  isSessionEntryWaitingOnBackground,
  sessionEntryDotTone,
  sessionEntryIconTone,
  sessionEntryLocation,
  sessionEntryTitleTone,
} from "@openducktor/frontend-core/sessions/navigation/session-entry-presentation";
import { sessionAddressOfNavigationTarget } from "@openducktor/frontend-core/sessions/navigation/session-navigation-target";
import type {
  SessionNavigationEntry,
  SessionNavigationGroupId,
  SessionNavigationModel,
  SessionNavigationSourceIssue,
} from "@openducktor/frontend-core/sessions/navigation/session-navigation-read-model";
import { workspaceSessionIdentity } from "@openducktor/frontend-core/sessions/agent-orchestrator/session-read-model/workspace-session-records";
import {
  formatSessionWakeTime,
  SESSION_SNOOZE_LABELS,
  sessionEntrySnoozeAction,
  sessionSnoozeChoices,
} from "@openducktor/frontend-core/sessions/navigation/session-snooze";
import type { SidebarSessionGrouping } from "@openducktor/contracts";
import type { SessionGrouping } from "@openducktor/frontend-core/sessions/navigation/use-session-grouping";
import { type SessionRouteParams, sessionParams, workspaceSessionRoute } from "@/navigation/routes";
import type { desktopColors } from "@/theme/desktop-colors";
import { type ActionMenuItem, isActionMenuItemDisabled } from "@/ui/action-menu-item";
import type { IconName } from "@/ui/icon-names";

/** The name of a desktop theme color, as `theme.desktop` holds it. */
export type DesktopColorName = keyof (typeof desktopColors)["light"];

/** What the Sessions screen shows instead of its list, or `list`. */
export type SessionsScreenState =
  | "host_unavailable"
  | "loading"
  | "no_workspace"
  | "no_sessions"
  | "list";

const isSessionNavigationLoading = (
  model: Pick<SessionNavigationModel, "entryCount" | "isLoading" | "issues">,
): boolean => model.entryCount === 0 && model.isLoading && model.issues.length === 0;

/**
 * True when the first Sessions list can show: the workspace list, the grouping setting, and every
 * source of the model answered, and the model uses that grouping. The README gives the rule.
 */
export const isSessionsFirstLoadComplete = ({
  workspacesLoading,
  grouping,
  listGrouping,
  model,
}: {
  workspacesLoading: boolean;
  grouping: Pick<SessionGrouping, "grouping" | "pending">;
  /** The grouping that built the model. */
  listGrouping: SidebarSessionGrouping;
  model: Pick<SessionNavigationModel, "isLoading" | "liveLoadingWorkspaceIds">;
}): boolean =>
  !workspacesLoading &&
  !grouping.pending &&
  listGrouping === grouping.grouping &&
  !model.isLoading &&
  model.liveLoadingWorkspaceIds.length === 0;

/**
 * The state of the Sessions screen. The connection state explains an empty list while the host
 * is unavailable. The skeleton shows until the first load ends (`loaded`). Then a list that has
 * entries or source issues shows them.
 */
export const sessionsScreenState = ({
  hostUnavailable,
  loaded,
  workspaceCount,
  model,
}: {
  hostUnavailable: boolean;
  loaded: boolean;
  workspaceCount: number;
  model: Pick<SessionNavigationModel, "entryCount" | "isLoading" | "issues">;
}): SessionsScreenState => {
  const empty = model.entryCount === 0;
  if (hostUnavailable && (workspaceCount === 0 || empty)) return "host_unavailable";
  if (!loaded || isSessionNavigationLoading(model)) return "loading";
  // A host without an open workspace can still have a draft of an unused No project.
  if (workspaceCount === 0 && empty) return "no_workspace";
  return empty && model.issues.length === 0 ? "no_sessions" : "list";
};

/** One FlashList item. Group headers are items, so one list recycles every row. */
export type SessionListItem =
  | { type: "issue"; key: string; issue: SessionNavigationSourceIssue }
  | {
      type: "header";
      key: string;
      groupId: SessionNavigationGroupId;
      label: string;
      count: number;
      collapsed: boolean;
    }
  | {
      type: "entry";
      key: string;
      groupId: SessionNavigationGroupId;
      entry: SessionNavigationEntry;
    };

const searchText = (entry: SessionNavigationEntry): string => {
  const parts = [entry.title, entry.workspace.workspaceName, sessionEntryRoleLabel(entry) ?? ""];
  if (entry.context.kind === "task") parts.push(entry.context.task.id);
  else if (entry.context.kind === "workspace")
    parts.push(entry.context.session.executionTarget.workingDirectory);
  return parts.join(" ").toLowerCase();
};

/** True when the entry title, workspace, role, task ID, or chat folder holds the search. */
export const sessionMatchesQuery = (entry: SessionNavigationEntry, query: string): boolean => {
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return true;
  const text = searchText(entry);
  return words.every((word) => text.includes(word));
};

/**
 * Flattens the navigation model into list items, as the desktop session list: Needs you and
 * Running always, Recent and Snoozed when they have sessions. A collapsed group keeps its header.
 * A search shows only the groups with matches.
 */
export const buildSessionListItems = (
  model: SessionNavigationModel,
  options: { collapsed: ReadonlySet<SessionNavigationGroupId>; query: string },
): SessionListItem[] => {
  const searching = options.query.trim().length > 0;
  const items: SessionListItem[] = model.issues.map((issue) => ({
    type: "issue",
    key: `issue:${issue.workspace.workspaceId}:${issue.source}`,
    issue,
  }));
  for (const group of visibleSessionNavigationGroups(model.groups)) {
    const entries = searching
      ? group.entries.filter((entry) => sessionMatchesQuery(entry, options.query))
      : group.entries;
    if (searching && entries.length === 0) continue;
    const collapsed = options.collapsed.has(group.id);
    items.push({
      type: "header",
      key: `header:${group.id}`,
      groupId: group.id,
      label: SESSION_GROUP_LABELS[group.id],
      count: entries.length,
      collapsed,
    });
    if (collapsed) continue;
    for (const entry of entries) {
      items.push({ type: "entry", key: entry.key, groupId: group.id, entry });
    }
  }
  return items;
};

/** The number that the Sessions tab badge shows. */
export const sessionsNeedsYouCount = (model: SessionNavigationModel): number =>
  model.groups.find((group) => group.id === "needs_you")?.entries.length ?? 0;

export type SessionDestination =
  | { kind: "session"; params: SessionRouteParams }
  | { kind: "task"; workspaceId: string; taskId: string }
  | { kind: "draft"; workspaceId: string; draftId: string }
  /** A chat whose runtime session has not started has no conversation to open. */
  | { kind: "not_started" };

const hasPendingInput = (entry: SessionNavigationEntry): boolean =>
  entry.attention.includes("question") || entry.attention.includes("permission");

const sessionDestination = (
  entry: SessionNavigationEntry,
  params: SessionRouteParams,
): SessionDestination => {
  if (!hasPendingInput(entry)) return { kind: "session", params };
  const focused: SessionRouteParams = {
    ...params,
    focus: "pending-input",
    ...(entry.attentionChildId && { sideChatId: entry.attentionChildId }),
  };
  return { kind: "session", params: focused };
};

/**
 * Where a row opens. A session with pending input opens at that input. A Blocked task opens its
 * latest session, which the model already chose as the row target, or its task details when it
 * has no session.
 */
export const sessionEntryDestination = (entry: SessionNavigationEntry): SessionDestination => {
  const { target } = entry;
  if (target.kind === "task") {
    return { kind: "task", workspaceId: target.workspaceId, taskId: target.taskId };
  }
  if (target.kind === "workspace_session_draft") {
    return { kind: "draft", workspaceId: target.workspaceId, draftId: target.draftId };
  }
  if (target.kind === "task_session") {
    return sessionDestination(entry, {
      ...sessionParams(target.workspaceId, target.identity),
      title: entry.title,
      task: "1",
    });
  }
  const identity =
    entry.context.kind === "workspace" ? workspaceSessionIdentity(entry.context.session) : null;
  if (!identity) return { kind: "not_started" };
  return sessionDestination(entry, {
    ...sessionParams(target.workspaceId, identity),
    title: entry.title,
  });
};

/**
 * The params that a tap on the row gives to the session screen, or null for a row that must not
 * preload it. A hidden screen must not own a side chat.
 */
export const sessionPreloadParams = (entry: SessionNavigationEntry): SessionRouteParams | null => {
  const destination = sessionEntryDestination(entry);
  if (destination.kind !== "session" || destination.params.sideChatId) return null;
  // `openChat` opens a chat without pending input with the route of its record.
  return entry.context.kind === "workspace" && !destination.params.focus
    ? (workspaceSessionRoute(entry.workspace.workspaceId, entry.context.session)?.params ?? null)
    : destination.params;
};

/** What a screen reader hears for a row: its name, its active commands, and whether it is read or starts. */
export const sessionRowAccessibleLabel = (
  entry: SessionNavigationEntry,
  {
    commandCount,
    unread,
    starting,
    now,
  }: { commandCount: number; unread: boolean; starting: boolean; now: number },
): string => {
  const parts = [sessionEntryAccessibleName(entry, now)];
  if (commandCount > 0) {
    parts.push(`${commandCount} active ${commandCount === 1 ? "command" : "commands"}`);
  }
  if (unread) parts.push("Unread");
  if (starting) parts.push("Starting");
  return parts.join(", ");
};

/** The surface of a row, as the desktop session row: warning, running, or plain. */
export type SessionRowSurface = "attention" | "running" | "background" | "plain";

export const sessionRowSurface = (entry: SessionNavigationEntry): SessionRowSurface => {
  if (entry.attention.length > 0) return "attention";
  // A running session that waits on background tasks keeps a running surface in violet.
  if (isSessionEntryWaitingOnBackground(entry)) return "background";
  if (entry.status.kind === "running") return "running";
  return "plain";
};

/**
 * The desktop workflow icon colors (`AGENT_WORKFLOW_TONE_ICON_CLASSES`), the warning colors of a
 * session that needs you, and the muted sidebar color for a row without a workflow state.
 */
const ICON_COLORS = {
  attention: "warningMuted",
  attention_read: "warningReadForeground",
  in_progress: "infoMuted",
  done: "successIcon",
  available: "foreground",
  optional: "foreground",
  rejected: "rejectedMuted",
  waiting_input: "warningMuted",
  failed: "destructiveMuted",
  blocked: "mutedForeground",
  // A session that waits on background tasks: the calm violet of a pending state, not the sky of
  // a running reply.
  background: "pendingMuted",
  muted: "sidebarMutedForeground",
} as const satisfies Record<SessionEntryIconTone, DesktopColorName>;

const TITLE_COLORS = {
  attention: "warningMuted",
  attention_read: "warningReadForeground",
  read: "sidebarReadForeground",
  default: "foreground",
} as const satisfies Record<SessionEntryTitleTone, DesktopColorName>;

const DOT_COLORS = {
  input_unread: "statusInputUnread",
  input_read: "statusInputRead",
  running: "statusRunning",
  background: "pendingAccent",
  unread: "statusUnread",
  read: "statusRead",
} as const satisfies Record<SessionEntryDotTone, DesktopColorName>;

/**
 * The color of the role or chat icon of a row, by the shared session row rules. A session that
 * needs you keeps the color of its title.
 */
export const sessionEntryIconColor = (
  entry: SessionNavigationEntry,
  unread: boolean,
): DesktopColorName => ICON_COLORS[sessionEntryIconTone(entry, unread)];

/** The title color: warning when the session needs you, dimmed when it is read. */
export const sessionEntryTitleColor = (
  entry: SessionNavigationEntry,
  unread: boolean,
): DesktopColorName => TITLE_COLORS[sessionEntryTitleTone(entry, unread)];

/** The status dot: running, or the read state in the input colors when the session needs you. */
export const sessionEntryDotColor = (
  entry: SessionNavigationEntry,
  unread: boolean,
): DesktopColorName => DOT_COLORS[sessionEntryDotTone(entry, unread)];

/** A snooze choice: until a wake time, indefinitely, or a custom time. */
export type SessionSnoozeMenuAction = `snooze:${number}` | "snooze:indefinite" | "snooze:custom";

const SESSION_MENU_ACTIONS = [
  "move",
  "toggle_read",
  "rename",
  "copy_working_directory",
  "copy_external_session_id",
  "copy_session_link",
  "archive",
  "discard_draft",
  "wake",
  "snooze:indefinite",
  "snooze:custom",
] as const;

export type SessionMenuAction = (typeof SESSION_MENU_ACTIONS)[number] | SessionSnoozeMenuAction;

/**
 * The snooze choices at `now`, in the desktop order, with the wake time under each timed choice.
 * The ID of a timed choice holds its wake time, so the session wakes at the time that the menu
 * showed.
 */
export const sessionSnoozeMenuItems = (
  now: number,
): (ActionMenuItem & { id: SessionSnoozeMenuAction })[] =>
  sessionSnoozeChoices(now).map((choice) => {
    const title = titleCase(choice.label);
    if (choice.id === "custom") return { id: "snooze:custom", title };
    if (choice.wakeAt === null) return { id: "snooze:indefinite", title, command: true };
    return {
      id: `snooze:${choice.wakeAt}`,
      title,
      detail: formatSessionWakeTime(choice.wakeAt, now),
      command: true,
    };
  });

/**
 * Snooze session with its choices, or Wake session for a snoozed entry. A session that needs you
 * shows Snooze session as unavailable, with the reason under it.
 */
const snoozeMenuItem = (
  entry: SessionNavigationEntry,
  supported: boolean,
): (ActionMenuItem & { id: SessionMenuAction | "snooze" }) | null => {
  const action = sessionEntrySnoozeAction(entry, supported);
  if (action === null) return null;
  if (action.kind === "wake") {
    return {
      id: "wake",
      title: titleCase(SESSION_SNOOZE_LABELS.wake),
      icon: "alarm-clock-off",
      command: true,
    };
  }
  const item = {
    id: "snooze" as const,
    title: titleCase(SESSION_SNOOZE_LABELS.snooze),
    icon: "alarm-clock" as const,
    command: true,
  };
  if (action.unavailableReason !== null) {
    return { ...item, disabled: true, detail: action.unavailableReason };
  }
  return {
    ...item,
    submenu: {
      title: SESSION_SNOOZE_LABELS.snooze,
      items: () => sessionSnoozeMenuItems(Date.now()),
    },
  };
};

/**
 * The same actions and words as the desktop session menu, in the title case of the mobile menus,
 * as the session header menu. Chats can also be renamed or archived; drafts can only be discarded.
 */
export const sessionMenuItems = (
  entry: SessionNavigationEntry,
  unread: boolean,
  { snoozeSupported }: { snoozeSupported: boolean },
): (ActionMenuItem & { id: SessionMenuAction | "snooze" })[] => {
  if (entry.context.kind === "workspace_draft") {
    return [
      {
        id: "discard_draft",
        title: "Discard Draft",
        icon: "trash-2",
        destructive: true,
        disabled: entry.context.isStarting,
      },
    ];
  }
  const chat = entry.context.kind === "workspace";
  const location = sessionEntryLocation(entry);
  const items: (ActionMenuItem & { id: SessionMenuAction | "snooze" })[] = [
    {
      id: "toggle_read",
      title: titleCase(unread ? SESSION_MENU_LABELS.markRead : SESSION_MENU_LABELS.markUnread),
      icon: unread ? "mark-read" : "mark-unread",
    },
  ];
  if (chat) {
    items.push({ id: "rename", title: titleCase(SESSION_MENU_LABELS.rename), icon: "pencil" });
  }
  const snooze = snoozeMenuItem(entry, snoozeSupported);
  if (snooze) items.push(snooze);
  items.push(
    {
      id: "copy_working_directory",
      title: titleCase(SESSION_MENU_LABELS.copyWorkingDirectory),
      icon: "folder",
      disabled: location.workingDirectory === null,
    },
    {
      id: "copy_external_session_id",
      title: titleCase(SESSION_MENU_LABELS.copyExternalSessionId),
      icon: "copy",
      disabled: location.externalSessionId === null,
    },
    {
      id: "copy_session_link",
      title: titleCase(SESSION_MENU_LABELS.copySessionLink),
      icon: "link",
      disabled: sessionAddressOfNavigationTarget(entry.target) === null,
    },
  );
  if (chat) {
    items.push({
      id: "archive",
      title: titleCase(SESSION_MENU_LABELS.archive),
      icon: "archive",
    });
  }
  return items;
};

export type SessionSwipeAction = {
  id: "archive" | "discard_draft" | "snooze";
  icon: IconName;
  label: string;
};

export type SessionSwipeActions = {
  swipeLeft: SessionSwipeAction | null;
  swipeRight: SessionSwipeAction | null;
};

/** Swipe shortcuts use the same available actions as the long-press menu. */
export function sessionSwipeActions(
  items: readonly ActionMenuItem[],
  { starting, connected }: { starting: boolean; connected: boolean },
): SessionSwipeActions {
  const actions: SessionSwipeActions = { swipeLeft: null, swipeRight: null };
  if (starting) return actions;

  for (const item of items) {
    const { id, icon, submenu } = item;
    if (!icon || isActionMenuItemDisabled(item, !connected)) continue;
    if (id === "archive" || id === "discard_draft") {
      actions.swipeLeft = { id, icon, label: id === "archive" ? "Archive" : "Discard" };
    } else if (id === "snooze" && submenu) {
      actions.swipeRight = { id, icon, label: "Snooze" };
    }
  }
  return actions;
}

/** The menu reports the item ID as a string. */
export const parseSessionMenuAction = (id: string): SessionMenuAction | null => {
  const wakeAt = /^snooze:(\d+)$/.exec(id)?.[1];
  if (wakeAt !== undefined) return `snooze:${Number(wakeAt)}`;
  return SESSION_MENU_ACTIONS.find((action) => action === id) ?? null;
};

/**
 * The wake time of a snooze action: a time, or null for an indefinite snooze.
 * Custom has no wake time until the user picks one.
 */
export const snoozeActionWakeAt = (
  action: Exclude<SessionSnoozeMenuAction, "snooze:custom">,
): number | null =>
  action === "snooze:indefinite" ? null : Number(action.slice("snooze:".length));

export const isSessionSnoozeMenuAction = (
  action: SessionMenuAction,
): action is SessionSnoozeMenuAction => action.startsWith("snooze:");
