import type { ClaudeLaunchPolicyPort } from "../../application/runtimes/claude-launch-policy";
import type { ClaudeGoalTracking } from "./claude-agent-sdk-goals";
import type { ErrorState } from "./claude-agent-sdk-errors";
import type { AgentSessionBackgroundTaskStopInput } from "@openducktor/contracts";
import type {
  PermissionResult,
  Query,
  SDKMessage,
  SDKUserMessage,
} from "@anthropic-ai/claude-agent-sdk";
import type {
  AgentEvent,
  AgentModelSelection,
  AgentSessionBackgroundWork,
  AgentSessionSummary,
  AgentSessionTodoItem,
  AgentUserMessageDisplayPart,
  ForkAgentSessionInput,
  ResumeAgentSessionInput,
  StartAgentSessionInput,
  WorkflowRolePolicyResolver,
} from "@openducktor/core";
import type { Effect, Fiber } from "effect";

export type {
  ClaudeAgentSdkService,
  ClaudeAgentSdkServiceError,
} from "../../application/runtimes/claude-agent-sdk-service";

import type {
  HostOperationErrorAggregate,
  HostValidationErrorAggregate,
} from "../../effect/host-errors";
import type { RuntimeSessionTarget } from "../../ports/runtime-registry-port";
import type { ToolDiscoveryPort } from "../../ports/tool-discovery-port";
import type { OpenDucktorMcpBridgeConnection } from "../mcp/openducktor-mcp-environment";
import type { HostRuntimeDistribution } from "../runtimes/runtime-distribution";
import type { AsyncInputQueue } from "./claude-agent-sdk-queue";
import type { ClaudeBackgroundToolState } from "./claude-agent-sdk-background-tools";
import type { ClaudeEventSession } from "./claude-agent-sdk-event-session";
import type { ClaudeNativeActivityState } from "./claude-agent-sdk-activity";
import type { ClaudeProtocolObject } from "./claude-agent-sdk-ingress-schemas";
import type { WorkspaceFileSearch } from "../file-search/workspace-file-search";
import type { ClaudeToolDenialRecord } from "./claude-agent-sdk-tool-denials";
import type { ClaudeSdkHelpers } from "./claude-sdk-helper-client";

/** Resolves the runner-local checkout folder of one workspace. */
type ClaudeCheckoutPathResolver = (
  workspaceId: string,
) => Effect.Effect<string, HostOperationErrorAggregate>;

export type ClaudeMcpBridgeConnectionResolver = (
  workspaceId: string,
) => Effect.Effect<OpenDucktorMcpBridgeConnection, HostOperationErrorAggregate>;

export type CreateClaudeAgentSdkServiceInput = {
  claudeExecutablePath: string;
  launchPolicy: ClaudeLaunchPolicyPort;
  emit?: ClaudeLiveEventEmitter;
  fileSearch?: WorkspaceFileSearch;
  onBackgroundFailure: (failure: HostOperationErrorAggregate) => Effect.Effect<void, never>;
  processEnv?: NodeJS.ProcessEnv;
  profileArguments?: readonly string[];
  redact?: (text: string) => string;
  profileLabel?: string;
  loginFolder?: string | null;
  sdkHelpers?: ClaudeSdkHelpers;
  onDispose?: () => Effect.Effect<void>;
  historyStorage?: "memory" | "disk";
  resolveMcpBridgeConnection: ClaudeMcpBridgeConnectionResolver;
  /** Tool paths in the checkout of a worktree session go to the worktree. */
  resolveCheckoutPath: ClaudeCheckoutPathResolver;
  /** The tools and workspace access of a workflow role in the task workflow of the session task. */
  resolveWorkflowRolePolicy: WorkflowRolePolicyResolver;
  /**
   * The composer prediction setting of the runner. Each live query reads it when it starts, so a
   * change applies to the queries that start after it.
   */
  composerPredictionsEnabled: () => boolean;
  runtimeDistribution: HostRuntimeDistribution;
  readRuntimeVersion?: () => string | null;
  sessionStore?: ClaudeSessionStore;
  toolDiscovery: ToolDiscoveryPort;
  now?: () => string;
  randomId?: () => string;
};

/**
 * A goal that Claude reports. No `end`: the goal is set, and the next message continues it.
 * `met`: Claude met the goal. `failed`: Claude found it impossible. `stopped`: Claude ended it for
 * another reason, such as an unrecoverable error.
 */
export type ClaudeNativeGoal = {
  readonly objective: string;
  readonly end?: "met" | "failed" | "stopped";
};

/**
 * The adapter read a new goal state of the session. `null`: no goal. `clearing`: OpenDucktor sent
 * `/goal clear`, and Claude has not replied yet.
 */
