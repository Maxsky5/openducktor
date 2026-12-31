import type { SessionFact } from "@openducktor/contracts/runner-link";
import type { AgentMessageTarget, AgentSessionUserMessagePart } from "@openducktor/contracts";
import type { Effect } from "effect";
import type { HostError } from "../effect/host-errors";

export type QueuePause =
  | { readonly cause: "stopped" | "turn_interrupted" | "turn_failed" | "left_runtime" }
  | { readonly cause: "acceptance_unknown" | "acceptance_confirmed" | "acceptance_dismissed" }
  | {
      readonly cause: "agent_error" | "delivery_failed" | "steer_failed" | "accepted_then_failed";
      readonly detail: string;
    }
  | {
      readonly cause: "usage_limit";
      readonly detail: string;
      readonly stopId: string | undefined;
      readonly turnEnded: boolean;
    };

export const ACCEPTANCE_UNKNOWN_ERROR =
  "OpenDucktor cannot tell if the agent received this message. Check the conversation, then dismiss it.";

export type PersistedQueueKey = Pick<
  AgentMessageTarget,
  "runnerId" | "runtimeKind" | "workingDirectory" | "externalSessionId"
> & { workspaceId: string };

export type PersistedQueueEntry = {
  submissionId: string;
  queuedAt: string;
  parts: AgentSessionUserMessagePart[];
  state: "queued" | "sending" | "steering" | "acceptance_unknown";
  error: string | null;
  unknownMessageId: string | null;
};

export type PersistedQueueState = {
  entries: PersistedQueueEntry[];
  pause: QueuePause | null;
};

/** A queue change that commits with another write, such as a task transition. */
export type QueueWrite = {
  /** Native ancestor verified by the transfer coordinator. This value never comes from a client. */
  verifiedRootId?: string;
  target: AgentMessageTarget;
  before: PersistedQueueState;
  after: PersistedQueueState;
};

/** An entry whose saved queue was deleted with its owner. */
export type ClearedQueueEntry = { runnerId: string; workspaceId: string; submissionId: string };

export type RecoveredQueue = PersistedQueueState & {
  target: AgentMessageTarget;
};

export type ClearedQueues = {
  keys: PersistedQueueKey[];
  entries: ClearedQueueEntry[];
};

export type SessionMessageQueueStorePort = {
  /** Loads every queue and pauses delegated work. A dispatch that a stopped host left becomes `acceptance_unknown`. */
  loadAndRecoverAll(): Effect.Effect<RecoveredQueue[], HostError>;
  read(key: PersistedQueueKey): Effect.Effect<RecoveredQueue | null, HostError>;
  commitReceipt(
    accepted: Extract<SessionFact, { kind: "user_message_accepted" }>,
    write: Effect.Effect<void, HostError>,
  ): Effect.Effect<void, HostError>;
  attachmentParts(
    entry: ClearedQueueEntry,
  ): Effect.Effect<AgentSessionUserMessagePart[], HostError>;
  /** Saves `after` when the saved queue still equals `before`, so one host claims the head. */
  write(write: QueueWrite): Effect.Effect<void, HostError>;
};
