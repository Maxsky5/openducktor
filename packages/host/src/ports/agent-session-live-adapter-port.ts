import type {
  RunnerOperationInput,
  RunnerOperationResult,
} from "@openducktor/contracts/runner-link";
import type {
  AgentGeneratedImageSource,
  AgentSessionGoalCommand,
  AgentSessionMcpLaunchPlan,
  AgentWorkStartOptions,
  WithRuntimeSessionScope,
} from "@openducktor/core";
import type {
  AgentGeneratedImageReadInput,
  AgentGeneratedImageBatch,
  AgentGeneratedImageBatchResult,
  AgentGeneratedImageBatchInput,
  AgentGeneratedImageDescribeInput,
  AgentGeneratedImageDescribeResult,
  RuntimeOperationFailure,
  AcceptedAgentInput,
  AgentSessionBackgroundTaskStopInput,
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
  AgentSessionLiveLoadContextInput,
  AgentSessionLiveReadResult,
  AgentSessionLiveRef,
  AgentSessionAuthorizedRoot,
  AgentSessionLiveAllowDeniedActionInput,
  AgentSessionLiveReplyApprovalInput,
  AgentSessionLiveReplyQuestionInput,
  AgentSessionLiveSnapshot,
  AgentSessionTranscriptEvent,
  RuntimeKind,
  RunnerWorkspaceRef,
  RuntimeProfileId,
  SessionMcpNotice,
  SlashCommandCatalog,
} from "@openducktor/contracts";
import type { Effect } from "effect";
import type { HostError } from "../effect/host-errors";
import type { AgentRuntimeQueryAdapterPort } from "./agent-runtime-query-port";

/** Host options for one user message. */
export type AgentSessionSendOptions = {
  readonly assertCurrent?: (() => void) | undefined;
  /**
   * The adapter calls it when it sends the native request that carries the message. If the send
   * fails before this call, the runtime did not get the message.
   */
  readonly onSent?: () => void;
};

/** One native goal action for a session. */
export type AgentSessionControlGoalInput = AgentSessionLiveRef & {
  readonly sessionScope: import("@openducktor/contracts").RuntimeSessionScope;
  readonly command: AgentSessionGoalCommand;
  /** New-turn context for `set`. An adapter that writes context before a turn uses it. */
  readonly systemPrompt?: string | undefined;
  readonly submissionId?: string | undefined;
};
export type ApprovalReplyOptions = {
  onIssued?: (() => void) | undefined;
  /** The host rejects the request for the read-only role, not for the user. */
  denialSource?: "read_only_role" | undefined;
};

type AgentSessionCatalogInvalidation = {
  readonly runnerId: string;
  readonly workspaceId: string;
  readonly runtimeKind: RuntimeKind;
  readonly workingDirectory?: string;
};

export type AgentSessionLiveAdapterChange = { readonly provenance?: "baseline" | "live" } & (
  | {
      readonly type: "session_upsert";
      readonly snapshot: AgentSessionLiveSnapshot;
    }
  | {
      readonly type: "session_removed";
      readonly ref: AgentSessionLiveRef;
    }
  | {
      readonly type: "transcript_event";
      readonly event: AgentSessionTranscriptEvent;
    }
  | ({ readonly type: "catalog_invalidated" } & AgentSessionCatalogInvalidation)
  | {
      readonly type: "slash_command_catalog_updated";
      readonly runnerId: string;
      readonly workspaceId: string;
      readonly runtimeKind: RuntimeKind;
      readonly workingDirectory: string;
      readonly catalog: SlashCommandCatalog;
    }
  | {
      readonly type: "runtime_notice";
      readonly runnerId: string;
      readonly workspaceId: string;
      readonly runtimeKind: RuntimeKind;
      readonly message: string;
    }
  | {
      readonly type: "fault";
      readonly runtimeOperationFailure?: RuntimeOperationFailure;
      readonly runnerId: string;
      readonly workspaceId: string;
      readonly message: string;
      readonly operation?: string;
      readonly ref?: AgentSessionLiveRef;
      /** The current status of `ref` could not be read, so its last snapshot can be stale. */
      readonly statusUnavailable?: true;
    }
  | {
      /**
       * The runtime predicted the next prompt of the user after the last turn of a root session.
       * `null` withdraws the prediction. The live state applies the prediction rules and never
       * publishes this change as an envelope.
       */
      readonly type: "composer_prediction";
      readonly ref: AgentSessionLiveRef;
      readonly text: string | null;
    }
);

