import type { AgentTextGenerationInput, AgentToolDenialSource } from "@openducktor/contracts";
import type { ManagedMcpServerResolver, WorkflowRolePolicyResolver } from "@openducktor/core";
import type { CodexImageGenerationPreparer } from "./codex-image-generation";
import type {
  AgentSessionLiveRef,
  AgentSessionLiveSnapshot,
  CodexAppServerAccountRateLimitsResponse,
  CodexAppServerConfigReadParams,
  CodexAppServerConfigReadResponse,
  CodexAppServerConfigRequirementsReadResponse,
  CodexAppServerModelListResponse,
  CodexAppServerSkillsListResponse,
  CodexAppServerThreadForkResult,
  CodexAppServerThreadListResponse,
  CodexAppServerThreadReadParams,
  CodexAppServerThreadReadResponse,
  CodexAppServerThreadResumeResult,
  CodexAppServerThreadStartResult,
  CodexAppServerThreadTurnsListResponse,
  CodexAppServerThreadTurnsListParams,
  CodexAppServerThreadItemsReadParams,
  CodexAppServerThreadItemsReadResponse,
  CodexAppServerClientRequest,
  CodexAppServerFuzzyFileSearchParams,
  CodexAppServerFuzzyFileSearchResponse,
  CodexAppServerRequestId,
  CodexAppServerRequestResult,
  CodexAppServerRuntimeStreamEvent,
  CodexAppServerRespondError,
  CodexAppServerRespondResult,
  CodexAppServerSkillsListParams,
  CodexAppServerMcpServerOauthLoginParams,
  CodexAppServerMcpServerOauthLoginResponse,
  CodexAppServerMcpServerStatusListParams,
  CodexAppServerMcpServerStatusListResponse,
  CodexAppServerThreadCompactStartParams,
  CodexAppServerThreadCompactStartResult,
  CodexAppServerThreadGoalClearParams,
  CodexAppServerThreadGoalClearResult,
  CodexAppServerThreadGoalSetParams,
  CodexAppServerThreadSettingsUpdateParams,
  CodexAppServerThreadBackgroundTerminalsCleanParams,
  CodexAppServerThreadBackgroundTerminalsListParams,
  CodexAppServerThreadBackgroundTerminalsListResult,
  CodexAppServerThreadBackgroundTerminalsTerminateParams,
  CodexAppServerThreadBackgroundTerminalsTerminateResult,
  CodexAppServerThreadUnsubscribeParams,
  CodexAppServerThreadUnsubscribeResult,
  CodexAppServerThreadGoalSetResult,
  CodexAppServerThreadForkParams,
  CodexAppServerThreadListParams,
  CodexAppServerThreadResumeParams,
  CodexAppServerThreadSetNameParams,
  CodexAppServerThreadStartParams,
  CodexAppServerThreadSetNameResult,
  CodexAppServerTurnInterruptResult,
  CodexAppServerTurnStartResult,
  CodexAppServerTurnSteerResult,
  CodexAppServerTurnInterruptParams,
  CodexAppServerTurnStartParams,
  CodexAppServerTurnSteerParams,
  CodexAppServerUserInput,
  RuntimeApprovalReplyOutcome,
  CodexAppServerRequestParamsMap,
  CodexAppServerClientRequestMap,
} from "@openducktor/contracts";
import type {
  AgentEvent,
  AgentModelSelection,
  AgentSessionActivity,
  AgentSessionRuntimePolicy,
  AgentSessionSummary,
  BoundRuntimeRoute,
} from "@openducktor/core";
import type { CodexQuestionHistory } from "./codex-question-history";
import type { CodexFirstTurnHistory } from "./codex-first-turn-history";
import type {
  CodexRuntimeNotification,
  CodexRuntimeServerRequest,
} from "./codex-runtime-event-schema";
export type CodexJsonRpcRequest = CodexAppServerClientRequest;

export type CodexJsonRpcTransport = {
  /** Mark the response in stream order, before forwarding any later events from the same read. */
  request(
    request: CodexJsonRpcRequest,
    onResponse?: () => void,
  ): Promise<CodexAppServerRequestResult>;
};

type CodexJsonRpcTransportFactory = (runtimeId: string) => CodexJsonRpcTransport;

export type CodexServerRequestRecord = CodexRuntimeServerRequest;

export type CodexNotificationRecord = CodexRuntimeNotification & {
  receivedAt: string;
};

export type CodexSessionContextUsage = {
  totalTokens: number;
  contextWindow?: number;
};

type CodexLiveSessionLocator = {
  runtimeId: string;
  externalSessionId: string;
};

export type CodexLiveApprovalReplyInput = CodexLiveSessionLocator & {
  onIssued?: (() => void) | undefined;
  requestId: string;
  outcome: RuntimeApprovalReplyOutcome;
  message?: string;
  /** The host rejects the request for the read-only role, not for the user. */
  denialSource?: Extract<AgentToolDenialSource, "read_only_role"> | undefined;
};

export type CodexLiveQuestionReplyInput = CodexLiveSessionLocator & {
  requestId: string;
  answers: string[][];
};

