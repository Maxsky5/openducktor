import type { AgentSessionMessages, AgentSessionState } from "../../types/agent-orchestrator";
import type { AgentStreamPart } from "@openducktor/core";
import {
  appendSessionMessage,
  type SessionMessageOwner,
  updateSessionMessagesByRole,
} from "./support/messages";
import { buildUserStoppedNoticeMessage } from "./support/session-notice-messages";

type ToolStatus = "pending" | "running" | "completed" | "error";

export const isRunningToolStatus = (status: ToolStatus): boolean =>
  status === "pending" || status === "running";

type ToolContentPart = Pick<
  Extract<AgentStreamPart, { kind: "tool" }>,
  "tool" | "status" | "title" | "output" | "error"
>;

export const formatToolContent = (part: ToolContentPart): string => {
  const title = part.title ? ` (${part.title})` : "";
  if (part.status === "completed") {
    return `Tool ${part.tool}${title} completed${part.output ? `\n\n${part.output}` : ""}`;
  }
  if (part.status === "error") {
    return `Tool ${part.tool}${title} failed${part.error ? `\n\n${part.error}` : ""}`;
  }
  if (part.status === "running") {
    return `Tool ${part.tool}${title} running...`;
  }
  return `Tool ${part.tool}${title} queued...`;
};

const settleRunningToolMessages = (
  session: SessionMessageOwner,
  timestamp: string,
  todoOnly: boolean,
  errorMessage?: string,
): AgentSessionMessages => {
  const updatedStatus: ToolStatus = errorMessage === undefined ? "completed" : "error";
  const parsedEndedAt = Date.parse(timestamp);
  const endedAtMs = Number.isNaN(parsedEndedAt) ? undefined : parsedEndedAt;

  return updateSessionMessagesByRole(session, "tool", (message) => {
    if (message.meta?.kind !== "tool") {
      return message;
    }

    const meta = message.meta;
    if ((todoOnly && meta.toolType !== "todo") || !isRunningToolStatus(meta.status)) {
      return message;
    }

    const updatedMeta = { ...meta, status: updatedStatus };
    if (meta.endedAtMs === undefined && endedAtMs !== undefined) {
      updatedMeta.endedAtMs = endedAtMs;
    }
    if (updatedStatus === "error") {
      updatedMeta.error = errorMessage?.trim() || meta.error || "Tool failed";
    }

    return {
      ...message,
      timestamp,
      content: formatToolContent(updatedMeta),
      meta: updatedMeta,
    };
  });
};

/** Ends the todo tool calls that still run, because a runtime can omit their end event. */
export const settleDanglingTodoToolMessages = (
  session: SessionMessageOwner,
  timestamp: string,
  errorMessage?: string,
): AgentSessionMessages => settleRunningToolMessages(session, timestamp, true, errorMessage);

/**
 * Ends every tool call that still runs when the user stops the session, and adds the stop notice.
 * The stop ends the turn, so the runtime sends no end event for these calls. The stop reason in the
 * error marks each call cancelled.
 */
export const settleUserStopMessages = (
  session: Pick<AgentSessionState, "externalSessionId" | "messages">,
  timestamp: string,
  stopReason: string,
): AgentSessionMessages =>
  appendSessionMessage(
    {
      externalSessionId: session.externalSessionId,
      messages: settleRunningToolMessages(session, timestamp, false, stopReason),
    },
    buildUserStoppedNoticeMessage(timestamp),
  );