/** A predicted next prompt of a runtime. The live state takes it and never publishes it. */
export type AgentSessionComposerPredictionChange = Extract<
  AgentSessionLiveAdapterChange,
  { type: "composer_prediction" }
>;

/** A change that the live state publishes to clients as an envelope. */
export type AgentSessionLivePublishedChange = Exclude<
  AgentSessionLiveAdapterChange,
  AgentSessionComposerPredictionChange
>;

export type AgentSessionLiveAdapterMutation<Success> = {
  readonly value: Success;
  readonly changes: ReadonlyArray<AgentSessionLiveAdapterChange>;
  readonly admittedRoot?: AgentSessionAuthorizedRoot | undefined;
};

/** Routing metadata of one shared runtime profile instance. It never crosses the host boundary. */
export type AgentSessionLiveAdapterBinding = {
  readonly runtimeId: string;
  readonly runtimeKind: RuntimeKind;
  readonly runtimeProfileId: RuntimeProfileId;
};

type RunLiveMutation = <A>(
  mutation: Effect.Effect<AgentSessionLiveAdapterMutation<A>, HostError>,
) => Effect.Effect<A, HostError>;

/** A nominal lease. Its bound mutation method retains identity when a caller copies it. */
export class AgentSessionLiveRegistration implements AgentSessionLiveAdapterBinding {
  readonly runtimeId: string;
  readonly runtimeKind: RuntimeKind;
  readonly runtimeProfileId: RuntimeProfileId;
  readonly #run: RunLiveMutation;

  constructor(binding: AgentSessionLiveAdapterBinding, run: RunLiveMutation) {
    this.runtimeId = binding.runtimeId;
    this.runtimeKind = binding.runtimeKind;
    this.runtimeProfileId = binding.runtimeProfileId;
    this.#run = run;
  }

  readonly runMutation: RunLiveMutation = (mutation) => this.#run(mutation);
}

/** The workspace identifies the caller. The resolved profile selects the runtime. */
export type AgentSessionLiveAdapterScope = Pick<
  AgentSessionLiveRef,
  "runnerId" | "workspaceId" | "runtimeKind"
> & {
  readonly runtimeProfileId: RuntimeProfileId;
};

