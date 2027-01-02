import type { createStartedSessionRoots } from "./started-session-roots";
import type {
  AgentWorkStartOptions,
  WithRuntimeSessionScope,
  WorkflowRolePolicy,
} from "@openducktor/core";
import type {
  AcceptedAgentInput,
  SubagentBinding,
  SubagentLaunch,
  SubagentActivation,
  AgentSessionContextUsage,
  AgentSessionControlForkInput,
  AgentSessionControlReleaseInput,
  AgentSessionControlResumeInput,
  AgentSessionControlSendInput,
  AgentSessionControlStartInput,
  AgentSessionControlStopInput,
  AgentSessionControlSummary,
  AgentSessionControlUpdateTitleInput,
  AgentSessionLiveAttachInput,
  AgentSessionLiveEnvelope,
  AgentSessionLiveLoadContextInput,
  AgentSessionLiveReadInput,
  AgentSessionLiveReadResult,
  AgentSessionLivePendingApprovalRequest,
  AgentSessionLiveRef,
  AgentSessionAuthorizedRoot,
  AgentSessionLiveRefreshInput,
  AgentSessionLiveAllowDeniedActionInput,
  AgentSessionLiveReplyApprovalInput,
  AgentSessionLiveReplyQuestionInput,
  AgentSessionLiveSnapshot,
  AgentSessionLiveSnapshotEnvelope,
  RunnerWorkspaceRef,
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
  AgentSessionLiveEnvelopePublisher,
  AgentSessionLiveFaultLogger,
} from "./agent-session-live-envelope";
import type { ProcessStartAdmissionPort } from "../../ports/process-start-admission-port";
import type { RuntimeAdmissionPort } from "../../ports/runtime-admission-port";
import type { SessionProfileIdLookup } from "./session-profile-resolver";

/**
 * The role policy that a start, fork, or resume of a workflow session binds to its session on the
 * runner. A resume without it keeps the policy that the session has.
 */
export type AgentSessionRolePolicyOption = {
  readonly rolePolicy?: WorkflowRolePolicy | undefined;
};

/** A session control of the live state that also takes the role policy of its session. */
type WithRolePolicy<Control> = Control extends (
  input: infer Input,
) => Effect.Effect<infer Success, infer Failure>
  ? (input: Input & AgentSessionRolePolicyOption) => Effect.Effect<Success, Failure>
  : never;

/**
 * The methods of the live state that server use cases call. The live state belongs to the runner,
 * so the server reaches it through runner operations. Runner services, such as runtime adapters
 * and the approval policy, use the other methods in the runner.
 */
export type AgentSessionLiveControlPort = Omit<
  AgentSessionLiveStateService,
  | "startSession"
  | "forkSession"
  | "resumeSession"
  | "readStartedRoots"
  | "sessionActivations"
  | "mayNameWorkspaceSession"
  | "listRuntimeSessions"
  | "resolvePendingApproval"
  | "reportApprovalPolicyFailure"
  | "reportPersistenceFault"
  | "publishUsageLimitAutoResume"
  | "replyApproval"
  | "publishHostApprovals"
  | "findRuntimeSession"
  | "holdToolResults"
  | "registerRuntimeAdapter"
  | "releaseRuntime"
  | "createRuntimeRegistration"
  | "composerPredictions"
> & {
  readonly startSession: (
    input: Parameters<AgentSessionLiveStateService["startSession"]>[0] &
      AgentSessionRolePolicyOption & { delegation?: SubagentLaunch | undefined },
  ) => Effect.Effect<
    AgentSessionControlSummary & { delegation?: SubagentBinding | undefined },
    HostError
  >;
  readonly forkSession: WithRolePolicy<AgentSessionLiveStateService["forkSession"]>;
  readonly resumeSession: (
    input: Parameters<AgentSessionLiveStateService["resumeSession"]>[0] &
      AgentSessionRolePolicyOption & { delegation?: SubagentActivation | undefined },
  ) => Effect.Effect<AgentSessionControlSummary, HostError>;
  readonly readStartedRoots: (
    scope: RunnerWorkspaceRef,
  ) => Effect.Effect<AgentSessionAuthorizedRoot[], HostError>;
  readonly hasScheduledAutoResume: (ref: AgentSessionLiveRef) => Effect.Effect<boolean, HostError>;
  readonly resolveSessionProfileId: SessionProfileIdLookup;
};

export type AgentSessionLiveMcpLaunchOptions = AgentSessionMcpStartOptions & {
  readonly sideChat?: AgentSessionAuthorizedRoot["sideChat"];
  readonly preLaunchMcpNotices?: ReadonlyArray<SessionMcpNotice> | undefined;
};

