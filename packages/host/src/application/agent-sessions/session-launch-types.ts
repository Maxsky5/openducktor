import type {
  AcceptedAgentInput,
  AgentSessionControlSummary,
  AgentSessionLiveRef,
  AgentSessionUserMessagePart,
  SessionLaunchResult,
} from "@openducktor/contracts";
import type { Effect } from "effect";
import type { HostError } from "../../effect/host-errors";
import type { SessionLaunchSendOptions } from "../../ports/session-launch-runtime-port";
import type { SubmitOptions } from "./agent-message-queue-admission";

type SessionLaunchInstructionDelivery = (
  options: Required<SubmitOptions> & Required<Pick<SessionLaunchSendOptions, "launchHold">>,
) => Effect.Effect<AcceptedAgentInput | undefined, HostError>;

/** The result fields that `run` sets. The launch service owns the other shared fields. */
type SessionLaunchResultFields<Result extends SessionLaunchResult> = Partial<
  Pick<SessionLaunchResult, "model"> & Omit<Result, keyof SessionLaunchResult>
>;

export type SessionLaunchContext<Request, Result extends SessionLaunchResult> = {
  readonly request: Request;
  /** Stop cancels a launch that targets the stopped session. */
  targetSession: (ref: AgentSessionLiveRef) => void;
  /**
   * Records a session that this launch created. Settlement stops it when the launch is canceled.
   * With `hold`, the session shows as running until the launch settles, so startup idle events
   * cannot end the first turn before the first instruction arrives.
   */
  createdSession: (
    workspaceId: string,
    session: AgentSessionControlSummary,
    options: { hold: boolean },
  ) => Effect.Effect<void, HostError>;
  /** The launch released its created session and removed it from the saved record. */
  forgetSession: () => void;
  /** True when the runtime certainly did not get the first instruction, or rejected it. */
  isUnsent: () => boolean;
  /** The task or workspace already owns a reused session. */
  reusedSession: (workspaceId: string, session: AgentSessionControlSummary) => void;
  ownershipSaved: () => void;
  /** Keeps the first instruction when preparation fails before the send. */
  keepInstruction: (instruction: AgentSessionUserMessagePart[]) => void;
  setResultFields: (fields: SessionLaunchResultFields<Result>) => void;
  skip: (reason: string) => void;
  checkCanceled: () => Effect.Effect<void, HostError>;
  /** Native dispatch checks this after asynchronous preparation. */
  assertCurrent: () => void;
  /** Stops the session in launch cleanup, so settlement does not stop it again. */
  stopSession: (ref: AgentSessionLiveRef) => Effect.Effect<void, HostError>;
  /**
   * Uses `instruction` for a safe retry when delivery fails before dispatch or the runtime rejects
   * it. Omit it for instructions that need to retry the launch. A queued launch completes without
   * `acceptedMessage`.
   */
  send: (
    instruction: AgentSessionUserMessagePart[] | undefined,
    deliver: SessionLaunchInstructionDelivery,
  ) => Effect.Effect<void, HostError>;
};

export type AdmittedLaunch<Result extends SessionLaunchResult> = {
  settled: Effect.Effect<Result>;
  /** Invalidate work immediately. The returned effect joins native cleanup. */
  cancelAndWait: () => Effect.Effect<Result>;
};
export type SessionLaunchService<Request, Result extends SessionLaunchResult> = {
  activeLaunches: () => {
    id: string;
    request: Request;
    session: AgentSessionLiveRef | undefined;
    cancel: () => void;
    settled: Effect.Effect<void>;
  }[];
  admit: (request: Request) => Effect.Effect<AdmittedLaunch<Result>, HostError>;
  launch: (request: Request) => Effect.Effect<Result, HostError>;
  /** Cancels active launches that target this session. It does not wait for them. */
  cancelSessionLaunches: (ref: AgentSessionLiveRef) => void;
  shutdown: () => Effect.Effect<void>;
};

/** The controls that Stop and host shutdown use on every launch service. */
export type SessionLaunchControls = Pick<
  SessionLaunchService<never, never>,
  "cancelSessionLaunches" | "shutdown"
>;
