import type { AgentSessionMessages } from "../../types/agent-orchestrator";
import type { AgentStreamPart } from "@openducktor/core";
import { type SessionMessageOwner, updateSessionMessagesByRole } from "./support/messages";

type ToolStatus = "pending" | "running" | "completed" | "error";
type ToolCompletionOutcome = "completed" | "error";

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

type SettleOptions = {
  outcome?: ToolCompletionOutcome;
  errorMessage?: string;
};

const settleRunningToolMessages = (
  session: SessionMessageOwner,
  timestamp: string,
  todoOnly: boolean,
  options?: SettleOptions,
): AgentSessionMessages => {
  const outcome = options?.outcome ?? "completed";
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

    const errorText = options?.errorMessage?.trim() || meta.error || "Tool failed";
    const updatedStatus: ToolStatus = outcome === "error" ? "error" : "completed";
    const updatedMeta = { ...meta, status: updatedStatus };
    if (meta.endedAtMs === undefined && endedAtMs !== undefined) {
      updatedMeta.endedAtMs = endedAtMs;
    }
    if (updatedStatus === "error") {
      updatedMeta.error = errorText;
    }

    const contentInput: Parameters<typeof formatToolContent>[0] = {
      tool: meta.tool,
      status: updatedStatus,
    };
    if (meta.title) {
      contentInput.title = meta.title;
    }
    if (meta.output) {
      contentInput.output = meta.output;
    }
    if (updatedStatus === "error") {
      contentInput.error = errorText;
    }

    return {
      ...message,
      timestamp,
      content: formatToolContent(contentInput),
      meta: updatedMeta,
    };
  });
};

/** Ends the todo tool calls that still run, because a runtime can omit their end event. */
export const settleDanglingTodoToolMessages = (
  session: SessionMessageOwner,
  timestamp: string,
  options?: SettleOptions,
): AgentSessionMessages => settleRunningToolMessages(session, timestamp, true, options);

/**
 * Ends every tool call that still runs when the user stops the session. The stop ends the turn, so
 * the runtime sends no end event for these calls. The stop reason in the error marks each call
 * cancelled.
 */
export const settleStoppedToolMessages = (
  session: SessionMessageOwner,
  timestamp: string,
  stopReason: string,
): AgentSessionMessages =>
  settleRunningToolMessages(session, timestamp, false, {
    outcome: "error",
    errorMessage: stopReason,
  });
