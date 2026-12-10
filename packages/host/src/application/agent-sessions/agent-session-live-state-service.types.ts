import type { AgentWorkStartOptions, WithRuntimeSessionScope } from "@openducktor/core";
import type {
  AcceptedAgentInput,
  AgentSessionContextUsage,
  AgentSessionControlForkInput,
  AgentSessionControlReleaseInput,
  AgentSessionControlResumeInput,
  AgentSessionControlSendInput,
  AgentSessionControlStartInput,
  AgentSessionControlStopInput,
  AgentSessionControlSummary,
  AgentSessionControlUpdateModelInput,
  AgentSessionControlUpdateTitleInput,
  AgentSessionLiveAttachInput,
  AgentSessionLiveEnvelope,
  AgentSessionLiveListInput,
  AgentSessionLiveLoadContextInput,
  AgentSessionLiveLoadDiffInput,
  AgentSessionLiveReadInput,
  AgentSessionLiveReadResult,
  AgentSessionLiveRef,
  AgentSessionAuthorizedRoot,
  AgentSessionLiveRefreshInput,
  AgentSessionLiveAllowDeniedActionInput,
  AgentSessionLiveReplyApprovalInput,
  AgentSessionLiveReplyQuestionInput,
  AgentSessionLiveSnapshot,
  AgentSessionLiveSnapshotEnvelope,
  FileDiff,
  RuntimeProfileId,
  SessionMcpNotice,
  SessionOperationObservation,
  TaskAgentSessions,
  UsageLimitAutoResume,
  StartupPreparedHandoff,
} from "@openducktor/contracts";
import type { Effect } from "effect";
import type { HostError } from "../../effect/host-errors";
import type {
  AgentSessionLiveRegistration,
  AgentSessionLiveAdapterBinding,
  AgentSessionLiveAdapterPort,
  AgentSessionLiveAdapterRegistryPort,
  AgentSessionControlAdapterPort,
  AgentSessionControlContinueInterruptedTurnInput,
  AgentSessionMcpStartOptions,
  AgentSessionSendOptions,
  AgentSessionTitleUpdateOutcome,
  ApprovalReplyOptions,
} from "../../ports/agent-session-live-adapter-port";
import type { AgentSessionPersistencePort } from "../../ports/agent-session-persistence-port";
import type {
  AgentMessageQueueObserver,
  AgentSessionLiveEnvelopePublisher,
  AgentSessionLiveFaultLogger,
} from "./agent-session-live-envelope";
import type { LiveStateCoordinator } from "./live-state-coordinator";
import type { WithProcessStartAdmission } from "../workspaces/workspace-admission-service";
import type { RuntimeAdmissionPort } from "../../ports/runtime-admission-port";
import type { SessionProfileIdLookup } from "./session-profile-resolver";

export type AgentSessionLiveMcpLaunchOptions = AgentSessionMcpStartOptions & {
  readonly preLaunchMcpNotices?: ReadonlyArray<SessionMcpNotice> | undefined;
};

