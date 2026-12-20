import type {
  AcceptedAgentInput,
  AgentSessionControlSendInput,
  AgentSessionLiveRef,
  AgentSessionLiveReadInput,
  AgentSessionLiveReadResult,
} from "@openducktor/contracts";
import type { Effect } from "effect";
import type { HostError } from "../effect/host-errors";
import type { AgentSessionSendOptions } from "./agent-session-live-adapter-port";

/** Send options of the first instruction of a launch. */
export type SessionLaunchSendOptions = AgentSessionSendOptions & {
  /**
   * The launch holds its new session as running, so its first `/goal` does not wait for a turn
   * that only the hold shows.
   */
  readonly launchHold?: boolean;
  /** Only the server can send an automatic notice. */
  readonly notice?: true;
};

/** Controls and observations that a launch needs from the live runtime. */
export type SessionLaunchRuntimePort = {
  sendUserMessage: (
    input: AgentSessionControlSendInput,
    options?: SessionLaunchSendOptions,
  ) => Effect.Effect<AcceptedAgentInput, HostError>;
  read: (input: AgentSessionLiveReadInput) => Effect.Effect<AgentSessionLiveReadResult, HostError>;
  holdWorkflowLaunch: (ref: AgentSessionLiveRef, held: boolean) => Effect.Effect<void, HostError>;
  /** Returns the id of the session notice that shows the failure, or null when none can. */
  reportLaunchFailure: (
    ref: AgentSessionLiveRef,
    message: string,
  ) => Effect.Effect<string | null, HostError>;
  stopSession: (ref: AgentSessionLiveRef) => Effect.Effect<void, HostError>;
};
