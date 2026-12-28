import type {
  ClaudeToolCatalog,
  ClaudeToolCatalogInput,
  AgentSessionContextUsage,
  AgentSessionControlUpdateTitleInput,
  FileDiff,
  FileStatus,
  SessionLiveMcpServersResponse,
} from "@openducktor/contracts";
import type {
  AcceptedAgentUserMessage,
  UsageLimitStop,
  AgentEvent,
  AgentFileSearchResult,
  AgentRuntimeCatalogRead,
  AgentSessionHistoryMessage,
  AgentSessionSummary,
  AgentSessionTitleUpdateResult,
  AgentSessionTodoItem,
  ContinueInterruptedAgentTurnInput,
  ForkAgentSessionInput,
  LoadAgentRuntimeCatalogInput,
  LoadAgentFileStatusInput,
  LoadAgentSessionDiffInput,
  LoadAgentSessionHistoryInput,
  LoadAgentSessionTodosInput,
  ReplyApprovalInput,
  ReplyQuestionInput,
  ResumeAgentSessionInput,
  RuntimeSessionImportRequest,
  SearchAgentFilesInput,
  SendAgentUserMessageInput,
  SessionRef,
  StartAgentSessionInput,
  UpdateControlledAgentSessionModelInput,
} from "@openducktor/core";
import type { Effect } from "effect";
import type {
  HostOperationErrorAggregate,
  HostValidationErrorAggregate,
} from "../../effect/host-errors";
import type {
  AgentSessionSendOptions,
  ApprovalReplyOptions,
} from "../../ports/agent-session-live-adapter-port";
import type { RuntimeSessionTarget } from "../../ports/runtime-registry-port";

export type ClaudeAgentSdkServiceError = HostOperationErrorAggregate | HostValidationErrorAggregate;

export type ClaudePendingInputResolution = {
  readonly event: Extract<AgentEvent, { type: "approval_resolved" | "question_resolved" }>;
  readonly complete: () => void;
};

