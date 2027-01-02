import type {
  AcceptedAgentUserMessage,
  AgentSessionControlResumeInput,
  AgentSessionControlSendInput,
  AgentSessionControlSummary,
  AgentSessionControlUpdateModelInput,
  AgentSessionLiveRef,
  AgentSessionScope,
  AgentSessionModelSettings,
  AgentSessionModelSelection,
} from "@openducktor/contracts";
import type { Effect } from "effect";
import type { HostError } from "../../effect/host-errors";
import type { AcceptedUserInput } from "../../domain/workspace-sessions/workspace-session-title";
import type { AgentSessionResumeOptions } from "../../ports/agent-session-live-adapter-port";
import type { AgentSessionLiveMcpLaunchOptions } from "./agent-session-live-state-service.types";

export type ScopedAgentSessionRef = AgentSessionLiveRef & {
  sessionScope?: AgentSessionScope | undefined;
};

/** A send input before the host picks its `delivery`. */
export type AgentSessionSendContent = Omit<AgentSessionControlSendInput, "delivery">;

type PreparedSessionResume = {
  input: AgentSessionControlResumeInput &
    AgentSessionResumeOptions &
    AgentSessionLiveMcpLaunchOptions;
  save(summary: AgentSessionControlSummary): Effect.Effect<void, HostError>;
  saveContinued?: () => Effect.Effect<void, HostError>;
};

export type PreparedSessionModelUpdate = {
  /** A Workspace Session adds its saved scope and current role prompt to the client input. */
  input: AgentSessionControlUpdateModelInput & { systemPrompt?: string | undefined };
  previousModel: AgentSessionModelSettings | null;
  /** A successful save returns publication work. Publication cannot undo the save. */
  save: Effect.Effect<Effect.Effect<void, HostError>, HostError>;
};

/** Internal owner policy. Only the command module runs native controls. */
export type AgentSessionOperationPolicy = {
  run<A, E, R>(
    ref: ScopedAgentSessionRef,
    operation: string,
    effect: Effect.Effect<A, E, R>,
  ): Effect.Effect<A, E | HostError, R>;
  /** Runs a send command. Send-aware policies mark the send as in flight. */
  runSend<A, E, R>(
    ref: ScopedAgentSessionRef,
    effect: Effect.Effect<A, E, R>,
  ): Effect.Effect<A, E | HostError, R>;
  prepareResume(
    input: AgentSessionControlResumeInput,
  ): Effect.Effect<PreparedSessionResume, HostError>;
  /** Reads accepted settings and prompt context without preparing a send. */
  prepareForkSource(ref: ScopedAgentSessionRef): Effect.Effect<
    {
      model: AgentSessionModelSelection | null;
      systemPrompt?: string;
    },
    HostError
  >;
  /** Checks the destination and supplies the owned prompt context. */
  prepareSend(input: AgentSessionSendContent): Effect.Effect<AgentSessionSendContent, HostError>;
  /**
   * Runs just before the host delivers a new turn, after preflight reads. A chat finalizes the
   * branch of its unnamed worktree here, so the agent starts on the final branch.
   */
  prepareDelivery(input: AgentSessionSendContent): Effect.Effect<void, HostError>;
  recordAcceptedMessage(
    ref: ScopedAgentSessionRef,
    accepted: AcceptedAgentUserMessage,
  ): Effect.Effect<void, HostError>;
  /** Records the objective of an accepted `/goal`, which brings no user message, like a message. */
  recordAcceptedGoal(
    ref: ScopedAgentSessionRef,
    accepted: AcceptedUserInput,
  ): Effect.Effect<void, HostError>;
  prepareModelUpdate(
    input: AgentSessionControlUpdateModelInput,
  ): Effect.Effect<PreparedSessionModelUpdate, HostError>;
  validateRef(ref: ScopedAgentSessionRef): Effect.Effect<void, HostError>;
};