type AgentSessionLiveAdapterBase = {
  /** A restored native thread can be read-only even if the current profile is writable. */
  readonly isSessionReadOnly?: (ref: AgentSessionLiveRef) => Effect.Effect<boolean, HostError>;
  readonly resolvePendingApproval: (
    input: AgentSessionLiveRef & { requestId: string },
  ) => Effect.Effect<
    {
      owner: AgentSessionLiveRef;
      request: import("@openducktor/contracts").AgentSessionLivePendingApprovalRequest;
    },
    HostError
  >;
  readonly claudeToolCatalog?: import("./claude-tool-catalog-port").ClaudeToolCatalogPort;
  readonly textGeneration: import("./agent-text-generation-port").AgentTextGenerationPort;
  readonly agentAssets: import("./runtime-agent-asset-port").RuntimeAgentAssetPort;
  readonly sessionTransfer?: import("@openducktor/core").RuntimeSessionTransferPort;
  readonly sessionImport: import("./runtime-session-import-port").RuntimeSessionImportPort;
  readonly queries: AgentRuntimeQueryAdapterPort;
  readonly beginGeneratedImageBatch: (
    input: AgentGeneratedImageBatchInput,
  ) => Effect.Effect<AgentGeneratedImageBatchResult, HostError>;
  readonly releaseGeneratedImageBatch: (
    input: AgentGeneratedImageBatch,
  ) => Effect.Effect<void, HostError>;
  readonly describeGeneratedImages: (
    input: AgentGeneratedImageDescribeInput,
  ) => Effect.Effect<AgentGeneratedImageDescribeResult, HostError>;
  readonly resolveGeneratedImageSource: (
    input: AgentGeneratedImageReadInput,
  ) => Effect.Effect<AgentGeneratedImageSource, HostError>;
  readonly binding: AgentSessionLiveRegistration;
  /** Reads the sessions of one workspace checkout again. Sessions of other checkouts stay unchanged. */
  readonly refreshSnapshots?: (
    scope: RunnerWorkspaceRef,
    roots?: AgentSessionAuthorizedRoot[],
  ) => Effect.Effect<void, HostError>;
  /**
   * Resolves the caller binding ID that a runtime gives its managed MCP server to the session
   * that holds it. Only a runtime that cannot name the calling session in a call has it.
   */
  readonly resolveCallerBinding?: (
    callerBindingId: string,
  ) => Effect.Effect<AgentSessionLiveRef | null, HostError>;
  /** Lists every live session of this runtime, across all workspaces. */
  readonly listSnapshots: () => Effect.Effect<ReadonlyArray<AgentSessionLiveSnapshot>, HostError>;
  readonly readSnapshot: (
    ref: AgentSessionLiveRef,
  ) => Effect.Effect<AgentSessionLiveReadResult, HostError>;
  readonly loadContext: (
    input: WithRuntimeSessionScope<AgentSessionLiveLoadContextInput>,
  ) => Effect.Effect<AgentSessionContextUsage | null, HostError>;
  readonly replyApproval: (
    input: AgentSessionLiveReplyApprovalInput,
    options?: ApprovalReplyOptions,
  ) => Effect.Effect<void, HostError>;
  /**
   * Keeps the agent from going on without the result of its running tool calls while OpenDucktor
   * asks the user during a call. Each hold needs one release. Only a runtime that gives a long call
   * back to the model before it ends has it.
   */
  readonly holdToolResults?: (
    ref: AgentSessionLiveRef,
    held: boolean,
  ) => Effect.Effect<void, HostError>;
  readonly replyQuestion: (
    input: WithRuntimeSessionScope<AgentSessionLiveReplyQuestionInput>,
  ) => Effect.Effect<void, HostError>;
  /** Returns terminal transcript updates under the lifecycle lock, without re-entering it. */
  readonly settleRuntimeTranscript?: () => Effect.Effect<
    ReadonlyArray<AgentSessionTranscriptEvent>,
    HostError
  >;
  /** Clears only this runtime and returns the public sessions that disappeared. */
  readonly releaseRuntime: () => Effect.Effect<ReadonlyArray<AgentSessionLiveRef>, HostError>;
  /**
   * Releases cached watchers, indexes, or pending session unloads held on `directory` when no live
   * session of this runtime still uses `directory`, so worktree removal can delete the folder.
   */
  readonly releaseDirectory: (directory: string) => Effect.Effect<void, HostError>;
  /**
   * Asks the runtime for the next prompt of the user after the last completed turn of an idle root
   * session. It changes no history and runs no tools. `null` means no prediction. Only a runtime
   * that predicts on request has it; a push runtime sends `composer_prediction` changes instead.
   */
  readonly predictNextPrompt?: (input: {
    readonly ref: AgentSessionLiveRef;
  }) => Effect.Effect<string | null, HostError>;
};

export type AgentSessionControlContinueInterruptedTurnInput = Omit<
  WithRuntimeSessionScope<AgentSessionControlResumeInput>,
  "resumeMode"
>;

/** `renamed` commits the new summary. `not_attached` means the runtime holds no session with that id. */
export type AgentSessionTitleUpdateOutcome =
  | { readonly status: "renamed" }
  | { readonly status: "not_attached" };

export type AgentSessionMcpStartOptions = {
  readonly mcpPlan?: AgentSessionMcpLaunchPlan | undefined;
};

export type AgentSessionControlLaunchSummary = AgentSessionControlSummary & {
  readonly mcpNotices?: ReadonlyArray<SessionMcpNotice> | undefined;
};

export type SideChatForkSource = RunnerOperationInput<"live.sideChatFork">["input"];
export type SideChatNativeFork = NonNullable<RunnerOperationResult<"live.sideChatFork">>;

