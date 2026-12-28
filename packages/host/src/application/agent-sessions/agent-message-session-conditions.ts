import {
  type AcceptedAgentUserMessage,
  type AgentSessionLiveEnvelope,
  type AgentSessionLiveRef,
  type AgentSessionUserMessagePart,
  isAcceptedUserMessage,
} from "@openducktor/contracts";
import { agentSessionRefKey, BLOCKED_ON_INPUT_REASON } from "@openducktor/core";
import { HostValidationError } from "../../effect/host-errors";
import type { MessageQueue, QueuePause } from "./agent-message-queue-model";
import { classifySessionMessageSystemCommand } from "./session-message-system-command";
import {
  hasBlockingInput,
  hasForegroundTurn,
  isGoalDrivingWork,
} from "./session-foreground-readiness";

/** A live change that matters to the queue of its session. */
export type QueueSignal =
  | { readonly kind: "pause"; readonly ref: AgentSessionLiveRef; readonly pause: QueuePause }
  | { readonly kind: "check_completion"; readonly ref: AgentSessionLiveRef }
  | {
      readonly kind: "user_message";
      readonly ref: AgentSessionLiveRef;
      readonly acceptedMessage: AcceptedAgentUserMessage;
    }
  | { readonly kind: "delivery_ready"; readonly sessionKey: string };

/**
 * Tracks foreground work, blocking input, unavailable status, and runtime membership.
 * Background work does not stop a new turn when the runtime reports foreground readiness.
 */
export const createSessionConditions = (hold?: (key: string) => boolean) => {
  const working = new Set<string>();
  /**
   * An active goal drives the work, so the runtime starts each next turn by itself. A queued
   * message waits until the goal stops, and a goal command applies at once.
   */
  const goalDriven = new Set<string>();
  const blockedOnInput = new Set<string>();
  const recoveredDetached = new Set<string>();
  const leftRuntime = new Set<string>();
  const unavailable = new Set<string>();
  const canDeliver = (key: string) =>
    !hold?.(key) &&
    !working.has(key) &&
    !goalDriven.has(key) &&
    !blockedOnInput.has(key) &&
    !recoveredDetached.has(key) &&
    !leftRuntime.has(key) &&
    !unavailable.has(key);
  return {
    /** A recovered queue waits until its session reattaches in this host run. */
    recover: (key: string) => recoveredDetached.add(key),
    attach: (key: string) => recoveredDetached.delete(key),
    isDetached: (key: string) => recoveredDetached.has(key) || leftRuntime.has(key),
    isWorking: (sessionKey: string) => working.has(sessionKey),
    /**
     * Tells if a new message waits in the queue. While a goal drives the work, a goal command
     * applies at once, like a goal row action, and any other message waits until the goal stops.
     */
    holdsInQueue: (
      queue: Pick<MessageQueue, "key" | "entries" | "sendingNewTurn">,
      parts: AgentSessionUserMessagePart[],
    ): boolean =>
      !!hold?.(queue.key) ||
      queue.entries.some((entry) => entry.state === "acceptance_unknown") ||
      (goalDriven.has(queue.key)
        ? classifySessionMessageSystemCommand(parts).kind !== "goal"
        : queue.entries.length > 0 || queue.sendingNewTurn),
    canDeliver,
    isBlockedOnInput: (sessionKey: string) => blockedOnInput.has(sessionKey),
    /** Applies one live change and returns what it means for the queue of its session. */
    observe: (envelope: AgentSessionLiveEnvelope): QueueSignal | null => {
      if (envelope.type === "session_upsert") {
        const key = agentSessionRefKey(envelope.session.ref);
        const wasReady = canDeliver(key);
        leftRuntime.delete(key);
        if (envelope.session.statusUnavailableReason) unavailable.add(key);
        else unavailable.delete(key);
        if (hasForegroundTurn(envelope.session)) working.add(key);
        else working.delete(key);
        if (isGoalDrivingWork(envelope.session)) goalDriven.add(key);
        else goalDriven.delete(key);
        if (hasBlockingInput(envelope.session)) {
          blockedOnInput.add(key);
          return null;
        }
        blockedOnInput.delete(key);
        return !wasReady && canDeliver(key) ? { kind: "delivery_ready", sessionKey: key } : null;
      }
      if (envelope.type === "fault" && envelope.statusUnavailable && envelope.ref) {
        unavailable.add(agentSessionRefKey(envelope.ref));
        return null;
      }
      const left = sessionLeftRuntime(envelope);
      if (left) {
        const key = agentSessionRefKey(left);
        if (recoveredDetached.has(key)) return null;
        working.delete(key);
        goalDriven.delete(key);
        if (envelope.type === "session_removed") blockedOnInput.delete(key);
        leftRuntime.add(key);
        return { kind: "pause", ref: left, pause: { cause: "left_runtime" } };
      }
      return envelope.type === "transcript_event" ? transcriptSignal(envelope.event) : null;
    },
  };
};

/** A snapshot reports each of its sessions like an upsert. */
export const sessionChanges = (envelope: AgentSessionLiveEnvelope): AgentSessionLiveEnvelope[] =>
  envelope.type === "snapshot"
    ? envelope.sessions.map((session) => ({ type: "session_upsert", session }))
    : [envelope];

export const blockedOnInputError = () =>
  new HostValidationError({ field: "session", message: BLOCKED_ON_INPUT_REASON });

const sessionLeftRuntime = (envelope: AgentSessionLiveEnvelope): AgentSessionLiveRef | null => {
  if (envelope.type === "session_removed") return envelope.ref;
  if (envelope.type === "transcript_event" && envelope.event.type === "session_finished") {
    return envelope.event.sessionRef;
  }
  return null;
};

/** A completion prompts a check. Only the durable turn record can permit automatic delivery. */
const transcriptSignal = (
  event: Extract<AgentSessionLiveEnvelope, { type: "transcript_event" }>["event"],
): QueueSignal | null => {
  const ref = event.sessionRef;
  switch (event.type) {
    case "turn_error":
      if (event.usageLimit)
        return {
          kind: "pause",
          ref,
          pause: {
            cause: "usage_limit",
            detail: event.message,
            stopId: event.messageId,
            turnEnded: false,
          },
        };
      return { kind: "pause", ref, pause: { cause: "agent_error", detail: event.message } };
    case "session_error":
      return { kind: "pause", ref, pause: { cause: "agent_error", detail: event.message } };
    case "user_message":
      return isAcceptedUserMessage(event)
        ? { kind: "user_message", ref, acceptedMessage: event }
        : null;
    case "session_idle":
    case "session_turn_finished":
      if (event.turnOutcome === "completed") return { kind: "check_completion", ref };
      if (event.turnOutcome === "interrupted") {
        return { kind: "pause", ref, pause: { cause: "turn_interrupted" } };
      }
      if (event.turnOutcome === "failed") {
        return { kind: "pause", ref, pause: { cause: "turn_failed" } };
      }
      return null;
    default:
      return null;
  }
};
