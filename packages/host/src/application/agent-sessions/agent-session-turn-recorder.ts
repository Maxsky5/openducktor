import { Effect } from "effect";
import type { HostError } from "../../effect/host-errors";
import type {
  AcceptedAgentUserMessage,
  AgentSessionLiveRef,
  AgentSessionTranscriptEvent,
} from "@openducktor/contracts";
import type { SessionFact } from "@openducktor/contracts/runner-link";
import { agentSessionRefKey } from "@openducktor/core";
import { agentSessionMessageFingerprint } from "../../domain/agent-session-message-fingerprint";
import { acceptedMessageInput } from "../../domain/workspace-sessions/workspace-session-title";
import { sessionLiveRef } from "./agent-session-continuation-errors";
import { type FinalReply, retractFinalReply, withFinalReply } from "./agent-session-final-reply";

export type AcceptanceFact = Extract<SessionFact, { kind: "user_message_accepted" }>;
export const acceptanceFact = (
  ref: AgentSessionLiveRef,
  message: AcceptedAgentUserMessage,
  text = "",
): AcceptanceFact => ({
  kind: "user_message_accepted",
  ref: sessionLiveRef(ref),
  userMessageId: message.messageId,
  userMessageHash: agentSessionMessageFingerprint(message.message),
  startedAtMs: Date.parse(message.timestamp),
  model: message.model ?? null,
  titleText: text.length > 8000 ? `${text.slice(0, 8000)}\n[The rest is cut.]` : text,
  ...(message.submissionId && { submissionId: message.submissionId }),
});

/** A user message that the runtime accepted, from the live stream. */
type AcceptedUserMessage = Extract<AgentSessionTranscriptEvent, { type: "user_message" }> & {
  state: AcceptedAgentUserMessage["state"];
};

/** Takes each session fact that the live stream proves, in stream order. */
export type SessionFactSink = (fact: SessionFact) => Effect.Effect<void, HostError>;

/** The open run of a session: its first message time, its last message, and its final reply. */
type OpenRun = {
  readonly startedAt: number;
  lastUserMessageId: string;
  finalReply?: FinalReply | undefined;
  /** The user messages that joined the run, so a repeated event changes nothing. */
  readonly joined: Set<string>;
};

export type AgentSessionTurnRecorder = {
  /** Reports an accepted user message, which starts a turn. */
  start(message: AcceptedUserMessage): Effect.Effect<void, HostError>;
  /** Follows the final reply of the run, and reports the end of the run on its last user message. */
  observe(event: AgentSessionTranscriptEvent): Effect.Effect<void, HostError>;
  forget(ref: AgentSessionLiveRef): void;
};

/**
 * Detects each turn in the ordered live stream of every runtime: the accepted user message at its
 * start, and the end of the run on its last user message. The server saves them.
 */
export const createAgentSessionTurnRecorder = (
  sink: SessionFactSink,
  needsTitle: (ref: AgentSessionLiveRef) => boolean,
): AgentSessionTurnRecorder => {
  const named = new Set<string>();
  const runs = new Map<string, OpenRun>();
  return {
    start: (message) =>
      Effect.gen(function* () {
        const ref = message.sessionRef;
        const key = agentSessionRefKey(ref);
        const text =
          !named.has(key) && needsTitle(ref) ? acceptedMessageInput(message).text.trim() : "";
        // The server keeps the first start of a user message, so a repeated event saves nothing.
        yield* sink(acceptanceFact(ref, message, text));
        if (text) named.add(key);
        const run = runs.get(key);
        // A queued message waits in the runtime inbox. It joins a run when the runtime reads it, so
        // the running turn does not end on a message that the user can still cancel.
        if (message.state === "queued" || run?.joined.has(message.messageId)) return;
        if (run) {
          run.lastUserMessageId = message.messageId;
          run.joined.add(message.messageId);
        } else {
          runs.set(key, {
            startedAt: Date.parse(message.timestamp),
            lastUserMessageId: message.messageId,
            joined: new Set([message.messageId]),
          });
        }
      }),
    observe: (event) =>
      Effect.gen(function* () {
        const ref = event.sessionRef;
        const key = agentSessionRefKey(ref);
        const run = runs.get(key);
        const at = Date.parse(event.timestamp);
        switch (event.type) {
          case "assistant_message":
            if (run) run.finalReply = withFinalReply(run.finalReply, event.messageId, at);
            return;
          case "transcript_retracted":
            if (run) run.finalReply = retractFinalReply(run.finalReply, event.messageIds);
            return;
          case "session_turn_finished":
          case "session_idle": {
            if (event.turnOutcome === undefined) return;
            const completedAt = run?.finalReply?.at ?? at;
            yield* sink({
              kind: "turn_ended",
              ref,
              completedAtMs: completedAt,
              outcome: event.turnOutcome,
              turn: run
                ? {
                    userMessageId: run.lastUserMessageId,
                    durationMs: Math.max(0, completedAt - run.startedAt),
                    finalMessageId:
                      event.turnOutcome === "completed"
                        ? (run.finalReply?.messageId ?? null)
                        : null,
                    interruption:
                      event.type === "session_idle" ? (event.interruption ?? null) : null,
                  }
                : null,
            });
            runs.delete(key);
            return;
          }
          default:
            return;
        }
      }),
    forget: (ref) => {
      named.delete(agentSessionRefKey(ref));
      runs.delete(agentSessionRefKey(ref));
    },
  };
};