export type AgentSessionControlAdapterPort = {
  readonly startSession: (
    input: WithRuntimeSessionScope<AgentSessionControlStartInput> &
      AgentWorkStartOptions &
      AgentSessionMcpStartOptions,
  ) => Effect.Effect<AgentSessionControlLaunchSummary, HostError>;
  readonly resumeSession: (
    input: WithRuntimeSessionScope<AgentSessionControlResumeInput> &
      AgentWorkStartOptions &
      AgentSessionMcpStartOptions,
  ) => Effect.Effect<AgentSessionControlLaunchSummary, HostError>;
  readonly continueInterruptedTurn: (
    input: AgentSessionControlContinueInterruptedTurnInput &
      AgentWorkStartOptions &
      AgentSessionMcpStartOptions,
  ) => Effect.Effect<AgentSessionControlLaunchSummary, HostError>;
  readonly forkSession: (
    input: WithRuntimeSessionScope<AgentSessionControlForkInput> & {
      activeForkMessageId?: string | undefined;
    } & AgentWorkStartOptions &
      AgentSessionMcpStartOptions,
  ) => Effect.Effect<AgentSessionControlLaunchSummary, HostError>;
  readonly sendUserMessage: (
    input: WithRuntimeSessionScope<AgentSessionControlSendInput> & AgentWorkStartOptions,
    options?: AgentSessionSendOptions,
  ) => Effect.Effect<AcceptedAgentInput, HostError>;
  /**
   * Runs one native goal action. It returns `command_accepted` with `commandName: "goal"` after
   * the runtime accepts the action, and fails with the runtime reason when the runtime refuses.
   * It never writes the goal of the snapshot; the runtime reports the goal state.
   */
  readonly controlGoal: (
    input: AgentSessionControlGoalInput & AgentWorkStartOptions,
    options?: Pick<AgentSessionSendOptions, "assertCurrent" | "onSent">,
  ) => Effect.Effect<AcceptedAgentInput, HostError>;
  readonly updateSessionModel: (
    input: WithRuntimeSessionScope<AgentSessionControlUpdateModelInput> &
      AgentWorkStartOptions & { systemPrompt?: string | undefined },
  ) => Effect.Effect<void, HostError>;
  readonly updateSessionTitle: (
    input: AgentSessionControlUpdateTitleInput,
  ) => Effect.Effect<AgentSessionTitleUpdateOutcome, HostError>;
  readonly stopSession: (input: AgentSessionControlStopInput) => Effect.Effect<void, HostError>;
  /**
   * Stops one background task of the session tree of the ref. A task that does not run in that
   * tree gives success with no runtime call. It resolves when the runtime accepts the stop. The
   * task leaves the snapshot when the runtime reports its end.
   */
  readonly stopBackgroundTask: (
    input: AgentSessionBackgroundTaskStopInput,
  ) => Effect.Effect<void, HostError>;
  readonly releaseSession: (
    input: AgentSessionControlReleaseInput,
  ) => Effect.Effect<void, HostError>;
  /**
   * Tells the agent that the user allows one call that a policy denied, and lets the agent go on.
   * It accepts only an `available` entry of the snapshot `deniedActions`. A runtime without it
   * cannot allow denied calls.
   */
  readonly allowDeniedAction?: (
    input: AgentSessionLiveAllowDeniedActionInput,
  ) => Effect.Effect<void, HostError>;
};

export type AgentSessionRuntimeAdapterPort = AgentSessionLiveAdapterBase &
  AgentSessionControlAdapterPort & {
    readonly sideChatFork: (
      source: SideChatForkSource,
    ) => Effect.Effect<SideChatNativeFork | null, HostError>;
  };

export type AgentSessionLiveAdapterPort = AgentSessionRuntimeAdapterPort;

export type AgentSessionLiveAdapterRegistryPort = {
  readonly register: (adapter: AgentSessionLiveAdapterPort) => Effect.Effect<void, HostError>;
  readonly remove: (runtimeId: string) => Effect.Effect<AgentSessionLiveAdapterPort | null>;
  readonly list: () => ReadonlyArray<AgentSessionLiveAdapterPort>;
  readonly resolveForScope: (
    scope: AgentSessionLiveAdapterScope,
  ) => Effect.Effect<AgentSessionLiveAdapterPort, HostError>;
};
