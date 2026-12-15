import { RUNTIME_DESCRIPTORS_BY_KIND } from "@openducktor/contracts";
import { AGENT_SESSION_BACKGROUND_DESCRIPTION } from "../../lib/agent-session-activity-state";
import { isSessionEntryWaitingOnBackground } from "./session-entry-presentation";
import { sessionSnoozeText, sessionSnoozeTimeLeft } from "./session-snooze";
import { formatElapsedAgo, formatElapsedShort } from "../../lib/relative-time";
import { statusLabel } from "../../tasks/presentation/task-status-presentation";
import { taskNeedsInput, workflowRoleLabel } from "@openducktor/workflows";
import type {
  SessionNavigationAttentionReason,
  SessionNavigationEntry,
  SessionNavigationGroup,
  SessionNavigationGroupId,
  SessionNavigationSourceIssue,
} from "./session-navigation-read-model";

/** Text of session list rows. Both clients show the same words; icons and colors stay per client. */
export const SESSION_GROUP_LABELS = {
  needs_you: "Needs you",
  running: "Running",
  recent: "Recent",
  snoozed: "Snoozed",
} satisfies Record<SessionNavigationGroupId, string>;

const ISSUE_SOURCE_LABELS = {
  tasks: "Tasks could not load",
  task_sessions: "Task sessions could not load",
  workspace_sessions: "Workspace sessions could not load",
  side_chats: "Side chats could not load",
  snoozes: "Snoozed sessions could not load",
  subagents: "Subagents could not load",
  live_status: "Live status is unavailable",
} satisfies Record<SessionNavigationSourceIssue["source"], string>;

export const sessionSourceIssueText = (issue: SessionNavigationSourceIssue): string =>
  `${issue.workspace.workspaceName}: ${ISSUE_SOURCE_LABELS[issue.source]}. ${issue.message}`;

/**
 * The groups that a session list shows: Needs you and Running always, Recent and Snoozed only with
 * entries.
 */
export const visibleSessionNavigationGroups = (
  groups: readonly SessionNavigationGroup[],
): SessionNavigationGroup[] =>
  groups.filter(
    (group) => (group.id !== "recent" && group.id !== "snoozed") || group.entries.length > 0,
  );

/** The attention badges of a row. A blocked task shows its task status badge, not Blocked. */
export const visibleAttentionReasons = (
  entry: SessionNavigationEntry,
): SessionNavigationAttentionReason[] => {
  const taskIsBlocked = entry.context.kind === "task" && taskNeedsInput(entry.context.task);
  return entry.attention.filter((reason) => reason !== "blocked" || !taskIsBlocked);
};

export const ATTENTION_REASON_LABELS = {
  question: "Question",
  permission: "Permission",
  blocked: "Blocked",
} satisfies Record<SessionNavigationAttentionReason, string>;

/** A task target in the list is a blocked task without a saved session. */
export const sessionEntryTypeLabel = (entry: SessionNavigationEntry): string => {
  if (entry.target.kind === "task_session") return "Task session";
  if (entry.target.kind === "workspace_session") return "Workspace session";
  if (entry.target.kind === "workspace_session_draft") return "Draft session";
  return "Blocked task";
};

export const sessionEntryRoleLabel = (entry: SessionNavigationEntry): string | null => {
  const target = entry.target;
  if (target.kind !== "task_session" || entry.context.kind !== "task") return null;
  return workflowRoleLabel(entry.context.task.taskWorkflow, target.role);
};

export const sessionEntryRuntimeLabel = (entry: SessionNavigationEntry): string | null =>
  entry.runtimeKind === null ? null : RUNTIME_DESCRIPTORS_BY_KIND[entry.runtimeKind].label;

const sessionEntryAttentionText = (entry: SessionNavigationEntry): string =>
  entry.attention.map((reason) => ATTENTION_REASON_LABELS[reason]).join(", ");

/** Live state for the floating card and accessible names. */
export const sessionEntryStatusText = (entry: SessionNavigationEntry): string => {
  const { status } = entry;
  if (entry.attention.length > 0) return `Needs you: ${sessionEntryAttentionText(entry)}`;
  if (isSessionEntryWaitingOnBackground(entry)) return AGENT_SESSION_BACKGROUND_DESCRIPTION;
  if (status.kind === "running") return "Running";
  if (status.kind === "checking") return "Checking status";
  if (status.kind === "unavailable") return `Status unavailable: ${status.reason}`;
  return status.failed ? "Last run failed" : "Idle";
};

export const sessionEntryTimeText = (entry: SessionNavigationEntry, now: number): string | null => {
  if (entry.time.kind === "activity") return `Active ${formatElapsedAgo(now - entry.time.at)}`;
  if (entry.time.kind === "none") return null;
  return `Started ${formatElapsedAgo(now - entry.time.at)}`;
};

/**
 * The short time of a row: the time left until a snoozed row wakes, no time for a running row,
 * which shows that it runs, else its activity time.
 */
export const sessionEntryShortTime = (
  entry: SessionNavigationEntry,
  now: number,
): string | null => {
  if (entry.snooze) return sessionSnoozeTimeLeft(entry.snooze, now);
  if (entry.status.kind === "running" || entry.time.kind === "none") return null;
  return formatElapsedShort(now - entry.time.at);
};

/** Reports whether the short time of a row is a start time, which rows show in italic. */
export const isSessionEntryStartTime = (entry: SessionNavigationEntry): boolean =>
  !entry.snooze && entry.time.kind === "started";

/** `now` dates the wake time of a snoozed row. Read it from the minute clock. */
export const sessionEntryAccessibleName = (entry: SessionNavigationEntry, now: number): string => {
  const role = sessionEntryRoleLabel(entry);
  const parts = [
    entry.title,
    role ? `${role} ${sessionEntryTypeLabel(entry)}` : sessionEntryTypeLabel(entry),
    entry.workspace.workspaceName,
    sessionEntryStatusText(entry),
  ];
  const runtime = sessionEntryRuntimeLabel(entry);
  if (entry.context.kind === "task")
    parts.push(`Task status: ${statusLabel(entry.context.task.sharedState)}`);
  if (runtime) parts.push(`${runtime} runtime`);
  if (entry.fault) parts.push(`Warning: ${entry.fault}`);
  if (entry.snooze) parts.push(sessionSnoozeText(entry.snooze, now));
  return parts.join(", ");
};