export type ClaudeGoalEvent = {
  readonly type: "session_goal_updated";
  readonly externalSessionId: string;
  readonly timestamp: string;
  readonly goal: ClaudeNativeGoal | null;
  readonly clearing?: true;
};

/** The background tasks of one session, with the tasks of its descendant sessions. */
export type ClaudeSessionBackgroundTasks = AgentSessionBackgroundWork & {
  readonly externalSessionId: string;
};

/**
 * The background tasks of a root session tree changed. `sessions` lists each session of the tree
 * that has a task or a pending result. The other sessions have none.
 */
export type ClaudeBackgroundTasksEvent = {
  readonly type: "session_background_tasks_updated";
  readonly externalSessionId: string;
  readonly timestamp: string;
  readonly sessions: readonly ClaudeSessionBackgroundTasks[];
};

export type ClaudeAgentSdkEvent = AgentEvent & { readonly statusUnavailable?: true };

/** Claude predicted the next prompt of the user after a turn of the root session. */
export type ClaudePromptSuggestionEvent = {
  readonly type: "session_prompt_suggestion";
  readonly externalSessionId: string;
  readonly timestamp: string;
  readonly suggestion: string;
};

/**
 * An event that the adapter reads from the transcript or the SDK stream, outside the transcript
 * events: a goal change, the task lists, or a prompt suggestion.
 */
export type ClaudeTranscriptLiveEvent =
  | ClaudeGoalEvent
  | ClaudeBackgroundTasksEvent
  | ClaudePromptSuggestionEvent;

/** An event that the Claude service publishes to the live session adapter. */
export type ClaudeLiveEvent = ClaudeAgentSdkEvent | ClaudeTranscriptLiveEvent;
export type ClaudeLiveEventEmitter = (
  session: ClaudeSessionContext,
  event: ClaudeLiveEvent,
) => void;
export type ClaudeToolInput = ClaudeProtocolObject;

export type ClaudeAgentSdkEventEmitter = (
  session: ClaudeSessionContext,
  event: ClaudeAgentSdkEvent,
) => void;

export type PendingApproval = {
  event: Extract<AgentEvent, { type: "approval_required" }>;
  /** The tool call that waits for the approval. */
  toolUseId?: string;
  resolve: (result: PermissionResult) => void;
};

export type PendingQuestion = {
  event: Extract<AgentEvent, { type: "question_required" }>;
  resolve: (answers: string[][]) => void;
};

export type ClaudeAcceptedUserMessage = {
  nativeInput?: { text: string; parts: AgentUserMessageDisplayPart[] };
  /** A message that the user did not write, such as an Allow consent. It is never shown. */
  hidden?: true;
  isManualCompaction?: true;
  messageId: string;
  model?: AgentModelSelection;
  parts: AgentUserMessageDisplayPart[];
  text: string;
  timestamp: string;
  /** The queue submission of the message. Every live event of the message names it. */
  submissionId?: string;
};

export type ClaudeSessionInput =
  | StartAgentSessionInput
  | ResumeAgentSessionInput
  | ForkAgentSessionInput;

export type ClaudeSessionActivity = "idle" | "running" | "stopped";

export type ClaudeManualCompactionState = {
  boundaryReceived: boolean;
  messageId: string;
};

export type ClaudeSessionQuery = AsyncGenerator<SDKMessage, void> &
  Pick<
    Query,
    | "applyFlagSettings"
    | "close"
    | "getContextUsage"
    | "initializationResult"
    | "interrupt"
    | "mcpServerStatus"
    | "setModel"
    | "stopTask"
  >;

type ClaudePendingUserMessageAdmission = {
  readonly admit: () => void;
  readonly reject: (reason: Error) => void;
};

