import type {
  AgentTurnOutcome,
  RunnerWorkspaceRef,
  RuntimeKind,
  SubagentRunKey,
} from "@openducktor/contracts";
import type { AgentModelSelection } from "@openducktor/core";
import type { Effect } from "effect";
import type { HostError } from "../effect/host-errors";

/** The runtime session that a turn belongs to. */
export type AgentSessionTurnSessionKey = {
  readonly runnerId: string;
  readonly runtimeKind: RuntimeKind;
  readonly externalSessionId: string;
};

/** A user message that the runtime accepted. It starts a turn; a steer starts its own turn. */
type AgentSessionTurnStart = AgentSessionTurnSessionKey & {
  readonly workspaceId: string;
  readonly userMessageId: string;
  /** The fingerprint of the user message text. See `agent-session-message-fingerprint`. */
  readonly userMessageHash: string;
  readonly startedAt: string;
  readonly model?: AgentModelSelection | undefined;
};

/** How a run ended. The turn of the last user message of the run keeps it. */
type AgentSessionTurnEnd = {
  readonly completedAt: string;
  readonly outcome: AgentTurnOutcome;
  /** The time from the first user message of the run to its end. */
  readonly durationMs?: number | undefined;
  readonly finalMessageId?: string | undefined;
  /** The notice of a run that the user stopped. */
  readonly interruption?: { readonly messageId: string; readonly message: string } | undefined;
};

/** Relationships only. Turn text and native responses stay with the runtime. */
export type TurnRelation = {
  runId?: string;
  resultOf?: SubagentRunKey[];
  terminal?: "succeeded" | "failed" | "cancelled";
};

/** One turn that the host saw while the session was live. A turn with no end is open or not last. */
export type AgentSessionTurnRecord = Omit<AgentSessionTurnStart, "workspaceId"> & {
  readonly end?: AgentSessionTurnEnd | undefined;
  readonly delegation?: TurnRelation;
};

/**
 * Keeps the facts of each turn that the host saw live, for every runtime. History reads use them
 * where the runtime history lacks them, and turns of several sessions can form one conversation.
 */
export type AgentSessionTurnStorePort = {
  /** Saves a turn once. A later start of the same user message keeps the first one. */
  readonly recordTurnStart: (start: AgentSessionTurnStart) => Effect.Effect<void, HostError>;
  readonly recordTurnEnd: (
    turn: AgentSessionTurnSessionKey & { readonly userMessageId: string },
    end: AgentSessionTurnEnd,
  ) => Effect.Effect<void, HostError>;
  readonly relateTurn: (
    turn: AgentSessionTurnSessionKey & { workspaceId: string; userMessageId: string },
    relation: TurnRelation,
  ) => Effect.Effect<void, HostError>;
  /** The turns of a session in start order. */
  readonly listTurns: (
    session: AgentSessionTurnSessionKey,
  ) => Effect.Effect<AgentSessionTurnRecord[], HostError>;
  /** The subagent sessions with a run whose result no saved turn of a parent has. */
  readonly listUnreportedSubagents: (
    scope: RunnerWorkspaceRef,
  ) => Effect.Effect<AgentSessionTurnSessionKey[], HostError>;
};
