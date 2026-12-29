import type { AgentSessionControlSendInput, AgentSessionLiveRef } from "@openducktor/contracts";
import type { Effect } from "effect";
import type { HostError } from "../../effect/host-errors";
import type { SessionLaunchSendOptions } from "../../ports/session-launch-runtime-port";
import type { SendOutcome } from "./agent-message-send-outcome";

/** The delivery of the messages between a parent session and its subagents. */
export type SubagentMessageDelivery = {
  readonly sendNotice: (
    input: AgentSessionControlSendInput,
    options: SessionLaunchSendOptions,
  ) => Effect.Effect<SendOutcome>;
  readonly canSteerNotice: (ref: AgentSessionLiveRef) => Effect.Effect<boolean, HostError>;
  readonly noticePaused: (ref: AgentSessionLiveRef) => boolean;
  readonly releaseQueue: (ref: AgentSessionLiveRef) => void;
  readonly cancelQueue: (ref: AgentSessionLiveRef) => Effect.Effect<void, HostError>;
};
