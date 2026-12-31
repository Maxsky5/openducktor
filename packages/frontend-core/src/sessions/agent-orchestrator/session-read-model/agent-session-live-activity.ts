import {
  type AgentEvent,
  type AgentPendingQuestionRequest,
  normalizeSessionErrorMessage,
} from "@openducktor/core";
import type { AgentSessionState } from "../../../types/agent-orchestrator";

import { isStopAbortSessionErrorMessage } from "../support/tool-messages";

export type AgentSessionTranscriptActivityFacts = Pick<
  AgentSessionState,
  | "status"
  | "runtimeStatusMessage"
  | "pendingUserMessageStartedAt"
  | "stopRequestedAt"
  | "foregroundTurnActive"
  | "runningTurnModel"
  | "statusUnavailableReason"
> &
  Partial<Pick<AgentSessionState, "executionEpisodeId" | "awaitedTurnAfterEpisodeId">> & {
    pendingApprovals: readonly unknown[];
    pendingQuestions: readonly Pick<AgentPendingQuestionRequest, "blocking">[];
  };

// Transcript assembly can buffer lifecycle events, so update activity first.
export const projectSessionTranscriptActivity = <T extends AgentSessionTranscriptActivityFacts>(
  current: T,
  event: AgentEvent,
): T => {
  let next = projectActivity(current, event);
  if (current.statusUnavailableReason && confirmsSessionActivity(event))
    next = { ...next, statusUnavailableReason: null };
  if (
    next.status === current.status &&
    next.runtimeStatusMessage === current.runtimeStatusMessage &&
    next.pendingUserMessageStartedAt === current.pendingUserMessageStartedAt &&
    next.foregroundTurnActive === current.foregroundTurnActive &&
    next.runningTurnModel === current.runningTurnModel &&
    next.awaitedTurnAfterEpisodeId === current.awaitedTurnAfterEpisodeId &&
    next.statusUnavailableReason === current.statusUnavailableReason &&
    next.pendingApprovals === current.pendingApprovals &&
    next.pendingQuestions === current.pendingQuestions
  )
    return current;
  return { ...current, ...next };
};

export const confirmsSessionActivity = (event: AgentEvent): boolean =>
  event.type === "session_started" ||
  event.type === "session_status" ||
  event.type === "session_idle" ||
  event.type === "session_error" ||
  event.type === "session_finished";

const projectActivity = (
  current: AgentSessionTranscriptActivityFacts,
  event: AgentEvent,
): AgentSessionTranscriptActivityFacts => {
  if (
    event.type === "session_started" ||
    (event.type === "session_status" && event.status.type !== "idle")
  ) {
    return {
      ...current,
      status: "running",
      runtimeStatusMessage:
        event.type === "session_status" && event.status.type === "busy"
          ? event.status.message
          : null,
      pendingUserMessageStartedAt: undefined,
    };
  }
  if (event.type === "session_error" || event.type === "session_finished") {
    const stopped =
      Boolean(current.stopRequestedAt) &&
      (event.type === "session_finished" ||
        isStopAbortSessionErrorMessage(normalizeSessionErrorMessage(event.message)));
    let status: AgentSessionTranscriptActivityFacts["status"] = "idle";
    if (event.type === "session_error" || current.status === "error") status = "error";
    if (stopped) status = "stopped";
    return {
      ...current,
      status,
      runtimeStatusMessage: null,
      pendingUserMessageStartedAt: undefined,
      pendingApprovals: current.pendingApprovals.length === 0 ? current.pendingApprovals : [],
      pendingQuestions:
        event.type === "session_error"
          ? current.pendingQuestions.filter((request) => request.blocking === false)
          : current.pendingQuestions.length === 0
            ? current.pendingQuestions
            : [],
      runningTurnModel: undefined,
      foregroundTurnActive: current.foregroundTurnActive === undefined ? undefined : false,
    };
  }
  if (
    event.type === "session_idle" ||
    (event.type === "session_status" && event.status.type === "idle")
  ) {
    if (
      current.status === "starting" ||
      (current.pendingUserMessageStartedAt !== undefined &&
        current.pendingApprovals.length === 0 &&
        current.pendingQuestions.length === 0)
    )
      return current;
    const status =
      current.status === "error" || current.status === "stopped" ? current.status : "idle";
    return {
      ...current,
      status,
      runtimeStatusMessage: null,
      pendingUserMessageStartedAt: undefined,
      runningTurnModel: undefined,
      foregroundTurnActive: current.foregroundTurnActive === undefined ? undefined : false,
    };
  }
  if (event.type === "assistant_message" || event.type === "turn_error") {
    return { ...current, pendingUserMessageStartedAt: undefined, runtimeStatusMessage: null };
  }
  if (
    event.type === "assistant_delta" &&
    event.delta.length > 0 &&
    (event.channel !== "text" || event.messageId)
  ) {
    if (current.status === "running" && current.pendingUserMessageStartedAt === undefined) {
      return current;
    }
    return { ...current, status: "running", pendingUserMessageStartedAt: undefined };
  }
  if (event.type === "assistant_part") {
    const part = event.part;
    if (part.kind === "step" || (part.kind === "text" && part.synthetic)) return current;
    if (part.kind === "subagent") {
      return current.status === "running" || current.status === "starting"
        ? { ...current, pendingUserMessageStartedAt: undefined }
        : current;
    }
    const status =
      part.kind === "tool" && part.status !== "pending" && part.status !== "running"
        ? current.status
        : "running";
    return { ...current, status, pendingUserMessageStartedAt: undefined };
  }
  if (event.type === "user_message") {
    const next = { ...current, runtimeStatusMessage: null };
    // The host reports the turn of this message in a later update, with a new episode. A send of
    // this client set the field already.
    if (event.state === "read" && current.status === "idle")
      next.awaitedTurnAfterEpisodeId = current.executionEpisodeId;
    return next;
  }
  return current;
};