export type AgentSessionLiveStateService = {
  readonly sessionActivations: ReturnType<typeof createStartedSessionRoots>["activations"];
  /**
   * The composer prediction setting of the runner. It stays off until the runner reads the saved
   * setting or the server pushes it. Turning it off clears every prediction.
   */
  readonly composerPredictions: {
    readonly enabled: () => boolean;
    /**
     * Applies the saved setting, and runs later prediction work with the services of the caller.
     * A failed read keeps predictions off and fails with the read error.
     */
    readonly initialize: <E>(readEnabled: Effect.Effect<boolean, E>) => Effect.Effect<void, E>;
    readonly setEnabled: (enabled: boolean) => Effect.Effect<void>;
    /** Interrupts the running prediction requests and publications. */
    readonly dispose: () => Effect.Effect<void>;
  };
  readonly finalizeStartupPreparation: (
    ref: AgentSessionLiveRef,
    expectedRuntimeId?: string,
  ) => Effect.Effect<StartupPreparedHandoff, HostError>;
  readonly readStartedRoots: (scope: RunnerWorkspaceRef) => AgentSessionAuthorizedRoot[];
  readonly mayNameWorkspaceSession: (ref: AgentSessionLiveRef) => boolean;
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
  /** Publishes the fault of a session fact that the server could not save. */
  readonly reportPersistenceFault: (
    ref: AgentSessionLiveRef,
    message: string,
  ) => Effect.Effect<void, HostError>;
  readonly publishOperation: (
    envelope: Extract<
      AgentSessionLiveEnvelope,
      { type: "session_operation_updated" | "submission_acknowledged" | "task_completion_updated" }
    >,
  ) => Effect.Effect<void, HostError>;
  readonly retainOperation: (
    observation: SessionOperationObservation,
  ) => Effect.Effect<void, HostError>;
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
  /**
   * Shows the permission requests of OpenDucktor itself in a live session, in place of its earlier
   * ones. It returns false for a session that is not live.
   */
  readonly publishHostApprovals: (
    ref: AgentSessionLiveRef,
    requests: readonly AgentSessionLivePendingApprovalRequest[],
  ) => Effect.Effect<boolean, HostError>;
  /** Holds or releases the results of the running tool calls of a session, when its runtime needs it. */
  readonly holdToolResults: (
    ref: AgentSessionLiveRef,
    held: boolean,
  ) => Effect.Effect<void, HostError>;
  /** Finds a live session by its native ID. */
  readonly findRuntimeSession: (
    session: Pick<AgentSessionLiveRef, "workspaceId" | "runtimeKind" | "externalSessionId">,
  ) => Effect.Effect<AgentSessionLiveRef | null, HostError>;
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
    input: RunnerWorkspaceRef,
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
  readonly sideChatFork: import("../../ports/agent-session-live-adapter-port").AgentSessionRuntimeAdapterPort["sideChatFork"];
  readonly forkSession: (
    input: WithRuntimeSessionScope<AgentSessionControlForkInput> & {
      activeForkMessageId?: string | undefined;
    } & AgentWorkStartOptions &
      AgentSessionLiveMcpLaunchOptions,
  ) => Effect.Effect<AgentSessionControlSummary, HostError>;
  readonly sendUserMessage: (
    input: WithRuntimeSessionScope<AgentSessionControlSendInput> &
      AgentWorkStartOptions & { notice?: true | undefined },
    options?: AgentSessionSendOptions,
  ) => Effect.Effect<AcceptedAgentInput, HostError>;
  readonly controlGoal: AgentSessionControlAdapterPort["controlGoal"];
  /** Only the server can restore the saved model after a failed commit. */
  readonly updateSessionModel: (
    input: Parameters<AgentSessionControlAdapterPort["updateSessionModel"]>[0],
    mode?: "restore",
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
  readonly readModelPreferences: import("../runtimes/runtime-model-selection").ReadModelPreferences;
  readonly readSessionRootRefs?: (
    scope: RunnerWorkspaceRef,
  ) => Effect.Effect<AgentSessionAuthorizedRoot[], HostError>;
  /** Resolves the persisted runtime profile ID of a saved session or handoff member. */
  readonly resolveSessionProfileId?: SessionProfileIdLookup | undefined;
  readonly persistence?: AgentSessionPersistencePort;
  readonly adapterRegistry: AgentSessionLiveAdapterRegistryPort;
  readonly runtimeAdmission: RuntimeAdmissionPort;
  /** The workspace admission of each runtime start. */
  readonly processStartAdmission: ProcessStartAdmissionPort;
  /**
   * Reads the role policies of the saved workflow sessions of a checkout before its runtimes
   * restore them, so runtime adapters can read each policy synchronously.
   */
  readonly primeRolePolicies?: (
    scope: RunnerWorkspaceRef,
    roots: ReadonlyArray<AgentSessionAuthorizedRoot>,
  ) => Effect.Effect<void, HostError>;
  readonly faultLog: AgentSessionLiveFaultLogger;
  readonly publish: AgentSessionLiveEnvelopePublisher;
  /**
   * Groups the publications of one batch of adapter changes. The message queues read the changes
   * of a group together, so a pause applies before a release of the same group.
   */
  readonly batchPublications: <A, E>(publications: Effect.Effect<A, E>) => Effect.Effect<A, E>;
  /** Feeds each live change to the live observers of the runner: approvals and auto-resume. */
  readonly observeWorkflowInput?: (envelope: AgentSessionLiveEnvelope) => void;
  /** Runs after a runtime adapter registers and restores its sessions. It must not block. */
  readonly onRuntimeRegistered?: (adapter: AgentSessionLiveAdapterPort) => void;
};
