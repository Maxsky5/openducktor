import type { SessionAddress, TerminalContext } from "@openducktor/contracts";
import type { WorkflowStepTone } from "../../types/agent-workflow";
import type { SessionNavigationEntry } from "./session-navigation-read-model";
import { sessionAddressOfNavigationTarget } from "./session-navigation-target";

/**
 * The state of the role or chat icon of a session row: the attention of a session that needs you,
 * at full strength or read, a workflow tone, or muted. Each client maps the tone to its own color.
 */
export type SessionEntryIconTone =
  | WorkflowStepTone
  | "attention"
  | "attention_read"
  | "background"
  | "muted";

/** A running session that waits on background tasks. It shows the Background style of Running. */
export const isSessionEntryWaitingOnBackground = (entry: SessionNavigationEntry): boolean =>
  entry.status.kind === "running" && entry.status.waitingOnBackground === true;

/**
 * Task role icons follow the workflow rail. Known attention always keeps its warning cue, dimmer
 * when the row does not show at full strength, as its title.
 */
export const sessionEntryIconTone = (
  entry: SessionNavigationEntry,
  fullStrength: boolean,
): SessionEntryIconTone => {
  if (entry.attention.length > 0) return fullStrength ? "attention" : "attention_read";
  if (entry.status.kind === "checking" || entry.status.kind === "unavailable") return "muted";
  if (entry.workflowTone !== null) return entry.workflowTone;
  if (isSessionEntryWaitingOnBackground(entry)) return "background";
  if (entry.status.kind === "running") return "in_progress";
  if (entry.status.failed) return "failed";
  return "muted";
};

/** The state of a session row title. */
export type SessionEntryTitleTone = "attention" | "attention_read" | "read" | "default";

/**
 * The title shows attention when the session needs you, and dims when it is read: a read session
 * that needs you keeps its attention in a dimmer color.
 */
export const sessionEntryTitleTone = (
  entry: SessionNavigationEntry,
  unread: boolean,
): SessionEntryTitleTone => {
  if (entry.attention.length > 0) return unread ? "attention" : "attention_read";
  if (entry.status.kind === "settled" && !unread) return "read";
  return "default";
};

/** The state of the status dot of a session row. */
export type SessionEntryDotTone =
  | "input_unread"
  | "input_read"
  | "running"
  | "background"
  | "unread"
  | "read";

/**
 * The dot shows the read state in the input colors when the session needs you, else running, in
 * its Background style while the session waits on background tasks.
 */
export const sessionEntryDotTone = (
  entry: SessionNavigationEntry,
  unread: boolean,
): SessionEntryDotTone => {
  if (entry.attention.length > 0) return unread ? "input_unread" : "input_read";
  if (isSessionEntryWaitingOnBackground(entry)) return "background";
  if (entry.status.kind === "running") return "running";
  return unread ? "unread" : "read";
};

/** The working directory and runtime session ID of an entry, for the copy actions. */
export type SessionEntryLocation = {
  workingDirectory: string | null;
  externalSessionId: string | null;
};

export const sessionEntryLocation = (entry: SessionNavigationEntry): SessionEntryLocation => {
  if (entry.context.kind === "workspace") {
    const { session } = entry.context;
    return {
      workingDirectory: session.executionTarget.workingDirectory,
      externalSessionId: session.externalSessionId,
    };
  }
  const identity = entry.target.kind === "task_session" ? entry.target.identity : null;
  return {
    workingDirectory: identity?.workingDirectory ?? null,
    externalSessionId: identity?.externalSessionId ?? null,
  };
};

/** The address of the session of an entry, or null for a draft or a task without a session. */
export const sessionEntryAddress = (entry: SessionNavigationEntry): SessionAddress | null =>
  sessionAddressOfNavigationTarget(entry.target);

/** The terminal context of the task or chat of an entry, for its active command marks. */
export const sessionEntryTerminalContext = (
  entry: SessionNavigationEntry,
): TerminalContext | null => {
  const { repoPath, workspaceId } = entry.workspace;
  if (entry.context.kind === "workspace_draft") return null;
  return entry.context.kind === "task"
    ? { workspaceId, repoPath, taskId: entry.context.task.id }
    : { kind: "workspace_session", repoPath, workspaceId, sessionId: entry.context.session.id };
};