export type CodexServerRequestResponder = (
  runtimeId: string,
  requestId: CodexAppServerRequestId,
  result?: CodexAppServerRespondResult,
  error?: CodexAppServerRespondError,
  onIssued?: () => void,
) => Promise<void>;

export type CodexAppServerStreamEvent = CodexAppServerRuntimeStreamEvent;

export type CodexModelListResponse = CodexAppServerModelListResponse;

export type CodexUserInput = CodexAppServerUserInput;
export type CodexTextElement = Extract<CodexUserInput, { type: "text" }>["text_elements"][number];

export type CodexTurnStartResult = CodexAppServerTurnStartResult;

export type CodexThreadStartResult = CodexAppServerThreadStartResult;
export type CodexThreadResumeResult = CodexAppServerThreadResumeResult;
export type CodexThreadForkResult = CodexAppServerThreadForkResult;

export type CodexThreadHistoryReadResponse = CodexAppServerThreadReadResponse;

/** The runner-local folder of the checkout. Codex reads its config and runs the thread there. */
export type CodexTextGenerationFolder = { repoPath: string };
/** A text generation in the folder of the checkout of its workspace. */
export type CodexTextGenerationInput = AgentTextGenerationInput & CodexTextGenerationFolder;

export type CodexSessionState = {
  awaitingResumedTurn?: boolean;
  summary: AgentSessionSummary;
  nativeName?: string | null;
  contextOwnerThreadId?: string;
  model?: AgentModelSelection;
  systemPrompt: string;
  runtimeId: string;
  runnerId: string;
  workspaceId: string;
  threadId: string;
  workingDirectory: string;
  runtimePolicy: AgentSessionRuntimePolicy;
  threadReadOnly?: boolean;
  preserveNativeSettings?: boolean;
  mcpOverrides?: ReadonlyArray<{ readonly name: string; readonly enabled: boolean }>;
  /**
   * Codex takes `turn/start` and approvals from OpenDucktor on this thread. Codex refuses direct
   * input to a multi-agent v2 child thread. `null`: Codex did not report it.
   */
  canAcceptDirectInput?: boolean | null;
  firstTurnHistory?: CodexFirstTurnHistory;
  /** True when the adapter knows that the thread never had a subagent. Unset: it does not know. */
  withoutSubagents?: boolean;
  /** The latest turn of the thread, after Codex reported its end. A new turn clears it. */
  latestFinishedTurnId?: string;
  liveStatus?: {
    classification: AgentSessionActivity;
  };
};

