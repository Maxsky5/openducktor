import { createSessionFactCommit } from "./session-fact-commit";

import { type QueuePersistenceDependencies } from "./agent-message-queue-persistence";
import type { ClearedQueues } from "../../ports/session-message-queue-store-port";
import { type QueuedSubmissionCommit, type SubmitOptions } from "./agent-message-queue-admission";

import type {
  AcceptedAgentInput,
  AcceptedAgentUserMessage,
  AgentMessageQueueManageInput,
  AgentMessageQueueManageResult,
  AgentMessageQueueSnapshot,
  AgentMessageSubmitInput,
  AgentMessageSubmitResult,
  AgentSessionControlSendInput,
  AgentSessionLiveEnvelope,
  AgentSessionLiveRef,
  AgentMessageTarget,
  RuntimeKind,
  RunnerWorkspaceRef,
} from "@openducktor/contracts";
import { type AgentDeliveryAvailability } from "@openducktor/core";
import { Effect } from "effect";
import { type HostError } from "../../effect/host-errors";
import type { SessionLaunchSendOptions } from "../../ports/session-launch-runtime-port";
import { type SubmittedContent } from "./agent-message-queue-model";

import type { AgentSessionSendContent } from "./agent-session-operation-policy";

export type AgentMessageDeliveryDependencies = {
  readonly moving?: (key: string) => boolean;
  readonly submissionFingerprint: (input: AgentMessageSubmitInput) => string;
  /** Checks the destination and prepares the owned message content. */
  readonly prepare: (
    content: AgentSessionSendContent,
  ) => Effect.Effect<AgentSessionSendContent, HostError>;
  readonly runOperation: <A, E>(
    target: AgentMessageTarget,
    effect: Effect.Effect<A, E>,
    submissionId?: string,
  ) => Effect.Effect<A, E | HostError>;
  readonly commitQueueResume: <A>(commit: () => A) => Effect.Effect<A, HostError>;
  readonly prepareQueueResume: (content: AgentSessionSendContent) => Effect.Effect<void, HostError>;
  /** Sends one message to its configured runtime session. */
  readonly send: (
    input: AgentSessionControlSendInput,
    options?: SessionLaunchSendOptions,
  ) => Effect.Effect<AcceptedAgentInput, HostError>;
  /** Tells if the runtime of this session can steer running work. */
  readonly steeringAvailability: (
    runtimeKind: RuntimeKind,
    ref?: AgentSessionLiveRef,
  ) => Effect.Effect<AgentDeliveryAvailability, HostError>;
  readonly publish: (envelope: AgentSessionLiveEnvelope) => void;
  /** Runs automatic delivery outside the caller. */
  readonly runInBackground: (effect: Effect.Effect<void, HostError>) => void;
  readonly persistence: QueuePersistenceDependencies;
  readonly isClosing?: () => boolean;
  readonly subagents?:
    | {
        /** Attaches a finished subagent again after the host released its session. */
        reopen: (ref: AgentSessionLiveRef) => Effect.Effect<void, HostError>;
        hold: (key: string) => boolean;
        holdSteer: (key: string) => boolean;
        queueChanged: (ref: AgentSessionLiveRef, paused: boolean) => void;
      }
    | undefined;
  readonly isWorkspaceBlocked?: (workspaceId: string) => boolean;
  readonly runQueueMaintenance?: AgentMessageDeliveryDependencies["runOperation"];
  readonly now: () => string;
};

export type AgentMessageDeliveryService = {
  /** Options guard the first send and enqueue. Queued entries use the normal pause rules. */
  readonly submit: (
    input: AgentMessageSubmitInput,
    options?: SubmitOptions,
    queuedCommit?: QueuedSubmissionCommit,
  ) => Effect.Effect<AgentMessageSubmitResult, HostError>;
  readonly manage: (
    input: AgentMessageQueueManageInput,
  ) => Effect.Effect<AgentMessageQueueManageResult, HostError>;
  readonly commitFact: ReturnType<typeof createSessionFactCommit>;
  readonly recordReceipt: (
    target: AgentMessageTarget,
    accepted: AcceptedAgentUserMessage,
    side: Effect.Effect<void, HostError>,
  ) => Effect.Effect<void, HostError>;
  readonly matchingSubmission: (
    ref: AgentSessionLiveRef,
    message: Pick<AcceptedAgentUserMessage, "messageId" | "submissionId">,
  ) => SubmittedContent | undefined;
  /** Lists the queues of one workspace checkout for a connection snapshot. */
  readonly listQueues: (scope: RunnerWorkspaceRef) => AgentMessageQueueSnapshot[];
  /** Reads live changes in their published order. A completed turn delivers the next message. */
  readonly observeChanges: (
    envelopes: ReadonlyArray<AgentSessionLiveEnvelope>,
    journaled?: boolean,
  ) => Effect.Effect<void>;
  readonly verifyRunner: (runnerId: string) => Effect.Effect<void, HostError>;
  readonly initialize: () => Effect.Effect<void, HostError>;
  /** Tells if the queue keeps a submission whose delivery started or has no known result. */
  readonly holdsSubmission: (ref: AgentSessionLiveRef, submissionId: string) => boolean;
  /** A recovered queue can deliver once its session reattaches in this host run. */
  readonly observeAttached: (ref: AgentSessionLiveRef) => void;
  /**
   * Pauses each waiting queue whose session runs a foreground turn, because the shutdown
   * interrupts that turn. Call it before the runtimes stop.
   */
  readonly pauseInterruptedTurns: (stoppingRunnerId?: string | null) => Effect.Effect<void>;
  readonly holdRunner: (runnerId: string) => void;
  readonly evict: (cleared: ClearedQueues) => void;
  readonly evictWorkspace: (workspaceId: string) => void;
  /** Drops the queues of a removed runner. Their files stay on its machine. */
  readonly evictRunner: (runnerId: string) => void;
  /** A stop keeps the queue, but delivery waits until the user resumes it. */
  readonly pauseForStop: (ref: AgentSessionLiveRef) => Effect.Effect<void, HostError>;
};