export type AgentSessionLiveStateService = {
  readonly finalizeStartupPreparation: (
    ref: AgentSessionLiveRef,
    expectedRuntimeId?: string,
  ) => Effect.Effect<StartupPreparedHandoff, HostError>;
  readonly readStartedRoots: (repoPath: string) => AgentSessionAuthorizedRoot[];
  readonly hasHandoffBlocker: (ref: AgentSessionLiveRef) => boolean;
  readonly resolvePendingApproval: (
    input: Parameters<AgentSessionLiveAdapterPort["resolvePendingApproval"]>[0],
  ) => Effect.Effect<
    Effect.Success<ReturnType<AgentSessionLiveAdapterPort["resolvePendingApproval"]>> & {
      runtimeId: string;
    },
    HostError
  >;
  readonly reportApprovalPolicyFailure: (
    ref: AgentSessionLiveRef,
    message: string | null,
  ) => Effect.Effect<void, HostError>;
  readonly publishOperation: (
    envelope: Extract<
      AgentSessionLiveEnvelope,
      { type: "session_operation_updated" | "submission_acknowledged" | "task_completion_updated" }
    >,
  ) => Effect.Effect<void, HostError>;
  readonly retainOperation: (observation: SessionOperationObservation) => Effect.Effect<void>;
  /** Retains the auto-resume of a usage-limit stop and publishes a change in order. `null` removes it. */
  readonly publishUsageLimitAutoResume: (
    ref: AgentSessionLiveRef,
    autoResume: UsageLimitAutoResume | null,
  ) => Effect.Effect<void, HostError>;
  readonly publishTaskSessionRecords: (
    ref: AgentSessionLiveRef,
    records: TaskAgentSessions & { workspaceId: string },
  ) => Effect.Effect<void, HostError>;
  /**
   * Keeps a failed launch in the live session snapshot until the next accepted message. The
   * snapshot update shows it in the session and raises a session error notification. Returns the
   * notice id, or null when the session is not live and nothing can show the failure.
   */
  readonly reportLaunchFailure: (
    ref: AgentSessionLiveRef,
    message: string,
  ) => Effect.Effect<string | null, HostError>;
  readonly holdWorkflowLaunch: (
    ref: AgentSessionLiveRef,
    held: boolean,
  ) => Effect.Effect<void, HostError>;
  /**
   * Returns the current repository snapshot to the caller only. The first call for a repository
   * reads its durable roots and runtime sessions once. Later calls reuse the live projection.
   */
  readonly attach: (
    input: AgentSessionLiveAttachInput,
  ) => Effect.Effect<AgentSessionLiveSnapshotEnvelope, HostError>;
  /** Rereads durable roots and runtime sessions, then publishes a snapshot to every observer. */
  readonly refresh: (input: AgentSessionLiveRefreshInput) => Effect.Effect<void, HostError>;
  readonly list: (
    input: AgentSessionLiveListInput,
  ) => Effect.Effect<ReadonlyArray<AgentSessionLiveSnapshot>, HostError>;
  /** Lists sessions affected by runtime lifecycle actions across all repositories. */
  readonly listRuntimeSessions: (
    runtimeProfileId: RuntimeProfileId,
  ) => Effect.Effect<ReadonlyArray<AgentSessionLiveSnapshot>, HostError>;
  readonly read: (
    input: AgentSessionLiveReadInput,
  ) => Effect.Effect<AgentSessionLiveReadResult, HostError>;
  readonly loadContext: (
    input: WithRuntimeSessionScope<AgentSessionLiveLoadContextInput>,
  ) => Effect.Effect<AgentSessionContextUsage | null, HostError>;
  readonly loadSessionDiff: (
    input: AgentSessionLiveLoadDiffInput,
  ) => Effect.Effect<ReadonlyArray<FileDiff>, HostError>;
  readonly replyApproval: (
    input: AgentSessionLiveReplyApprovalInput,
    options?: ApprovalReplyOptions,
  ) => Effect.Effect<void, HostError>;
  readonly replyQuestion: (
    input: WithRuntimeSessionScope<AgentSessionLiveReplyQuestionInput>,
  ) => Effect.Effect<void, HostError>;
  readonly allowDeniedAction: (
    input: AgentSessionLiveAllowDeniedActionInput,
  ) => Effect.Effect<void, HostError>;
  readonly startSession: (
    input: WithRuntimeSessionScope<AgentSessionControlStartInput> &
      AgentWorkStartOptions &
      AgentSessionLiveMcpLaunchOptions,
  ) => Effect.Effect<AgentSessionControlSummary, HostError>;
  readonly resumeSession: (
    input: WithRuntimeSessionScope<AgentSessionControlResumeInput> &
      AgentWorkStartOptions &
      AgentSessionLiveMcpLaunchOptions,
  ) => Effect.Effect<AgentSessionControlSummary, HostError>;
  readonly continueInterruptedTurn: (
    input: AgentSessionControlContinueInterruptedTurnInput &
      AgentWorkStartOptions &
      AgentSessionLiveMcpLaunchOptions,
  ) => Effect.Effect<AgentSessionControlSummary, HostError>;
  readonly forkSession: (
    input: WithRuntimeSessionScope<AgentSessionControlForkInput> &
      AgentWorkStartOptions &
      AgentSessionLiveMcpLaunchOptions,
  ) => Effect.Effect<AgentSessionControlSummary, HostError>;
  readonly sendUserMessage: (
    input: WithRuntimeSessionScope<AgentSessionControlSendInput> & AgentWorkStartOptions,
    options?: AgentSessionSendOptions,
  ) => Effect.Effect<AcceptedAgentInput, HostError>;
  readonly controlGoal: AgentSessionControlAdapterPort["controlGoal"];
  readonly updateSessionModel: (
    input: WithRuntimeSessionScope<AgentSessionControlUpdateModelInput> &
      AgentWorkStartOptions & { systemPrompt?: string | undefined },
  ) => Effect.Effect<void, HostError>;
  readonly updateSessionTitle: (
    input: AgentSessionControlUpdateTitleInput,
  ) => Effect.Effect<AgentSessionTitleUpdateOutcome, HostError>;
  readonly stopSession: (input: AgentSessionControlStopInput) => Effect.Effect<void, HostError>;
  readonly stopBackgroundTask: AgentSessionControlAdapterPort["stopBackgroundTask"];
  readonly releaseSession: (
    input: AgentSessionControlReleaseInput,
  ) => Effect.Effect<void, HostError>;
  readonly registerRuntimeAdapter: (
    adapter: AgentSessionLiveAdapterPort,
  ) => Effect.Effect<void, HostError>;
  readonly releaseRuntime: (
    runtimeId: string,
  ) => Effect.Effect<ReadonlyArray<AgentSessionLiveRef>, HostError>;
  readonly createRuntimeRegistration: (
    binding: AgentSessionLiveAdapterBinding,
  ) => AgentSessionLiveRegistration;
};

