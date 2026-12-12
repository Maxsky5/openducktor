import type {
  AcceptedAgentUserMessage,
  AgentSessionLiveRef,
  AgentSessionTranscriptEvent,
} from "@openducktor/contracts";
import type { SessionFact } from "@openducktor/contracts/runner-link";
import { agentSessionRefKey } from "@openducktor/core";
import { agentSessionMessageFingerprint } from "../../domain/agent-session-message-fingerprint";
import { acceptedMessageInput } from "../../domain/workspace-sessions/workspace-session-title";
import { type FinalReply, retractFinalReply, withFinalReply } from "./agent-session-final-reply";

/** A user message that the runtime accepted, from the live stream. */
type AcceptedUserMessage = Extract<AgentSessionTranscriptEvent, { type: "user_message" }> & {
  state: AcceptedAgentUserMessage["state"];
};

/** Takes each session fact that the live stream proves, in stream order. */
export type SessionFactSink = (fact: SessionFact) => void;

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
  start(message: AcceptedUserMessage): void;
  /** Follows the final reply of the run, and reports the end of the run on its last user message. */
  observe(event: AgentSessionTranscriptEvent): void;
  forget(ref: AgentSessionLiveRef): void;
};

/**
 * Detects each turn in the ordered live stream of every runtime: the accepted user message at its
 * start, and the end of the run on its last user message. The server saves them.
 */
export const createAgentSessionTurnRecorder = (sink: SessionFactSink): AgentSessionTurnRecorder => {
  const runs = new Map<string, OpenRun>();
  return {
    start: (message) => {
      const ref = message.sessionRef;
      const key = agentSessionRefKey(ref);
      // The server keeps the first start of a user message, so a repeated event saves nothing.
      sink({
        kind: "user_message_accepted",
        ref,
        userMessageId: message.messageId,
        userMessageHash: agentSessionMessageFingerprint(message.message),
        startedAtMs: Date.parse(message.timestamp),
        model: message.model ?? null,
        titleText: acceptedMessageInput(message).text,
      });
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
    },
    observe: (event) => {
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
          runs.delete(key);
          const completedAt = run?.finalReply?.at ?? at;
          sink({
            kind: "turn_ended",
            ref,
            completedAtMs: completedAt,
            outcome: event.turnOutcome,
            turn: run
              ? {
                  userMessageId: run.lastUserMessageId,
                  durationMs: Math.max(0, completedAt - run.startedAt),
                  finalMessageId:
                    event.turnOutcome === "completed" ? (run.finalReply?.messageId ?? null) : null,
                  interruption: event.type === "session_idle" ? (event.interruption ?? null) : null,
                }
              : null,
          });
          return;
        }
        default:
          return;
      }
    },
    forget: (ref) => {
      runs.delete(agentSessionRefKey(ref));
    },
  };
};