export type ClaudeAgentSdkService = {
  loadToolCatalog(
    input: ClaudeToolCatalogInput,
  ): Effect.Effect<ClaudeToolCatalog, ClaudeAgentSdkServiceError>;
  inspectSessionForImport(
    input: RuntimeSessionImportRequest,
    runtimeId: string,
  ): Effect.Effect<
    {
      metadata: import("@openducktor/contracts").WorkspaceSessionExternal;
      selectedModel: import("@openducktor/contracts").AgentSessionModelSelection | null;
      attach: Effect.Effect<AgentSessionSummary, ClaudeAgentSdkServiceError>;
    },
    ClaudeAgentSdkServiceError
  >;

  resolveSessionParent(input: SessionRef): Effect.Effect<string | null, ClaudeAgentSdkServiceError>;
  /** `onSessionId` gets the ID of the new session before the session can emit an event. */
  startSession(
    input: StartAgentSessionInput,
    runtimeId: string,
    onSessionId: (externalSessionId: string) => void,
  ): Effect.Effect<AgentSessionSummary, ClaudeAgentSdkServiceError>;
  resumeSession(
    input: ResumeAgentSessionInput,
    runtimeId: string,
  ): Effect.Effect<AgentSessionSummary, ClaudeAgentSdkServiceError>;
  /** Reports native admission before the remaining continuation startup work settles. */
  continueInterruptedTurn(
    input: ContinueInterruptedAgentTurnInput,
    runtimeId: string,
    onContinuationAdmission?: () => void,
  ): Effect.Effect<AgentSessionSummary, ClaudeAgentSdkServiceError>;
  /** `onSessionId` gets the ID of the fork before the fork can emit an event. */
  forkSession(
    input: ForkAgentSessionInput,
    runtimeId: string,
    onSessionId: (externalSessionId: string) => void,
  ): Effect.Effect<AgentSessionSummary, ClaudeAgentSdkServiceError>;
  releaseSession(input: SessionRef): Effect.Effect<void, ClaudeAgentSdkServiceError>;
  loadRuntimeCatalog(
    input: LoadAgentRuntimeCatalogInput,
  ): Effect.Effect<AgentRuntimeCatalogRead, ClaudeAgentSdkServiceError>;
  searchFiles(
    input: SearchAgentFilesInput,
  ): Effect.Effect<AgentFileSearchResult[], ClaudeAgentSdkServiceError>;
  loadSessionHistory(
    input: LoadAgentSessionHistoryInput,
  ): Effect.Effect<AgentSessionHistoryMessage[], ClaudeAgentSdkServiceError>;
  loadSessionTodos(
    input: LoadAgentSessionTodosInput,
  ): Effect.Effect<AgentSessionTodoItem[], ClaudeAgentSdkServiceError>;
  loadSessionMcpServers(
    input: SessionRef,
  ): Effect.Effect<SessionLiveMcpServersResponse, ClaudeAgentSdkServiceError>;
  /**
   * Creates a read of the usage-limit stop of the latest turn of a root session from its
   * transcript. The reads of one reader share one listing of the transcripts.
   */
  createUsageLimitStopReader(): (
    input: SessionRef,
  ) => Effect.Effect<UsageLimitStop | null, ClaudeAgentSdkServiceError>;
  loadSessionContextUsage(
    input: LoadAgentSessionHistoryInput,
  ): Effect.Effect<AgentSessionContextUsage | null, ClaudeAgentSdkServiceError>;
  /** Attaches the session first if it has no process. `runProcessStart` runs that start. */
  updateSessionModel(
    input: UpdateControlledAgentSessionModelInput,
    runtimeId: string,
    runProcessStart: <Value, Failure>(
      start: Effect.Effect<Value, Failure>,
    ) => Effect.Effect<Value, Failure>,
  ): Effect.Effect<void, ClaudeAgentSdkServiceError>;
  updateSessionTitle(
    input: AgentSessionControlUpdateTitleInput,
  ): Effect.Effect<AgentSessionTitleUpdateResult, ClaudeAgentSdkServiceError>;
  /**
   * `onSent` runs when a message that starts a turn enters the Claude SDK input queue. A steer
   * does not call it. `hidden` sends a message that the user did not write, which no reader shows.
   */
  sendUserMessage(
    input: SendAgentUserMessageInput,
    runtimeId: string,
    options?: Pick<AgentSessionSendOptions, "onSent" | "assertCurrent"> & {
      hidden?: true | undefined;
    },
  ): Effect.Effect<AcceptedAgentUserMessage, ClaudeAgentSdkServiceError>;
  /** `denialSource` marks a reject that the host sends for the read-only role. */
  prepareApprovalReply(
    input: ReplyApprovalInput,
    denialSource?: ApprovalReplyOptions["denialSource"],
  ): Effect.Effect<ClaudePendingInputResolution, ClaudeAgentSdkServiceError>;
  resolvePendingApproval(
    input: import("@openducktor/contracts").AgentSessionLiveRef & { requestId: string },
  ): Effect.Effect<
    {
      owner: import("@openducktor/contracts").AgentSessionLiveRef;
      root: import("@openducktor/contracts").AgentSessionLiveRef;
    },
    ClaudeAgentSdkServiceError
  >;
  prepareQuestionReply(
    input: ReplyQuestionInput,
  ): Effect.Effect<ClaudePendingInputResolution, ClaudeAgentSdkServiceError>;
  /** Finds the session by runtime kind, external session ID, and working directory. */
  stopSession(input: RuntimeSessionTarget): Effect.Effect<void, ClaudeAgentSdkServiceError>;
  probeSessionStatus(input: RuntimeSessionTarget): Effect.Effect<
    {
      supported: boolean;
      hasLiveSession: boolean;
    },
    never
  >;
  loadSessionDiff(
    input: LoadAgentSessionDiffInput,
  ): Effect.Effect<FileDiff[], ClaudeAgentSdkServiceError>;
  loadFileStatus(
    input: LoadAgentFileStatusInput,
  ): Effect.Effect<FileStatus[], ClaudeAgentSdkServiceError>;
  stopSessionsForRuntime(runtimeId: string): Effect.Effect<void, HostOperationErrorAggregate>;
  dispose(): Effect.Effect<void>;
};