export type CreateAgentSessionLiveStateServiceInput = {
  readonly readSessionRootRefs?: (
    repoPath: string,
  ) => Effect.Effect<AgentSessionAuthorizedRoot[], HostError>;
  /** Resolves the persisted runtime profile ID of a saved session or handoff member. */
  readonly resolveSessionProfileId?: SessionProfileIdLookup | undefined;
  readonly persistence?: AgentSessionPersistencePort;
  readonly adapterRegistry: AgentSessionLiveAdapterRegistryPort;
  readonly runtimeAdmission: RuntimeAdmissionPort;
  readonly withProcessStartAdmission?: WithProcessStartAdmission | undefined;
  readonly faultLog: AgentSessionLiveFaultLogger;
  readonly publish: AgentSessionLiveEnvelopePublisher;
  readonly observeNotificationInput?: (
    envelope: AgentSessionLiveEnvelope,
    provenance: "baseline" | "live",
  ) => void;
  /** Feeds each live change to the host workflow observers: approvals, operations, and auto-resume. */
  readonly observeWorkflowInput?: (envelope: AgentSessionLiveEnvelope) => void;
  readonly projectLiveEnvelope?: (
    envelope: AgentSessionLiveEnvelope,
  ) => Effect.Effect<AgentSessionLiveEnvelope, HostError>;
  readonly coordinator?: LiveStateCoordinator;
  readonly messageQueues: AgentMessageQueueObserver;
  readonly liveSequence?: { value: number };
  /** Runs after a runtime adapter registers and restores its sessions. It must not block. */
  readonly onRuntimeRegistered?: (adapter: AgentSessionLiveAdapterPort) => void;
};