export type CodexAppServerClient = {
  configRead(params: CodexAppServerConfigReadParams): Promise<CodexAppServerConfigReadResponse>;
  configRequirementsRead(): Promise<CodexAppServerConfigRequirementsReadResponse>;
  experimentalFeatureList(
    params: CodexAppServerRequestParamsMap["experimentalFeature/list"],
  ): Promise<CodexAppServerClientRequestMap["experimentalFeature/list"]["result"]>;
  modelList(params?: CodexAppServerRequestParamsMap["model/list"]): Promise<CodexModelListResponse>;
  skillsList(params: CodexAppServerSkillsListParams): Promise<CodexAppServerSkillsListResponse>;
  mcpServerStatusList(
    params: CodexAppServerMcpServerStatusListParams,
  ): Promise<CodexAppServerMcpServerStatusListResponse>;
  mcpServerOauthLogin(
    params: CodexAppServerMcpServerOauthLoginParams,
  ): Promise<CodexAppServerMcpServerOauthLoginResponse>;
  threadStart(params: CodexAppServerThreadStartParams): Promise<CodexThreadStartResult>;
  threadResume(
    params: CodexAppServerThreadResumeParams,
    onResponse?: () => void,
  ): Promise<CodexThreadResumeResult>;
  threadFork(params: CodexAppServerThreadForkParams): Promise<CodexThreadForkResult>;
  threadSetName(
    params: CodexAppServerThreadSetNameParams,
  ): Promise<CodexAppServerThreadSetNameResult>;
  threadCompactStart(
    params: CodexAppServerThreadCompactStartParams,
  ): Promise<CodexAppServerThreadCompactStartResult>;
  threadGoalSet(
    params: CodexAppServerThreadGoalSetParams,
  ): Promise<CodexAppServerThreadGoalSetResult>;
  threadGoalClear(
    params: CodexAppServerThreadGoalClearParams,
  ): Promise<CodexAppServerThreadGoalClearResult>;
  threadUnsubscribe(
    params: CodexAppServerThreadUnsubscribeParams,
  ): Promise<CodexAppServerThreadUnsubscribeResult>;
  threadSettingsUpdate(
    params: CodexAppServerThreadSettingsUpdateParams,
  ): Promise<CodexAppServerThreadSetNameResult>;
  /** Holds the tool results of a thread while a user answers a request of OpenDucktor. */
  threadIncrementElicitation(
    params: CodexAppServerRequestParamsMap["thread/increment_elicitation"],
  ): Promise<CodexAppServerClientRequestMap["thread/increment_elicitation"]["result"]>;
  threadDecrementElicitation(
    params: CodexAppServerRequestParamsMap["thread/decrement_elicitation"],
  ): Promise<CodexAppServerClientRequestMap["thread/decrement_elicitation"]["result"]>;
  /** Tells the model that the user approved the action of a denied auto-review. */
  threadApproveGuardianDeniedAction(
    params: CodexAppServerRequestParamsMap["thread/approveGuardianDeniedAction"],
  ): Promise<CodexAppServerThreadSetNameResult>;
  /** Stops one background terminal. Codex answers after the process exits. */
  threadBackgroundTerminalsTerminate(
    params: CodexAppServerThreadBackgroundTerminalsTerminateParams,
  ): Promise<CodexAppServerThreadBackgroundTerminalsTerminateResult>;
  /** Lists one page of the running background terminals of a thread. */
  threadBackgroundTerminalsList(
    params: CodexAppServerThreadBackgroundTerminalsListParams,
  ): Promise<CodexAppServerThreadBackgroundTerminalsListResult>;
  /** Stops every background terminal of a thread. */
  threadBackgroundTerminalsClean(
    params: CodexAppServerThreadBackgroundTerminalsCleanParams,
  ): Promise<CodexAppServerThreadSetNameResult>;
  /** One model response on an ephemeral fork of an idle root thread. */
  threadSample(
    params: CodexAppServerRequestParamsMap["thread/sample"],
  ): Promise<CodexAppServerClientRequestMap["thread/sample"]["result"]>;
  turnSettingsUpdate(
    params: CodexAppServerRequestParamsMap["turn/settings/update"],
  ): Promise<CodexAppServerClientRequestMap["turn/settings/update"]["result"]>;
  turnStart(params: CodexAppServerTurnStartParams): Promise<CodexTurnStartResult>;
  turnSteer(params: CodexAppServerTurnSteerParams): Promise<CodexAppServerTurnSteerResult>;
  turnInterrupt(
    params: CodexAppServerTurnInterruptParams,
  ): Promise<CodexAppServerTurnInterruptResult>;
  fuzzyFileSearch(
    params: CodexAppServerFuzzyFileSearchParams,
  ): Promise<CodexAppServerFuzzyFileSearchResponse>;
  threadRead(params: CodexAppServerThreadReadParams): Promise<CodexAppServerThreadReadResponse>;
  threadList(params?: CodexAppServerThreadListParams): Promise<CodexAppServerThreadListResponse>;
  threadTurnsList(
    params: CodexAppServerThreadTurnsListParams,
  ): Promise<CodexAppServerThreadTurnsListResponse>;
  threadItemsRead(
    params: CodexAppServerThreadItemsReadParams,
  ): Promise<CodexAppServerThreadItemsReadResponse>;
  /** The usage of the signed-in account. */
  accountRateLimitsRead(): Promise<CodexAppServerAccountRateLimitsResponse>;
};

export type CodexAppServerAdapterOptions = {
  /** The one Codex runtime this adapter instance controls. */
  runtime: BoundRuntimeRoute;
  /**
   * Resolves the managed MCP server sent with every thread start, resume, and fork. A Workflow
   * designer thread also gets `openducktor_workflows` from it.
   */
  resolveManagedMcpServer: ManagedMcpServerResolver;
  /** Compares native and saved directory paths without changing the saved session identity. */
  directoriesMatch: (left: string, right: string) => Promise<boolean>;
  /** The tools and workspace access of a workflow role in the task workflow of the session task. */
  resolveWorkflowRolePolicy: WorkflowRolePolicyResolver;
  transportFactory: CodexJsonRpcTransportFactory;
  subscribeEvents: CodexAppServerEventSubscriber;
  onRuntimeEventQueueFailure: CodexRuntimeEventQueueFailureHandler;
  respondServerRequest: CodexServerRequestResponder;
  onLiveSessionMutation?: (mutation: CodexLiveSessionMutation) => void | Promise<void>;
  prepareImageGenerations?: CodexImageGenerationPreparer;
  questionHistory?: CodexQuestionHistory;
  /**
   * The version that the host read from the Codex executable, or `null` when it could not read
   * it. Without this reader, the version is unknown, so no background terminal offers Stop.
   */
  readRuntimeVersion?: () => string | null;
  /** Gets a failure to unload the thread of a released session. The release itself succeeded. */
  onThreadUnloadFailure?: (input: { runtimeId: string; error: Error }) => void;
};

export type CodexAppServerEventSubscriber = (
  runtimeId: string,
  listener: (event: CodexAppServerStreamEvent) => void,
) => Promise<() => void> | (() => void);

export type CodexRuntimeEventQueueFailureHandler = (input: {
  runtimeId: string;
  error: unknown;
}) => undefined;

export type CodexLiveSessionMutation = { provenance?: "baseline" | "live" } & (
  | { snapshotMode: "full"; removedRefs?: never }
  | { snapshotMode: "delta"; removedRefs: AgentSessionLiveRef[] }
) & {
    runtimeId: string;
    snapshots: AgentSessionLiveSnapshot[];
    transcriptEvents: AgentEvent[];
    catalogInvalidated: boolean;
    fault?: string;
    faultRef?: AgentSessionLiveRef;
  };