export type ClaudeSession = ClaudeBackgroundToolState &
  ClaudeNativeActivityState &
  ErrorState & {
    disabledTools?: ReadonlySet<string>;
    appliedPermissionMode?: string;
    requestedPermissionMode?: string;
    acceptedUserMessages: ClaudeAcceptedUserMessage[];
    activeBackgroundSubagentTaskIds?: Set<string>;
    activeManualCompaction?: ClaudeManualCompactionState;
    activeSdkUserTurnCount: number;
    abortController: AbortController;
    activity: ClaudeSessionActivity;
    replyStartedAt?: string;
    externalSessionId: string;
    input: ClaudeSessionInput;
    /** The runner-local checkout folder of the workspace of the session. */
    checkoutPath: string;
    lastAssistantTextMessageId?: string;
    lastAssistantText?: string;
    lastAssistantTextFinal?: boolean;
    lastAssistantTextTurnIndex?: number;
    lastSuccessfulResultTurnIndex?: number;
    lastAssistantNativeUuid?: string;
    lastAssistantNativeUuidTurnIndex?: number;
    completedReplyChainIds?: Map<string, string>;
    model: AgentModelSelection | undefined;
    parentExternalSessionId?: string;
    pendingApprovals: Map<string, PendingApproval>;
    pendingQuestions: Map<string, PendingQuestion>;
    sdkInitiatedTurnActive?: boolean;
    /** A successful result waits for the SDK idle state, which then completes its turn. */
    resultAwaitsSdkIdle?: boolean;
    sdkState?: "idle" | "requires_action" | "running";
    pendingUserTurnCount: number;
    query: ClaudeSessionQuery;
    queue: AsyncInputQueue<SDKUserMessage>;
    runtimeId: string;
    startedAt: string;
    summary: AgentSessionSummary;
    streamAssistantMessageOrdinal: number;
    streamAssistantMessageIdsByBlockIndex: Map<number, string>;
    hiddenSubagentTaskIds?: Set<string>;
    subagentMessageIdsByTaskId: Map<string, string>;
    subagentAgentIdsByToolUseId?: Map<string, string>;
    subagentTaskIdsByToolUseId: Map<string, string>;
    subagentEventSessionsByToolUseId?: Map<string, ClaudeEventSession>;
    subagentEventSessionsByTaskId?: Map<string, ClaudeEventSession>;
    toolEndedAtMsByCallId: Map<string, number>;
    toolStartedAtMsByCallId: Map<string, number>;
    todosById: Map<string, AgentSessionTodoItem>;
    /** The calls of this session and its subagents that a policy denied without asking. */
    toolDenialsByCallId: Map<string, ClaudeToolDenialRecord>;
    /** Sent user messages that the CLI has not admitted yet, by message UUID. */
    pendingUserMessageAdmissions: Map<string, ClaudePendingUserMessageAdmission>;
    /** Steered messages that no turn has read yet, by message UUID. */
    unreadSteeredUserMessages: Map<string, ClaudeAcceptedUserMessage>;
    /** The user rejected an approval prompt, so the next `aborted_tools` result is interrupted. */
    userRejectStopsTurn?: true;
    /** The goal state that the adapter read. It exists after a restore or a goal command. */
    goalTracking?: ClaudeGoalTracking;
    /** The environment of the Claude process, which locates its transcript. */
    transcriptEnvironment: NodeJS.ProcessEnv;
    profileLabel?: string;
    loginFolder?: string | null;
    redact?: (text: string) => string;
  };

export type ClaudeSessionContext = Omit<ClaudeSession, "query">;

export type ClaudeSessionStore = {
  readonly sessions: Map<string, ClaudeSession>;
  /** Close local resources; the consumer can call this without joining itself. */
  close(session: ClaudeSession): void;
  confirmClosed(session: ClaudeSession): Effect.Effect<void, HostOperationErrorAggregate>;
  ownConsumer(
    session: ClaudeSession,
    fiber: Fiber.Fiber<void, HostOperationErrorAggregate>,
    canFinish: () => boolean,
  ): void;
  settle(session: ClaudeSession): Effect.Effect<void, HostOperationErrorAggregate>;
  finish(
    session: ClaudeSession,
    message: string,
    emit?: ClaudeAgentSdkEventEmitter,
    timestamp?: string,
  ): void;
  get(externalSessionId: string): ClaudeSession | undefined;
  /** Stops one background task of the session tree of the ref. An unknown task needs no stop. */
  stopBackgroundTask(
    input: AgentSessionBackgroundTaskStopInput,
  ): Effect.Effect<void, HostOperationErrorAggregate | HostValidationErrorAggregate>;
  /** Match the latest execution even after it leaves live state. */
  isLatest(session: ClaudeSessionContext): boolean;
  /** Include consumers that still run after close removes their session. */
  getForCleanup(externalSessionId: string): ClaudeSession | undefined;
  probeSessionStatus(
    input: RuntimeSessionTarget,
  ): Effect.Effect<{ supported: boolean; hasLiveSession: boolean }, never>;
  set(session: ClaudeSession): void;
  subscribeClose(listener: (session: ClaudeSession) => void): () => void;
  stopSession(
    input: RuntimeSessionTarget,
  ): Effect.Effect<void, HostOperationErrorAggregate | HostValidationErrorAggregate>;
  stopSessionsForRuntime(runtimeId: string): Effect.Effect<void, HostOperationErrorAggregate>;
  values(): IterableIterator<ClaudeSession>;
};
