import { isDeepStrictEqual } from "node:util";
import {
  GOAL_COMMAND_ACCEPTED,
  InterruptedTurnResumeError,
  type UsageLimitRecovery,
  type UsageLimitStop,
} from "@openducktor/core";
import { codexUsageRecovery, readCodexLatestUsageLimitStop } from "./codex-usage-limit";
import {
  assertAgentWorkStartCurrent,
  goalCommandStartsWork,
  markAgentWorkIssued,
  markAgentWorkAccepted,
  toClientRepositoryScope,
} from "@openducktor/core";
import { listCodexSessionMetadataPage, getCodexSessionMetadata } from "./codex-session-metadata";
import type { RuntimeSessionImportSource } from "@openducktor/core";
import {
  codexSessionRuntimeActivity,
  codexSubAgentSourceMetadata,
} from "./codex-app-server-threads";
import {
  AgentRuntimeQueryError,
  AgentSessionTurnActiveError,
  assertAgentRuntimeQuerySession,
  withSummaryTitle,
} from "@openducktor/core";
import type {
  AgentGeneratedImageBatch,
  AgentGeneratedImageBatchInput,
  AgentGeneratedImageDescribeInput,
  AgentSessionBackgroundTask,
  AgentSessionBackgroundTaskStopInput,
  AgentSessionLiveRef,
  AgentSessionControlUpdateTitleInput,
} from "@openducktor/contracts";
import type {
  AgentGeneratedImageReadInput,
  CodexAppServerConfigReadResponse,
  CodexAppServerMcpServerOauthLoginResponse,
  CodexAppServerMcpServerStatus,
  CodexAppServerMcpServerStatusListResponse,
  CodexAppServerSkillsListResponse,
} from "@openducktor/contracts";
import type { CodexMcpNotificationListener } from "./codex-asset-events";
import type { AgentGeneratedImageSource } from "@openducktor/core";
import { CodexGeneratedImageResolver } from "./codex-generated-image-resolver";
import {
  agentJsonAnswerMismatch,
  agentJsonOutputSchema,
  type AgentJsonGenerationInput,
  type AgentJsonOutputSchema,
  type AgentSessionLivePendingApprovalRequest,
  type AgentSessionLivePendingQuestionRequest,
  type AgentSessionLiveSnapshot,
  type CodexAppServerThreadResumeParams,
  type CodexAppServerJsonValue,
  agentSessionLiveSnapshotSchema,
  isAgentSessionTranscriptEventType,
  CODEX_RUNTIME_DESCRIPTOR,
  MANUAL_SESSION_COMPACTION_SLASH_COMMAND,
  type RuntimeDescriptor,
  slashCommandCatalogSchema,
  isManagedOdtMcpServerName,
  type SessionLiveMcpServer,
  type SessionLiveMcpServersResponse,
} from "@openducktor/contracts";
import type {
  AcceptedAgentUserMessage,
  AgentCatalogPort,
  AgentEvent,
  AgentFileSearchResult,
  AgentModelCatalog,
  AgentPendingApprovalRequest,
  AgentPendingQuestionRequest,
  AgentRuntimeCatalogRead,
  AgentSessionHistoryMessage,
  AgentSessionPort,
  AgentSessionRuntimeSnapshot,
  AgentSessionSummary,
  AgentModelSelection,
  AgentSessionTitleUpdateResult,
  AgentSessionTodoItem,
  AgentSkillCatalog,
  AgentSlashCommandCatalog,
  AgentWorkspaceInspectionPort,
  EventUnsubscribe,
  ContinueInterruptedAgentTurnInput,
  ForkAgentSessionInput,
  LoadAgentRuntimeCatalogInput,
  ListSessionRuntimeSnapshotsInput,
  LoadAgentFileStatusInput,
  LoadAgentSessionDiffInput,
  LoadAgentSessionHistoryInput,
  LoadAgentSessionTodosInput,
  RuntimePolicyBoundSessionRef,
  ReadSessionRuntimeSnapshotInput,
  ReplyApprovalInput,
  ReplyQuestionInput,
  ResumeAgentSessionInput,
  SearchAgentFilesInput,
  SendAgentUserMessageInput,
  SessionRef,
  StartAgentSessionInput,
  UpdateAgentSessionModelInput,
  AgentSessionGoalCommand,
  AgentWorkStartOptions,
} from "@openducktor/core";
import {
  agentSessionRefsEqual,
  classifyAgentSessionActivity,
  classifySystemSlashCommandInvocation,
  readCatalogSurface,
  withAgentSessionRef,
} from "@openducktor/core";
import { requireCodexPendingRequestKey } from "./codex-app-server-approvals";
import { codexApprovalResponseForRequest } from "./codex-app-server-requests";
import {
  type ActiveCodexTurn,
  isCodexThreadNotLoadedError,
  readCodexRpcError,
  unsupported,
} from "./codex-app-server-shared";
import type { CodexDeniedActionLocator } from "./codex-denied-actions";
import type { CodexDeniedActionClaim } from "./codex-tool-denials";
import { createCodexAcceptedUserMessage } from "./codex-app-server-streaming";
import {
  BACKGROUND_STOP_ROUNDS,
  interruptedTurnResumeError,
  stopBackgroundWork,
} from "@openducktor/core";
import type { CodexThreadInventory, CodexThreadStatusSnapshot } from "./codex-app-server-threads";
import { codexTodosFromThreadRead } from "./codex-app-server-transcript";
import { fileDiffsFromUnifiedDiff } from "./codex-file-diffs";
import { CodexLocalSessionState } from "./codex-local-session-state";
import { predictCodexNextPrompt } from "./codex-next-prompt";
import { CodexMessageAcceptedError } from "./codex-message-accepted-error";
import { CodexFirstTurnHistory } from "./codex-first-turn-history";
import { CodexPendingInputState } from "./codex-pending-input-state";
import { CodexQuestionHistory } from "./codex-question-history";
import { CodexAsyncQuestionState } from "./codex-async-questions";
import { CodexReleasedThreads } from "./codex-released-threads";
import { findRetainedSessionOwner } from "./codex-retained-session-owner";
import { releaseCodexRuntimeState } from "./codex-runtime-cleanup";
import { CodexRuntimeClientResolver } from "./codex-runtime-client-resolver";
import { CodexRuntimeSessionEvents } from "./codex-runtime-session-events";
import { CodexSessionEventBus } from "./codex-session-event-bus";
import { loadCodexSessionHistory, loadCodexToolPartHistory } from "./codex-session-history";
import { prepareCodexReplyForkChild, resolveCodexReplyForkBoundary } from "./codex-reply-fork";
import {
  assertCodexSessionRef,
  assertRuntimeContextCompatibleWithSession,
  preserveRuntimeContextForExistingThread,
  openSessionCovers,
  resolveCodexPolicyBoundSession,
  sessionStateFromExistingThread,
  sessionStateFromThreadResume,
  sessionStateFromThreadLaunch,
} from "./codex-session-lifecycle";
import {
  assertCodexRuntimePolicyBinding,
  codexPolicyLogEntry,
  codexTransportPolicy,
  requireCodexRuntimePolicy,
} from "./codex-session-policy";
import { codexSessionRef } from "./codex-session-ref";
import {
  codexGoalsEnabled,
  startPersistentGoal,
  pauseCodexGoalForStop,
  runCodexGoalCommand,
} from "./codex-goal-control";
import {
  listCodexSessionRuntimeSnapshots,
  readCodexSessionRuntimeSnapshot,
} from "./codex-session-runtime-snapshot-reader";
import {
  type CodexSessionScopePolicy,
  resolveCodexSessionScopePolicy,
} from "./codex-session-scope-policy";
import {
  type CodexSessionMcpOverride,
  type CodexThreadConfig,
  mapCodexMcpRuntimeStatus,
  resolveCodexThreadConfig,
} from "./codex-managed-mcp";
import { isWorkflowDesignerSessionScope } from "@openducktor/contracts";
import {
  requireCodexWorkflowDesignerModelReview,
  reviewedThreadClient,
} from "./codex-workflow-designer-review";
import {
  codexDelegationConfig,
  codexIsolationProblem,
  codexTextGenerationConfig,
} from "./codex-isolation-config";
import {
  CodexSubagentLinkState,
  type CodexSubagentRoute,
  codexSubagentRouteEventFields,
} from "./codex-subagent-link-state";
import { CodexThreadInventoryReader } from "./codex-thread-inventory";
import {
  requireNormalizedCodexToolInvocation,
  toCodexShownAnswers,
  toCodexToolQuestions,
} from "./codex-tool-normalizer";
import {
  type CodexTurnLifecycleContext,
  runningTurnOf,
  startCodexContinuationTurn,
  sendCodexUserMessage,
  sendCodexQuestionReply,
} from "./codex-turn-lifecycle";
import {
  assertCodexUserMessagePartsSupported,
  toCodexAsyncQuestionReplyInput,
} from "./codex-user-inputs";
import { codexAsyncQuestionReplyText, codexAsyncQuestionReplyTools } from "./codex-async-questions";
import { searchCodexFiles } from "./file-search";
import {
  CodexModels,
  requireModelSelection,
  toCatalog,
  toTransportModelSelection,
} from "./model-catalog";
import { toCodexSkillCatalog } from "./skill-catalog";
import type {
  CodexAppServerClient,
  CodexAppServerAdapterOptions,
  CodexLiveApprovalReplyInput,
  CodexLiveQuestionReplyInput,
  CodexServerRequestResponder,
  CodexSessionContextUsage,
  CodexSessionState,
  CodexTextGenerationFolder,
  CodexTextGenerationInput,
  CodexThreadResumeResult,
  CodexThreadForkParams,
} from "./types";
import { readCodexSubagentProfile } from "./codex-subagent-profile";
import {
  cleanCodexBackgroundTerminals,
  stopCodexBackgroundTerminal,
} from "./codex-background-terminal-control";
import {
  codexBackgroundTaskId,
  codexBackgroundTerminalStop,
  codexCommandList,
  codexStopSessionReleasedError,
} from "./codex-background-terminals";

const codexContinuationFailed = (
  externalSessionId: string,
  cause: unknown,
  nativeOutcome?: "accepted" | "uncertain" | "not_issued",
) =>
  interruptedTurnResumeError({
    reason: "continuation_failed",
    ...(cause instanceof InterruptedTurnResumeError && cause.nativeOutcome
      ? { nativeOutcome: cause.nativeOutcome }
      : nativeOutcome
        ? { nativeOutcome }
        : {}),
    message: `Codex could not continue the interrupted turn for session '${externalSessionId}': ${cause instanceof Error ? cause.message : String(cause)}`,
    cause,
  });

const toLivePendingApproval = (
  request: AgentPendingApprovalRequest,
): AgentSessionLivePendingApprovalRequest => {
  const liveRequest: AgentSessionLivePendingApprovalRequest = {
    requestId: request.requestId,
    requestType: request.requestType,
    title: request.title,
  };
  if (request.summary !== undefined) {
    liveRequest.summary = request.summary;
  }
  if (request.details !== undefined) {
    liveRequest.details = request.details;
  }
  if (request.affectedPaths !== undefined) {
    liveRequest.affectedPaths = [...request.affectedPaths];
  }
  if (request.command) {
    liveRequest.command = { command: request.command.command };
    if (request.command.workingDirectory !== undefined) {
      liveRequest.command.workingDirectory = request.command.workingDirectory;
    }
  }
  if (request.action) {
    liveRequest.action = { name: request.action.name };
    if (request.action.description !== undefined) {
      liveRequest.action.description = request.action.description;
    }
  }
  if (request.tool) {
    liveRequest.tool = { name: request.tool.name };
    if (request.tool.title !== undefined) {
      liveRequest.tool.title = request.tool.title;
    }
    if (request.tool.input !== undefined) {
      liveRequest.tool.input = request.tool.input;
    }
  }
  if (request.mutation !== undefined) {
    liveRequest.mutation = request.mutation;
  }
  if (request.supportedReplyOutcomes !== undefined) {
    liveRequest.supportedReplyOutcomes = [...request.supportedReplyOutcomes];
  }
  return liveRequest;
};

const toLivePendingQuestion = (
  request: AgentPendingQuestionRequest,
): AgentSessionLivePendingQuestionRequest => {
  const liveRequest: AgentSessionLivePendingQuestionRequest = {
    requestId: request.requestId,
    questions: toCodexToolQuestions(request.questions),
  };
  if (request.requestInstanceId !== undefined) {
    liveRequest.requestInstanceId = request.requestInstanceId;
  }
  if (request.blocking !== undefined) {
    liveRequest.blocking = request.blocking;
  }
  return liveRequest;
};

type CodexSendOptions = {
  onSent?: () => void;
  assertCurrent?: (() => void) | undefined;
};

export type CodexGoalControlInput = SessionRef &
  AgentWorkStartOptions & {
    readonly command: AgentSessionGoalCommand;
    readonly systemPrompt?: string | undefined;
  };

// Conservative bounds from the native model catalog, clamped by the effective configuration.
const CODEX_HANDOFF_CONTEXT_WINDOWS: ReadonlyMap<string, number> = new Map([
  ["gpt-6.3-astra", 272_000],
  ["gpt-6.2-sol", 500_000],
  ["gpt-6.2-astra", 272_000],
  ["gpt-6.1-terra", 500_000],
  ["gpt-6.1-sol", 500_000],
  ["gpt-6-astra", 272_000],
  ["gpt-6-sol", 272_000],
  ["gpt-6-luna", 272_000],
  ["gpt-5.6-sol", 272_000],
  ["gpt-5.6-terra", 272_000],
  ["gpt-5.6-luna", 272_000],
  ["gpt-5.5", 272_000],
  ["gpt-5.4", 272_000],
  ["gpt-5.3-codex", 272_000],
  ["gpt-5.2-codex", 272_000],
  ["gpt-5.2", 272_000],
]);

export class CodexAppServerAdapter
  implements AgentCatalogPort, AgentSessionPort, AgentWorkspaceInspectionPort
{
  private readonly runtimeClients: CodexRuntimeClientResolver;
  private readonly sessionEvents = new CodexSessionEventBus();
  private readonly pendingInput = new CodexPendingInputState();
  private readonly asyncQuestions = new CodexAsyncQuestionState();
  private readonly questionHistory: CodexQuestionHistory;
  private readonly activeTurnsBySessionId = new Map<string, ActiveCodexTurn>();
  private readonly freshTitleState = new WeakMap<CodexSessionState, "pending" | "tried">();
  private readonly localSessions: CodexLocalSessionState;
  private readonly releasedThreads: CodexReleasedThreads;
  private readonly runtimeEvents: CodexRuntimeSessionEvents;
  private readonly models = new CodexModels();
  private readonly threadInventory: CodexThreadInventoryReader;
  private readonly generatedImages: CodexGeneratedImageResolver;
  private readonly subagents = new CodexSubagentLinkState();
  /** The folders that reloaded their skills since the last skill change, by runtime. */
  private readonly skillReloads = new Map<string, Set<string>>();

  constructor(private readonly options: CodexAppServerAdapterOptions) {
    this.questionHistory = options.questionHistory ?? new CodexQuestionHistory();
    this.runtimeClients = new CodexRuntimeClientResolver(options);
    this.threadInventory = new CodexThreadInventoryReader(options.directoriesMatch);
    this.generatedImages = new CodexGeneratedImageResolver(
      this.runtimeClients,
      this.threadInventory,
      options.directoriesMatch,
      options.prepareImageGenerations,
    );
    const onLiveSessionMutation = options.onLiveSessionMutation;
    const onCatalogInvalidated = options.onCatalogInvalidated;
    const runtimeEventsDepsBase: Omit<
      ConstructorParameters<typeof CodexRuntimeSessionEvents>[0],
      "subscribeEvents" | "onRuntimeEventQueueFailure"
    > = {
      prepareImageGenerations: options.prepareImageGenerations,
      respondServerRequest: options.respondServerRequest,
      resolveWorkflowRolePolicy: options.resolveWorkflowRolePolicy,
      sessions: {
        get: (externalSessionId: string) => this.localSessions.get(externalSessionId),
        values: () => this.localSessions.values(),
      },
      activeTurnsBySessionId: this.activeTurnsBySessionId,
      sessionEvents: this.sessionEvents,
      pendingInput: this.pendingInput,
      asyncQuestions: this.asyncQuestions,
      subagents: this.subagents,
      deniedActions: {
        readThreadDirectInput: async (runtimeId, threadId) => {
          const { thread } = await this.runtimeClients
            .clientForRuntime(runtimeId)
            .threadRead({ threadId, includeTurns: false });
          return thread.canAcceptDirectInput;
        },
        clientForRuntime: (runtimeId) => this.runtimeClients.clientForRuntime(runtimeId),
        ensureSessionState: (input) => this.ensureSessionState(input),
        startContinuationTurn: (threadId) =>
          startCodexContinuationTurn(this.turnLifecycleContext(), threadId),
      },
      readSubagentProfile: (runtimeId, childThreadId, scope) =>
        readCodexSubagentProfile(
          this.runtimeClients.clientForRuntime(runtimeId),
          childThreadId,
          scope,
          options.directoriesMatch,
        ),
      updateThreadStatus: (
        runtimeId: string,
        threadId: string,
        status: CodexThreadStatusSnapshot,
      ) => this.threadInventory.updateThreadStatus(runtimeId, threadId, status),
    };
    if (onLiveSessionMutation) {
      runtimeEventsDepsBase.onLiveSessionMutation = ({ changedSessionIds, ...mutation }) =>
        onLiveSessionMutation({
          ...mutation,
          snapshotMode: "delta",
          removedRefs: [],
          snapshots: this.changedLiveSessionSnapshots(mutation.runtimeId, changedSessionIds),
        });
    }
    if (options.subscribeEvents) {
      const runtimeEventsDeps: ConstructorParameters<typeof CodexRuntimeSessionEvents>[0] = {
        ...runtimeEventsDepsBase,
        subscribeEvents: options.subscribeEvents,
        onRuntimeEventQueueFailure: options.onRuntimeEventQueueFailure,
      };
      if (onCatalogInvalidated) {
        runtimeEventsDeps.onCatalogInvalidated = onCatalogInvalidated;
      }
      this.runtimeEvents = new CodexRuntimeSessionEvents(runtimeEventsDeps);
    } else {
      const runtimeEventsDeps: ConstructorParameters<typeof CodexRuntimeSessionEvents>[0] = {
        ...runtimeEventsDepsBase,
      };
      if (onCatalogInvalidated) {
        runtimeEventsDeps.onCatalogInvalidated = onCatalogInvalidated;
      }
      this.runtimeEvents = new CodexRuntimeSessionEvents(runtimeEventsDeps);
    }
    this.localSessions = new CodexLocalSessionState({
      activeTurnsBySessionId: this.activeTurnsBySessionId,
      pendingInput: this.pendingInput,
      subagents: this.subagents,
      threadStatusOverrides: {
        clear: (runtimeId, threadId) => this.threadInventory.clearThreadStatus(runtimeId, threadId),
      },
      sessionEvents: {
        clear: (session) => this.sessionEvents.clear(codexSessionRef(session)),
      },
      runtimeEvents: this.runtimeEvents,
    });
    this.releasedThreads = new CodexReleasedThreads({
      sessions: this.localSessions,
      clientForRuntime: (runtimeId) => this.runtimeClients.clientForRuntime(runtimeId),
      readLoadedThreadIds: (runtimeId) =>
        this.threadInventory.fetchLoadedThreadIds(this.runtimeClients.clientForRuntime(runtimeId)),
      readRuntimeVersion: () => options.readRuntimeVersion?.() ?? null,
      onFailure: options.onThreadUnloadFailure,
    });
  }

  getRuntimeDefinition(): RuntimeDescriptor {
    return CODEX_RUNTIME_DESCRIPTOR;
  }

  listRuntimeDefinitions(): RuntimeDescriptor[] {
    return [this.getRuntimeDefinition()];
  }

  async prepareRuntime(runtimeId: string): Promise<void> {
    if (!this.options.subscribeEvents) {
      throw new Error(
        `Cannot prepare Codex runtime '${runtimeId}' because live event subscription is unavailable.`,
      );
    }
    this.requireServerRequestResponder(runtimeId);
    await this.runtimeEvents.ensureRuntimeEventSubscription(runtimeId);
    this.generatedImages.prepareRuntime(runtimeId);
  }

  resolveGeneratedImageSource(
    input: AgentGeneratedImageReadInput,
    signal?: AbortSignal,
  ): Promise<AgentGeneratedImageSource> {
    return this.generatedImages.resolve(input, signal);
  }

  beginGeneratedImageBatch(input: AgentGeneratedImageBatchInput, signal?: AbortSignal) {
    return this.generatedImages.beginBatch(input, signal);
  }

  releaseGeneratedImageBatch(input: AgentGeneratedImageBatch): void {
    this.generatedImages.releaseImageBatch(input);
  }

  describeGeneratedImages(input: AgentGeneratedImageDescribeInput, signal?: AbortSignal) {
    return this.generatedImages.describe(input, signal);
  }

  settleGeneratedImages(runtimeId: string, sessionRef?: SessionRef): AgentEvent[] {
    return this.runtimeEvents.settleGeneratedImages(runtimeId, sessionRef);
  }

  releaseRuntime(runtimeId: string): void {
    this.skillReloads.delete(runtimeId);
    this.generatedImages.releaseRuntime(runtimeId);
    releaseCodexRuntimeState(runtimeId, {
      releaseSessions: () => {
        this.releasedThreads.clear();
        this.settleGeneratedImages(runtimeId);
        this.localSessions.releaseRuntime(runtimeId);
      },
      clearPendingInput: () => this.pendingInput.clearRuntime(runtimeId),
      clearAsyncQuestions: () => this.asyncQuestions.clearRuntime(runtimeId),
      clearSubagents: () => this.subagents.clearRuntime(runtimeId),
      clearRuntimeEvents: () => this.runtimeEvents.clearRuntime(runtimeId),
      disposeThreadInventory: () => this.threadInventory.disposeRuntime(runtimeId),
    });
  }

  private requireServerRequestResponder(runtimeId: string): CodexServerRequestResponder {
    const respondServerRequest = this.options.respondServerRequest;
    if (!respondServerRequest) {
      throw new Error(
        `Cannot handle Codex live input for runtime '${runtimeId}' because server-request replies are unavailable.`,
      );
    }
    return respondServerRequest;
  }

  /** Configure live settings and bind the managed MCP servers for this thread. */
  private async threadConfig(
    client: CodexAppServerClient,
    { workspaceId, workingDirectory }: Pick<SessionRef, "workspaceId" | "workingDirectory">,
    sessionPolicy: CodexSessionScopePolicy,
    mcpOverrides?: ReadonlyArray<CodexSessionMcpOverride>,
  ): Promise<CodexThreadConfig & { "features.step_model_switching": true }> {
    if (sessionPolicy.sessionScope.subagent) {
      const [{ config: native, layers }, { requirements }] = await Promise.all([
        client.configRead({ cwd: workingDirectory, includeLayers: true }),
        client.configRequirementsRead(),
      ]);
      const problem = codexIsolationProblem({
        purpose: "a delegated session",
        featureRequirements: requirements?.featureRequirements,
        allowManagedHooksOnly: requirements?.allowManagedHooksOnly,
        layers: layers ?? [],
      });
      if (problem) throw new Error(`Cannot enforce the subagent tool restrictions. ${problem}`);
      const servers = Object.keys(native.mcp_servers ?? {}).filter(
        (name) => name !== "openducktor",
      );
      const config = await resolveCodexThreadConfig(
        this.options.resolveManagedMcpServer,
        workspaceId,
        sessionPolicy.enabledTools,
        "delegated",
        servers.map((name) => ({ name, enabled: false })),
      );
      return {
        ...config,
        ...codexDelegationConfig(sessionPolicy.runtimePolicy.commandNetworkAccess),
        "features.step_model_switching": true,
      };
    }
    const config = await resolveCodexThreadConfig(
      this.options.resolveManagedMcpServer,
      workspaceId,
      sessionPolicy.enabledTools,
      sessionPolicy.workflowDesigner ? "designer" : "session",
      mcpOverrides,
    );
    // Codex applies managed feature requirements after the per-thread overrides.
    return { ...config, "features.step_model_switching": true };
  }

  /**
   * The client of a session under `sessionPolicy`. A Workflow designer thread must keep user
   * review. A thread that does not keep it leaves the local sessions.
   */
  private sessionClient(
    client: CodexAppServerClient,
    sessionPolicy: CodexSessionScopePolicy,
  ): CodexAppServerClient {
    return reviewedThreadClient(client, sessionPolicy, (threadId) => {
      if (this.localSessions.has(threadId)) this.localSessions.release(threadId);
    });
  }

  /** Resolves the runtime client of a session under `sessionPolicy`. */
  private async resolveSessionClient(
    input: Parameters<CodexRuntimeClientResolver["resolve"]>[0],
    sessionPolicy: CodexSessionScopePolicy,
    action: string,
  ): Promise<{ runtimeId: string; client: CodexAppServerClient }> {
    const { runtimeId, client } = await this.runtimeClients.resolve(input, action);
    return { runtimeId, client: this.sessionClient(client, sessionPolicy) };
  }

  private clearThreadInventory(runtimeId: string): void {
    this.threadInventory.clearInventory(runtimeId);
  }

  private recordInventorySubagentRoutes(
    inventory: CodexThreadInventory,
    runtimeId: string,
    workingDirectory: string,
  ): void {
    for (const thread of inventory.threadsById.values()) {
      if (thread.cwd !== workingDirectory) {
        continue;
      }
      this.subagents.recordThread(thread, runtimeId);
    }
  }

  async startSession(input: StartAgentSessionInput): Promise<AgentSessionSummary> {
    assertCodexRuntimePolicyBinding(input, "start Codex session");
    const sessionPolicy = resolveCodexSessionScopePolicy(
      input,
      null,
      "start Codex session",
      this.options.resolveWorkflowRolePolicy,
    );
    const model = requireModelSelection(input.model);
    const { client, runtimeId } = await this.resolveSessionClient(
      input,
      sessionPolicy,
      "start session",
    );
    await this.runtimeEvents.ensureRuntimeEventSubscription(runtimeId);
    const { catalog } = await this.models.validate(client, runtimeId, model);
    const persistentGoals = catalog.data.some(
      (record) =>
        !record.hidden &&
        record.supportedReasoningEfforts.some((option) => option.reasoningEffort === "persistent"),
    );
    const transportModel = toTransportModelSelection(model);
    const policy = sessionPolicy.runtimePolicy;

    this.options.logSessionPolicy?.(
      codexPolicyLogEntry({
        operation: "thread/start",
        policy,
        runtimeId,
        workingDirectory: input.workingDirectory,
      }),
    );
    const config: Record<string, CodexAppServerJsonValue> = await this.threadConfig(
      client,
      input,
      sessionPolicy,
      input.mcpPlan?.overrides,
    );
    if (model.variant) config.model_reasoning_effort = model.variant;
    if (persistentGoals) config["features.goals"] = false;
    assertAgentWorkStartCurrent(input);
    const response = await client.threadStart({
      ...codexTransportPolicy(policy),
      config,
      cwd: input.workingDirectory,
      developerInstructions: input.systemPrompt,
      historyMode: "paginated",
      model: transportModel.model,
    });
    this.clearThreadInventory(runtimeId);
    const title = sessionPolicy.title;
    const session = sessionStateFromThreadLaunch(
      input,
      runtimeId,
      model,
      response,
      sessionPolicy.kind === "repository" ? undefined : title,
    );
    const { summary } = session;
    session.firstTurnHistory = new CodexFirstTurnHistory();
    this.localSessions.remember(session);
    if (sessionPolicy.kind === "repository") this.freshTitleState.set(session, "pending");
    this.runtimeEvents.initializeFreshThread(runtimeId, session.threadId);
    if (title !== undefined && sessionPolicy.kind !== "repository") {
      await client.threadSetName({
        threadId: session.threadId,
        name: title,
      });
    }

    return summary;
  }

  async resumeSession(input: ResumeAgentSessionInput): Promise<AgentSessionSummary> {
    return this.localSessions.openExclusively(input.externalSessionId, () =>
      this.resumeLockedSession(input),
    );
  }

  private async resumeLockedSession(input: ResumeAgentSessionInput): Promise<AgentSessionSummary> {
    assertCodexRuntimePolicyBinding(input, "resume Codex session");
    const sessionPolicy = resolveCodexSessionScopePolicy(
      input,
      input.externalSessionId,
      "resume Codex session",
      this.options.resolveWorkflowRolePolicy,
    );
    const current = this.localSessions.get(input.externalSessionId);
    if (current) {
      const currentRef = codexSessionRef(current);
      if (!agentSessionRefsEqual(currentRef, input)) {
        throw new Error(
          `Cannot resume Codex session '${input.externalSessionId}' from workspace '${input.workspaceId}' and working directory '${input.workingDirectory}' because the registered session belongs to workspace '${currentRef.workspaceId}' and working directory '${currentRef.workingDirectory}'.`,
        );
      }
      assertRuntimeContextCompatibleWithSession(current, input, "resume session");
      const registered = current.summary.sessionAssociation;
      const active = runningTurnOf(this.activeTurnsBySessionId, current.threadId) !== null;
      const delegated = sessionPolicy.sessionScope.subagent;
      if (
        registered.kind !== "unbound" &&
        registered.subagent &&
        registered.subagent.subagentId !== delegated?.subagentId
      )
        throw new Error(
          "Cannot resume this subagent without its original permission binding. Reopen its parent.",
        );
      const delegationChanged =
        delegated &&
        (registered.kind === "unbound" ||
          !isDeepStrictEqual(registered.subagent, delegated) ||
          current.runtimePolicy.kind !== "codex" ||
          !isDeepStrictEqual(current.runtimePolicy.policy, sessionPolicy.runtimePolicy));
      if (delegationChanged && active)
        throw new Error(
          "Wait for the current turn to finish before changing delegated permissions.",
        );
      if (
        registered.kind !== "unbound" &&
        !delegationChanged &&
        (active || this.freshTitleState.get(current) !== "tried")
      ) {
        assertAgentWorkStartCurrent(input);
        markAgentWorkAccepted(input);
        if (sessionPolicy.kind === "repository") {
          await this.applyRepositoryTitle(input, current, sessionPolicy.title, {
            tolerateFailure: true,
          });
          return { ...current.summary, firstTurnCompleted: !this.freshTitleState.has(current) };
        }
        return current.summary;
      }
    }
    if (
      sessionPolicy.preserveNativeSettings &&
      !input.systemPrompt &&
      (!current || current.preserveNativeSettings)
    ) {
      if (current) {
        const { client, runtimeId } = await this.resolveSessionClient(
          input,
          sessionPolicy,
          "resume session",
        );
        await this.runtimeEvents.ensureRuntimeEventSubscription(runtimeId);
        const config = await this.threadConfig(
          client,
          input,
          sessionPolicy,
          this.resolveInputMcpOverrides(input),
        );
        assertAgentWorkStartCurrent(input);
        markAgentWorkIssued(input);
        const response = await this.runtimeEvents.resumeReplay.withHold(
          input.externalSessionId,
          async (onResponse) => {
            const resumed = await this.resumeThread(
              client,
              runtimeId,
              {
                config,
                threadId: input.externalSessionId,
                excludeTurns: true,
              },
              onResponse,
            );
            if (
              resumed.thread.id !== input.externalSessionId ||
              !(await this.options.directoriesMatch(resumed.cwd, input.workingDirectory))
            )
              throw new Error("Codex resumed a different conversation or directory.");
            markAgentWorkAccepted(input);
            current.threadReadOnly = resumed.sandbox.type === "readOnly";
            this.runtimeEvents.restoreResumedTurn(current, resumed);
            return resumed;
          },
        );
        const previousTitleState = this.freshTitleState.get(current);
        this.freshTitleState.set(current, "pending");
        let firstTurnCompleted: boolean;
        try {
          firstTurnCompleted = await this.readFirstTurnCompleted(
            client,
            response,
            input.externalSessionId,
          );
        } catch (cause) {
          if (previousTitleState === undefined) this.freshTitleState.delete(current);
          else this.freshTitleState.set(current, previousTitleState);
          throw cause;
        }
        if (firstTurnCompleted) this.freshTitleState.delete(current);
        await this.applyRepositoryTitle(input, current, sessionPolicy.title, {
          tolerateFailure: true,
        });
        return { ...current.summary, firstTurnCompleted };
      }
      const { client, response, session } = await this.runtimeEvents.resumeReplay.withHold(
        input.externalSessionId,
        async (onResponse) => {
          const resumed = await this.resumeExistingThread(input, onResponse);
          markAgentWorkAccepted(input);
          this.localSessions.remember(resumed.session, resumed.response);
          this.freshTitleState.set(resumed.session, "pending");
          return resumed;
        },
      );
      let firstTurnCompleted: boolean;
      try {
        firstTurnCompleted = await this.readFirstTurnCompleted(
          client,
          response,
          input.externalSessionId,
        );
      } catch (cause) {
        this.localSessions.release(session.threadId);
        throw cause;
      }
      if (firstTurnCompleted) this.freshTitleState.delete(session);
      await this.applyRepositoryTitle(input, session, sessionPolicy.title, {
        tolerateFailure: true,
      });
      return { ...session.summary, firstTurnCompleted };
    }
    if (!input.model) {
      const session = await this.openThreadState(input);
      markAgentWorkAccepted(input);
      return session;
    }
    const model = requireModelSelection(input.model);
    const { client, runtimeId } = await this.resolveSessionClient(
      input,
      sessionPolicy,
      "resume session",
    );
    await this.runtimeEvents.ensureRuntimeEventSubscription(runtimeId);
    await this.models.validate(client, runtimeId, model);
    const policy = sessionPolicy.runtimePolicy;

    this.options.logSessionPolicy?.(
      codexPolicyLogEntry({
        operation: "thread/resume",
        policy,
        runtimeId,
        threadId: input.externalSessionId,
        workingDirectory: input.workingDirectory,
      }),
    );
    const threadResumeInput: CodexAppServerThreadResumeParams = {
      ...codexTransportPolicy(policy),
      config: await this.threadConfig(
        client,
        input,
        sessionPolicy,
        this.resolveInputMcpOverrides(input),
      ),
      threadId: input.externalSessionId,
      cwd: input.workingDirectory,
      excludeTurns: true,
      model: toTransportModelSelection(model).model,
    };
    const checkFirstTurn =
      sessionPolicy.kind === "repository" &&
      (!current || this.freshTitleState.get(current) === "pending");
    if (input.systemPrompt) {
      threadResumeInput.developerInstructions = input.systemPrompt;
    }
    assertAgentWorkStartCurrent(input);
    markAgentWorkIssued(input);
    const { firstTurnCompleted, session } = await this.runtimeEvents.resumeReplay.withHold(
      input.externalSessionId,
      async (onResponse) => {
        const response = await this.resumeThread(client, runtimeId, threadResumeInput, onResponse);
        const session = sessionStateFromThreadResume(input, runtimeId, model, response);
        markAgentWorkAccepted(input);
        const firstTurnCompleted =
          !checkFirstTurn ||
          (await this.readFirstTurnCompleted(client, response, input.externalSessionId));
        if (!firstTurnCompleted) this.freshTitleState.set(session, "pending");
        this.localSessions.remember(session, response);
        return { firstTurnCompleted, session };
      },
    );
    this.clearThreadInventory(runtimeId);
    const repositoryTitle = sessionPolicy.kind === "repository" ? sessionPolicy.title : undefined;
    await this.applyRepositoryTitle(input, session, repositoryTitle);

    return sessionPolicy.kind === "repository"
      ? { ...session.summary, firstTurnCompleted }
      : session.summary;
  }

  async continueInterruptedTurn(
    input: ContinueInterruptedAgentTurnInput,
  ): Promise<AgentSessionSummary> {
    assertCodexRuntimePolicyBinding(input, "continue Codex turn");
    const sessionPolicy = resolveCodexSessionScopePolicy(
      input,
      input.externalSessionId,
      "continue Codex turn",
      this.options.resolveWorkflowRolePolicy,
    );
    const current = this.localSessions.get(input.externalSessionId);
    if (current) {
      const currentRef = codexSessionRef(current);
      if (!agentSessionRefsEqual(currentRef, input)) {
        throw interruptedTurnResumeError({
          reason: "identity_mismatch",
          message: `Codex session '${input.externalSessionId}' is registered to workspace '${currentRef.workspaceId}' and working directory '${currentRef.workingDirectory}'.`,
        });
      }
      assertRuntimeContextCompatibleWithSession(current, input, "continue Codex turn", (message) =>
        interruptedTurnResumeError({ reason: "identity_mismatch", message }),
      );
    }
    const model = requireModelSelection(input.model);
    const { client, runtimeId } = await this.resolveSessionClient(
      input,
      sessionPolicy,
      "continue Codex turn",
    );
    await this.runtimeEvents.ensureRuntimeEventSubscription(runtimeId);
    await this.models.validate(client, runtimeId, model);

    // Only the status of the latest turn matters, so the reads skip the history.
    const [
      { thread },
      {
        data: [latestTurn],
      },
    ] = await Promise.all([
      client.threadRead({ threadId: input.externalSessionId, includeTurns: false }),
      client.threadTurnsList({
        threadId: input.externalSessionId,
        cursor: null,
        limit: 1,
        sortDirection: "desc",
        itemsView: "notLoaded",
      }),
    ]).catch((cause: unknown) => {
      throw isCodexThreadNotLoadedError(cause)
        ? interruptedTurnResumeError({
            reason: "session_not_found",
            message: `Codex thread '${input.externalSessionId}' no longer exists on the runtime.`,
            cause,
          })
        : interruptedTurnResumeError({
            reason: "probe_failed",
            message: `Cannot read the Codex thread for session '${input.externalSessionId}': ${cause instanceof Error ? cause.message : String(cause)}`,
            cause,
          });
    });
    const threadMatches =
      thread.id === input.externalSessionId &&
      (await this.options
        .directoriesMatch(thread.cwd, input.workingDirectory)
        .catch((cause: unknown) => {
          throw interruptedTurnResumeError({
            reason: "identity_mismatch",
            message: cause instanceof Error ? cause.message : String(cause),
            cause,
          });
        }));
    if (!threadMatches) {
      throw interruptedTurnResumeError({
        reason: "identity_mismatch",
        message: `Codex thread '${input.externalSessionId}' does not match the stored working directory '${input.workingDirectory}'.`,
      });
    }
    if (thread.status.type === "active" && thread.status.activeFlags.length > 0) {
      throw interruptedTurnResumeError({
        reason: "waiting_input",
        message: `Codex session '${input.externalSessionId}' is waiting for ${thread.status.activeFlags.join(" and ")}.`,
      });
    }
    if (thread.status.type === "active") {
      throw interruptedTurnResumeError({
        reason: "live_turn",
        message: `Codex session '${input.externalSessionId}' has a live turn.`,
      });
    }
    const liveSnapshot = this.listLiveSessionSnapshots(runtimeId).find(
      (snapshot) => snapshot.ref.externalSessionId === input.externalSessionId,
    );
    if (
      liveSnapshot &&
      (liveSnapshot.pendingApprovals.length > 0 || liveSnapshot.pendingQuestions.length > 0)
    ) {
      throw interruptedTurnResumeError({
        reason: "waiting_input",
        message: `Codex session '${input.externalSessionId}' is waiting for a pending approval or question.`,
      });
    }
    if (!latestTurn) {
      throw interruptedTurnResumeError({
        reason: "ineligible_turn_state",
        message: `Codex session '${input.externalSessionId}' has no turn to continue.`,
      });
    }
    if (latestTurn.status === "completed") {
      throw interruptedTurnResumeError({
        reason: "completed_turn",
        message: `Codex session '${input.externalSessionId}' has a completed latest turn.`,
      });
    }
    if (latestTurn.status === "inProgress") {
      throw interruptedTurnResumeError({
        reason: "live_turn",
        message: `Codex session '${input.externalSessionId}' has a live turn.`,
      });
    }

    // Codex keeps an interrupted thread open, so only a thread that is not open needs a resume.
    // The open session takes the current runtime policy, as for every other control.
    const session = await this.localSessions.openExclusively(input.externalSessionId, async () =>
      resolveCodexPolicyBoundSession({
        input,
        actions: { lookup: "continue the turn of", context: "continue Codex turn" },
        getSession: (externalSessionId) => this.localSessions.get(externalSessionId),
        bindSession: () =>
          this.openInterruptedThread(input, sessionPolicy, client, runtimeId, model),
        bindMissing: true,
      }),
    );
    let continuationIssued = false;
    const continuationContext = this.turnLifecycleContext();
    continuationContext.assertCurrent = () => input.workStartGuard?.assertCurrent();
    continuationContext.systemPrompt = input.systemPrompt;
    continuationContext.onSent = () => {
      continuationIssued = true;
      markAgentWorkIssued(input);
    };
    try {
      await startCodexContinuationTurn(continuationContext, input.externalSessionId, model);
      markAgentWorkAccepted(input);
    } catch (cause) {
      throw codexContinuationFailed(
        input.externalSessionId,
        cause,
        continuationIssued ? "uncertain" : "not_issued",
      );
    }
    return session.summary;
  }

  private async openInterruptedThread(
    input: ContinueInterruptedAgentTurnInput,
    sessionPolicy: CodexSessionScopePolicy,
    client: CodexAppServerClient,
    runtimeId: string,
    model: AgentModelSelection,
  ): Promise<CodexSessionState> {
    const policy = sessionPolicy.runtimePolicy;
    this.options.logSessionPolicy?.(
      codexPolicyLogEntry({
        operation: "thread/resume",
        policy,
        runtimeId,
        threadId: input.externalSessionId,
        workingDirectory: input.workingDirectory,
      }),
    );
    const threadResumeInput: CodexAppServerThreadResumeParams = {
      ...codexTransportPolicy(policy),
      config: await this.threadConfig(
        client,
        input,
        sessionPolicy,
        this.resolveInputMcpOverrides(input),
      ),
      threadId: input.externalSessionId,
      cwd: input.workingDirectory,
      excludeTurns: true,
      model: toTransportModelSelection(model).model,
    };
    if (input.systemPrompt) threadResumeInput.developerInstructions = input.systemPrompt;
    assertAgentWorkStartCurrent(input);
    const session = await this.runtimeEvents.resumeReplay.withHold(
      input.externalSessionId,
      async (onResponse) => {
        const response = await this.resumeThread(client, runtimeId, threadResumeInput, onResponse);
        const opened = sessionStateFromThreadResume(input, runtimeId, model, response);
        const repositoryTitle =
          sessionPolicy.kind === "repository" ? sessionPolicy.title : undefined;
        try {
          // A thread that cannot be prepared must not stay registered as a live session, or the
          // host would show a running session without a consumer.
          await this.applyRepositoryTitle(input, opened, repositoryTitle);
        } catch (cause) {
          throw codexContinuationFailed(input.externalSessionId, cause);
        }
        this.localSessions.remember(opened, response);
        return opened;
      },
    );
    this.clearThreadInventory(runtimeId);
    return session;
  }

  async forkSession(input: ForkAgentSessionInput): Promise<AgentSessionSummary> {
    if (input.forkPoint && input.runtimeHistoryAnchor !== undefined) {
      throw new Error("Select one Codex fork point. Do not combine a reply with a history anchor.");
    }
    assertCodexRuntimePolicyBinding(input, "fork Codex session");
    const sessionPolicy = resolveCodexSessionScopePolicy(
      input,
      null,
      "fork Codex session",
      this.options.resolveWorkflowRolePolicy,
    );
    const model = requireModelSelection(input.model);
    const { client, runtimeId } = await this.resolveSessionClient(
      input,
      sessionPolicy,
      "fork session",
    );
    await this.runtimeEvents.ensureRuntimeEventSubscription(runtimeId);
    await this.models.validate(client, runtimeId, model);
    const source =
      input.forkPoint || input.activeForkMessageId
        ? await this.threadInventory.readThreadHistory(client, {
            externalSessionId: input.parentExternalSessionId,
            workingDirectory: input.sourceWorkingDirectory ?? input.workingDirectory,
          })
        : undefined;
    if (
      input.activeForkMessageId &&
      !source?.thread.turns.some((turn) =>
        turn.items.some(
          (item) => item.type === "userMessage" && item.id === input.activeForkMessageId,
        ),
      )
    )
      throw new Error(
        "Codex has not saved this input. Wait for the turn to finish before forking.",
      );
    const replyBoundary =
      source && input.forkPoint
        ? resolveCodexReplyForkBoundary(source, input.forkPoint.messageId)
        : undefined;
    const policy = sessionPolicy.runtimePolicy;

    this.options.logSessionPolicy?.(
      codexPolicyLogEntry({
        operation: "thread/fork",
        policy,
        runtimeId,
        threadId: input.parentExternalSessionId,
        workingDirectory: input.workingDirectory,
      }),
    );
    const config = await this.threadConfig(client, input, sessionPolicy, input.mcpPlan?.overrides);
    assertAgentWorkStartCurrent(input);
    const request: CodexThreadForkParams = {
      ...codexTransportPolicy(policy),
      config,
      threadId: input.parentExternalSessionId,
      cwd: input.workingDirectory,
      developerInstructions: input.systemPrompt,
      excludeTurns: true,
      model: toTransportModelSelection(model).model,
    };
    if (replyBoundary) {
      request.lastTurnId = replyBoundary.lastTurnId;
    }
    if (replyBoundary || input.activeForkMessageId) request.deferGoalContinuation = true;
    const response = await client.threadFork(request);
    const childThreadId = response.thread.id;
    const isRegistered = this.localSessions.has(childThreadId);
    const ownsReplyFork =
      (replyBoundary !== undefined || input.activeForkMessageId !== undefined) &&
      childThreadId !== input.parentExternalSessionId &&
      !isRegistered &&
      response.thread.forkedFromId === input.parentExternalSessionId;
    try {
      this.clearThreadInventory(runtimeId);
      if (input.activeForkMessageId) {
        if (!ownsReplyFork)
          throw new Error("Codex did not return a distinct child of the selected session.");
        const { thread } = await this.threadInventory.readThreadHistory(client, {
          externalSessionId: childThreadId,
          workingDirectory: input.workingDirectory,
        });
        if (
          thread.status.type !== "idle" ||
          thread.turns.some((turn) => turn.status === "inProgress") ||
          !thread.turns.some((turn) =>
            turn.items.some(
              (item) => item.type === "userMessage" && item.id === input.activeForkMessageId,
            ),
          )
        )
          throw new Error("Codex did not return an idle snapshot containing the selected input.");
      }
      const preparedResponse = replyBoundary
        ? await prepareCodexReplyForkChild({
            client,
            threadInventory: this.threadInventory,
            response,
            parentThreadId: input.parentExternalSessionId,
            workingDirectory: input.workingDirectory,
            boundary: replyBoundary,
            isRegistered,
          })
        : response;
      const title = sessionPolicy.title;
      const session = sessionStateFromThreadLaunch(
        input,
        runtimeId,
        model,
        preparedResponse,
        title,
      );
      if (title !== undefined) {
        await client.threadSetName({
          threadId: session.threadId,
          name: title,
        });
        session.nativeName = title;
      }
      this.localSessions.remember(session);

      return session.summary;
    } catch (cause) {
      if (!ownsReplyFork) throw cause;
      const message = cause instanceof Error ? cause.message : String(cause);
      const failureMessage = `${message} The fork '${childThreadId}' remains in Codex history and is not registered in OpenDucktor. Inspect this fork before retrying.`;
      try {
        this.localSessions.release(childThreadId);
      } catch (cleanupCause) {
        const cleanupMessage =
          cleanupCause instanceof Error ? cleanupCause.message : String(cleanupCause);
        throw new AggregateError(
          [cause, cleanupCause],
          `${failureMessage} Could not release its local state: ${cleanupMessage}`,
          { cause },
        );
      }
      throw new Error(failureMessage, { cause });
    }
  }

  /**
   * The send resolves only after Codex admits the message. `onSent` runs when the native request
   * that carries the message goes to Codex.
   */
  async sendUserMessage(
    input: SendAgentUserMessageInput,
    options: CodexSendOptions = {},
  ): Promise<AcceptedAgentUserMessage> {
    assertCodexRuntimePolicyBinding(input, "send Codex user message");
    const scopePolicy = resolveCodexSessionScopePolicy(
      input,
      input.externalSessionId,
      "send Codex user message",
      this.options.resolveWorkflowRolePolicy,
    );
    const systemInvocation = classifySystemSlashCommandInvocation(input.parts);
    if (systemInvocation.kind === "not_system") {
      assertCodexUserMessagePartsSupported(input.parts);
    }
    const current = this.localSessions.get(input.externalSessionId);
    if (!current || current.summary.sessionAssociation.kind === "unbound")
      throw new Error("The Codex session is not attached. Reopen the chat before sending.");
    const session = await this.policyBoundSession(
      {
        runnerId: input.runnerId,
        workspaceId: input.workspaceId,
        runtimeKind: "codex",
        runtimePolicy: { kind: "codex", policy: scopePolicy.runtimePolicy },
        workingDirectory: input.workingDirectory,
        externalSessionId: input.externalSessionId,
        sessionScope: input.sessionScope,
        systemPrompt: input.systemPrompt,
      },
      { lookup: "send", context: "send user message" },
      false,
    );
    if (!session) throw new Error("The Codex session closed before sending. Reopen the chat.");
    return this.sendUserMessageFromBoundSession(input, session, systemInvocation, options);
  }

  /**
   * Runs one goal action of the user. Codex reports the new goal state on its event stream, so
   * this sets no goal state. A goal that starts work keeps the session running until Codex starts
   * the goal turn.
   */
  async controlGoal(
    input: CodexGoalControlInput,
    options: Pick<CodexSendOptions, "onSent" | "assertCurrent"> = {},
  ): Promise<typeof GOAL_COMMAND_ACCEPTED> {
    const session = this.requireRegisteredSession(input, "change the goal of");
    await this.runtimeEvents.ensureRuntimeEventSubscription(session.runtimeId);
    const assertCurrent = options.assertCurrent ?? input.workStartGuard?.assertCurrent;
    assertCurrent?.();
    const { goals } = this.runtimeEvents;
    const revisionBefore = goals.revision(session.runtimeId, session.threadId);
    const client = this.runtimeClients.clientForRuntime(session.runtimeId);
    const startsWork = goalCommandStartsWork(input.command);
    const onSent = () => {
      markAgentWorkIssued(input);
      options.onSent?.();
    };
    const savedGoals =
      goals.goal(session.runtimeId, session.threadId) !== undefined ||
      (await codexGoalsEnabled(client, session.threadId));
    assertCurrent?.();
    if (!savedGoals) {
      if (input.command.kind !== "set")
        throw new Error("Persistent turns have no saved goal. Use Stop to interrupt the turn.");
      const accepted = await startPersistentGoal({
        client,
        session,
        models: this.models,
        objective: input.command.objective,
        lifecycle: {
          ...this.turnLifecycleContext(),
          assertCurrent,
          onSent,
          systemPrompt: input.systemPrompt,
        },
        onAccepted: () => markAgentWorkAccepted(input),
      }).catch(async (cause: unknown) => {
        if (
          cause instanceof CodexMessageAcceptedError &&
          this.localSessions.get(session.threadId) === session
        ) {
          const message = cause.acceptedMessage;
          await this.publishAcceptedEvents(session, message, [message]);
        }
        throw cause;
      });
      await this.publishAcceptedEvents(session, accepted, [accepted]);
      return GOAL_COMMAND_ACCEPTED;
    }
    if (startsWork && session.model?.variant === "persistent") {
      throw new Error(
        "Select a different reasoning effort before starting or resuming a saved Codex goal.",
      );
    }
    // Codex starts goal turns itself, so they use the thread settings, not the settings of a
    // `turn/start`. The goal turns then run with the selected model, effort, and speed.
    if (startsWork && session.model) {
      await client.threadSettingsUpdate({
        threadId: session.threadId,
        ...toTransportModelSelection(session.model),
      });
      // A Stop during the settings update cancels the goal action before it starts work.
      assertCurrent?.();
    }
    // A Stop while Codex has not answered a set or resume still pauses the goal.
    const endActivation = startsWork
      ? goals.beginActivation(session.runtimeId, session.threadId)
      : () => {};
    await runCodexGoalCommand(client, session.threadId, input.command, {
      onSent,
    }).finally(endActivation);
    markAgentWorkAccepted(input);
    if (startsWork && goals.acceptActivation(session.runtimeId, session.threadId, revisionBefore)) {
      this.runtimeEvents.waitForGoalTurn(session);
    }
    return GOAL_COMMAND_ACCEPTED;
  }

  /**
   * One model answer in an ephemeral thread: Codex keeps no session, the sandbox is read-only, no
   * environment is open, and no approval can come. The thread turns off each configured MCP
   * server, hooks, notifications, plugins, apps, and the tool features, so the model cannot reach
   * a tool or run a command. Managed requirements and legacy managed config layers can undo those
   * overrides, so the adapter checks them first and starts no thread when they do. The thread has
   * no OpenDucktor session, so its events go only to the
   * answer wait. After `signal` aborts, the adapter starts no thread and no turn, and it releases a
   * thread that it already started.
   */
  async generateText(
    runtimeId: string,
    input: CodexTextGenerationInput,
    signal: AbortSignal,
  ): Promise<string> {
    return this.answerInIsolatedThread(runtimeId, input, null, signal);
  }

  /**
   * One model answer of `answerSchema`, in the same isolated thread as `generateText`. Codex
   * constrains the final message of the turn to the JSON Schema of `answerSchema`, so the message
   * is JSON text.
   */
  async generateJson<Answer>(
    runtimeId: string,
    input: AgentJsonGenerationInput<Answer> & CodexTextGenerationFolder,
    signal: AbortSignal,
  ): Promise<Answer> {
    const text = await this.answerInIsolatedThread(
      runtimeId,
      input,
      agentJsonOutputSchema(input.answerSchema),
      signal,
    );
    let value: unknown;
    try {
      value = JSON.parse(text);
    } catch (cause) {
      throw new Error(
        `Codex returned an answer that is not JSON, against its output schema: ${text}`,
        {
          cause,
        },
      );
    }
    const answer = input.answerSchema.safeParse(value);
    if (!answer.success) throw agentJsonAnswerMismatch("Codex", answer.error);
    return answer.data;
  }

  private async answerInIsolatedThread(
    runtimeId: string,
    input: CodexTextGenerationInput,
    outputSchema: AgentJsonOutputSchema | null,
    signal: AbortSignal,
  ): Promise<string> {
    await this.runtimeEvents.ensureRuntimeEventSubscription(runtimeId);
    const client = this.runtimeClients.clientForRuntime(runtimeId);
    const [, { config, layers }, { requirements }] = await Promise.all([
      this.models.validate(client, runtimeId, input.model),
      client.configRead({ cwd: input.repoPath, includeLayers: true }),
      client.configRequirementsRead(),
    ]);
    const transport = toTransportModelSelection(input.model);
    const problem = codexIsolationProblem({
      featureRequirements: requirements?.featureRequirements,
      allowManagedHooksOnly: requirements?.allowManagedHooksOnly,
      layers: layers ?? [],
    });
    if (problem !== null) throw new Error(problem);
    signal.throwIfAborted();
    const { thread } = await client.threadStart({
      cwd: input.repoPath,
      model: transport.model,
      ephemeral: true,
      approvalPolicy: "never",
      sandbox: "read-only",
      environments: [],
      config: codexTextGenerationConfig(Object.keys(config.mcp_servers ?? {})),
      developerInstructions: input.instructions,
    });
    if (signal.aborted) {
      await client.threadUnsubscribe({ threadId: thread.id }).catch(() => undefined);
      signal.throwIfAborted();
    }
    const { textAnswers } = this.runtimeEvents;
    // Wait before the turn request, so no event of the turn comes first. Await both together:
    // the answer can fail while Codex still handles the turn request.
    const answer = textAnswers.wait(runtimeId, thread.id);
    const turn = client.turnStart({
      threadId: thread.id,
      input: [{ type: "text", text: input.prompt, text_elements: [] }],
      ...transport,
      outputSchema,
    });
    // The host gives up at its deadline, so the turn must stop too, or it keeps using the model.
    let onAbort: () => void = () => undefined;
    const aborted = new Promise<never>((_resolve, reject) => {
      onAbort = () => reject(signal.reason);
    });
    signal.addEventListener("abort", onAbort, { once: true });
    let text: string;
    try {
      [text] = await Promise.race([Promise.all([answer, turn]), aborted]);
    } catch (cause) {
      textAnswers.forget(runtimeId, thread.id);
      // The first error is the cause. A failed interrupt or unsubscribe, for example after a
      // runtime stop, must not replace it.
      if (signal.aborted) {
        const started = await turn.catch(() => null);
        if (started)
          await client
            .turnInterrupt({ threadId: thread.id, turnId: started.turn.id })
            .catch(() => undefined);
      }
      await client.threadUnsubscribe({ threadId: thread.id }).catch(() => undefined);
      throw cause;
    } finally {
      signal.removeEventListener("abort", onAbort);
    }
    textAnswers.forget(runtimeId, thread.id);
    await client.threadUnsubscribe({ threadId: thread.id });
    return text;
  }

  requestSkillCatalogReload(runtimeId: string): void {
    this.skillReloads.set(runtimeId, new Set());
  }

  private takeSkillReload(runtimeId: string, cwd: string): boolean {
    const reloaded = this.skillReloads.get(runtimeId);
    if (!reloaded || reloaded.has(cwd)) return false;
    reloaded.add(cwd);
    return true;
  }

  async listAssetSkills(
    runtimeId: string,
    cwds: string[],
  ): Promise<CodexAppServerSkillsListResponse> {
    const client = this.runtimeClients.clientForRuntime(runtimeId);
    return client.skillsList({ cwds, forceReload: true });
  }

  async readConfigLayers(
    runtimeId: string,
    cwd: string,
  ): Promise<NonNullable<CodexAppServerConfigReadResponse["layers"]>> {
    const client = this.runtimeClients.clientForRuntime(runtimeId);
    const response = await client.configRead({ cwd, includeLayers: true });
    return response.layers ?? [];
  }

  async startAssetThread(runtimeId: string, cwd: string): Promise<string> {
    await this.runtimeEvents.ensureRuntimeEventSubscription(runtimeId);
    const client = this.runtimeClients.clientForRuntime(runtimeId);
    const { thread } = await client.threadStart({
      cwd,
      ephemeral: true,
      approvalPolicy: "never",
      sandbox: "read-only",
    });
    this.runtimeEvents.assetEvents.addThread(runtimeId, thread.id);
    return thread.id;
  }

  async releaseAssetThread(runtimeId: string, threadId: string): Promise<void> {
    this.runtimeEvents.assetEvents.removeThread(runtimeId, threadId);
    await this.runtimeClients.clientForRuntime(runtimeId).threadUnsubscribe({ threadId });
  }

  async loadSessionMcpServers(input: SessionRef): Promise<SessionLiveMcpServersResponse> {
    const session = this.localSessions.get(input.externalSessionId);
    if (!session) return { availability: "not_live" };
    assertCodexSessionRef(session, input, "load session MCP servers");
    const statuses = await this.listMcpServerStatuses(session.runtimeId, session.threadId);
    const servers: SessionLiveMcpServer[] = statuses
      .filter((server) => !isManagedOdtMcpServerName(server.name))
      .flatMap((server): SessionLiveMcpServer[] => {
        const mapped = mapCodexMcpRuntimeStatus(server);
        if (mapped === null) return [];
        return [{ name: server.name, ...mapped, hiddenForSession: false }];
      });
    return {
      availability: "live",
      note: null,
      servers,
    };
  }

  async listMcpServerStatuses(
    runtimeId: string,
    threadId: string | null,
  ): Promise<CodexAppServerMcpServerStatus[]> {
    const client = this.runtimeClients.clientForRuntime(runtimeId);
    const servers: CodexAppServerMcpServerStatus[] = [];
    let cursor: string | null = null;
    do {
      const page: CodexAppServerMcpServerStatusListResponse = await client.mcpServerStatusList({
        cursor,
        threadId,
        detail: "toolsAndAuthOnly",
      });
      servers.push(...page.data);
      cursor = page.nextCursor;
    } while (cursor);
    return servers;
  }

  async startMcpOauthLogin(
    runtimeId: string,
    params: { name: string; threadId: string | null; timeoutSecs: number },
  ): Promise<CodexAppServerMcpServerOauthLoginResponse> {
    return this.runtimeClients.clientForRuntime(runtimeId).mcpServerOauthLogin(params);
  }

  async subscribeMcpNotifications(
    runtimeId: string,
    listener: CodexMcpNotificationListener,
  ): Promise<() => void> {
    await this.runtimeEvents.ensureRuntimeEventSubscription(runtimeId);
    return this.runtimeEvents.assetEvents.subscribe(runtimeId, listener);
  }

  /**
   * An interrupt does not pause a Codex goal, so Stop pauses an active goal first. Otherwise Codex
   * starts the next goal turn when the thread goes idle.
   */
  async pauseGoalForStop(input: SessionRef): Promise<void> {
    const session = this.requireRegisteredSession(input, "stop");
    if (!this.runtimeEvents.goals.mayBeActive(session.runtimeId, session.threadId)) return;
    await pauseCodexGoalForStop(
      this.runtimeClients.clientForRuntime(session.runtimeId),
      session.threadId,
    );
    this.runtimeEvents.stopWaitingForGoalTurn(session);
  }

  private requireRegisteredSession(input: SessionRef, action: string): CodexSessionState {
    const session = this.localSessions.get(input.externalSessionId);
    if (!session) {
      throw new Error(
        `The Codex session '${input.externalSessionId}' is not attached, so OpenDucktor cannot ${action} it. Reopen the chat.`,
      );
    }
    const sessionRef = codexSessionRef(session);
    if (!agentSessionRefsEqual(sessionRef, input)) {
      throw new Error(
        `Cannot ${action} Codex session '${input.externalSessionId}' from workspace '${input.workspaceId}' and working directory '${input.workingDirectory}' because the registered session belongs to workspace '${sessionRef.workspaceId}' and working directory '${sessionRef.workingDirectory}'.`,
      );
    }
    return session;
  }

  private async sendUserMessageFromBoundSession(
    input: SendAgentUserMessageInput,
    session: CodexSessionState,
    systemInvocation: ReturnType<typeof classifySystemSlashCommandInvocation>,
    options: CodexSendOptions,
  ): Promise<AcceptedAgentUserMessage> {
    let resolvedQuestionRequestIds: readonly string[];
    const scope = session.summary.sessionAssociation;
    const verbatim = input.notice || (scope.kind !== "unbound" && !!scope.subagent);
    if (verbatim || systemInvocation.kind === "manual_session_compaction") {
      resolvedQuestionRequestIds = [];
    } else if (input.resolvedQuestionRequestIds !== undefined) {
      resolvedQuestionRequestIds = input.resolvedQuestionRequestIds;
    } else {
      resolvedQuestionRequestIds = this.asyncQuestions
        .pendingForSession(session.runtimeId, session.threadId)
        .map((request) => request.requestId);
    }
    const acceptedUserMessage = createCodexAcceptedUserMessage({
      session,
      parts: input.parts,
      model: session.model ?? undefined,
      resolvedQuestionRequestIds,
      submissionId: input.submissionId,
    });
    if (input.handoff) acceptedUserMessage.messageId = input.handoff.admissionId;
    if (systemInvocation.kind === "manual_session_compaction") {
      // Compaction is its own native operation, so it never joins running work.
      if (runningTurnOf(this.activeTurnsBySessionId, session.threadId)) {
        throw new AgentSessionTurnActiveError(session.threadId);
      }
      await this.runtimeEvents.ensureRuntimeEventSubscription(session.runtimeId);
      const client = this.runtimeClients.clientForRuntime(session.runtimeId);
      try {
        options.assertCurrent?.();
        const compacting = client.threadCompactStart({ threadId: session.threadId });
        options.onSent?.();
        await compacting;
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        throw new Error(`Codex failed to compact thread '${session.threadId}': ${message}`);
      }
      return acceptedUserMessage;
    }
    const context = this.turnLifecycleContext();
    if (options.onSent) context.onSent = options.onSent;
    context.assertCurrent = options.assertCurrent ?? input.workStartGuard?.assertCurrent;
    context.systemPrompt = input.delivery === "new_turn" ? input.systemPrompt : undefined;
    context.handoff = input.handoff;
    context.verbatim = verbatim;
    const accepted = await sendCodexUserMessage(
      context,
      input.externalSessionId,
      input.parts,
      acceptedUserMessage,
      input.delivery,
      resolvedQuestionRequestIds,
    );
    this.asyncQuestions.resolve(session.runtimeId, session.threadId, resolvedQuestionRequestIds);
    return accepted;
  }

  async loadRuntimeCatalog(input: LoadAgentRuntimeCatalogInput): Promise<AgentRuntimeCatalogRead> {
    const { client, runtimeId } = await this.runtimeClients.resolve(input, "load runtime catalog");
    const readModels = async (): Promise<AgentModelCatalog> =>
      toCatalog(await this.models.list(client, runtimeId));
    const readSlashCommands = async (): Promise<AgentSlashCommandCatalog> =>
      slashCommandCatalogSchema.parse({
        commands: [MANUAL_SESSION_COMPACTION_SLASH_COMMAND],
      });
    const readSkills = async (): Promise<AgentSkillCatalog> => {
      const forceReload = this.takeSkillReload(runtimeId, input.workingDirectory);
      const response = await client.skillsList({
        cwds: [input.workingDirectory],
        forceReload,
      });
      return toCodexSkillCatalog(response);
    };

    const [models, slashCommands, skills] = await Promise.all([
      readCatalogSurface(readModels),
      readCatalogSurface(readSlashCommands),
      readCatalogSurface(readSkills),
    ]);

    return {
      runtime: CODEX_RUNTIME_DESCRIPTOR,
      models,
      slashCommands,
      skills,
    };
  }

  async searchFiles(input: SearchAgentFilesInput): Promise<AgentFileSearchResult[]> {
    const { client } = await this.runtimeClients.resolve(input, "search files");
    return searchCodexFiles(client, {
      query: input.query,
      workingDirectory: input.workingDirectory,
    });
  }

  /** The usage-limit stop of the latest turn of a root thread, or null. */
  async readLatestUsageLimitStop(input: SessionRef): Promise<UsageLimitStop | null> {
    const { client } = await this.runtimeClients.resolve(input, "read the Codex usage limit stop");
    return readCodexLatestUsageLimitStop(client, input.externalSessionId, Date.now());
  }

  /** Whether the account can work again, with the recovery rule of the Codex terminal UI. */
  async readUsageLimitRecovery(input: SessionRef): Promise<UsageLimitRecovery> {
    const { client } = await this.runtimeClients.resolve(input, "read the Codex account usage");
    return codexUsageRecovery(await client.accountRateLimitsRead(), Date.now());
  }

  async loadSessionHistory(
    input: LoadAgentSessionHistoryInput,
  ): Promise<AgentSessionHistoryMessage[]> {
    assertCodexRuntimePolicyBinding(input, "load Codex session history");
    const runtime = await this.runtimeClients.resolve(input, "load Codex session history");
    const session = this.querySession(input, runtime.runtimeId);
    const readRunningItems = (turnId: string) =>
      this.runtimeEvents.readRunningItems(runtime.runtimeId, input.externalSessionId, turnId);
    const readRunningTurnModel = (threadId: string, turnId: string) =>
      this.runtimeEvents.readRunningTurnModel(runtime.runtimeId, threadId, turnId);
    const toolPartRead =
      input.toolPart &&
      (await loadCodexToolPartHistory({
        input,
        toolPart: input.toolPart,
        runtimeVersion: this.options.readRuntimeVersion?.() ?? null,
        session,
        runtime,
        threadInventory: this.threadInventory,
        readRunningItems,
        readRunningTurnModel,
      }));
    if (toolPartRead?.history) return toolPartRead.history;
    const mergeImage = this.options.subscribeEvents
      ? this.runtimeEvents.prepareImageHistory(runtime.runtimeId, input.externalSessionId)
      : undefined;
    const nativeHistory = await loadCodexSessionHistory({
      input,
      thread: toolPartRead?.thread,
      session,
      runtime,
      threadInventory: this.threadInventory,
      directoriesMatch: this.options.directoriesMatch,
      readRunningItems,
      readRunningTurnModel,
      prepareImageGenerations: this.options.prepareImageGenerations,
    });
    const history = this.questionHistory.merge(
      runtime.runtimeId,
      input.externalSessionId,
      nativeHistory,
    );
    const questionsChanged = this.asyncQuestions.loadHistory(
      runtime.runtimeId,
      input.externalSessionId,
      history,
    );
    if (questionsChanged && session && this.options.onLiveSessionMutation) {
      await this.options.onLiveSessionMutation({
        provenance: "baseline",
        runtimeId: runtime.runtimeId,
        snapshotMode: "delta",
        removedRefs: [],
        snapshots: this.changedLiveSessionSnapshots(
          runtime.runtimeId,
          new Set([input.externalSessionId]),
        ),
        transcriptEvents: [],
        catalogInvalidated: false,
      });
    }
    if (!mergeImage) return history;
    return history.map((message) =>
      message.role === "assistant"
        ? {
            ...message,
            parts: message.parts.map((part) =>
              part.kind === "image_generation"
                ? mergeImage(part, message.timestampIsApproximate ? undefined : message.timestamp)
                : part,
            ),
          }
        : message,
    );
  }

  async loadHandoffContextWindow(input: SessionRef, modelId: string): Promise<number | undefined> {
    const { client } = await this.runtimeClients.resolve(input, "read handoff context limit");
    const { config } = await client.configRead({ cwd: input.workingDirectory });
    const known =
      !config.model_provider || config.model_provider === "openai"
        ? CODEX_HANDOFF_CONTEXT_WINDOWS.get(modelId)
        : undefined;
    const contextWindow = config.model_context_window ?? known;
    if (contextWindow === undefined) return undefined;
    return Math.min(
      contextWindow,
      known ?? contextWindow,
      config.model_auto_compact_token_limit ?? contextWindow,
    );
  }

  readSessionContextUsage(runtimeId: string, threadId: string): CodexSessionContextUsage | null {
    return this.runtimeEvents.latestContextUsage(runtimeId, threadId);
  }

  isThreadReadOnly(input: SessionRef): boolean {
    return this.requireRegisteredSession(input, "delegate from").threadReadOnly === true;
  }

  listLiveSessionSnapshots(runtimeId: string): AgentSessionLiveSnapshot[] {
    const sessions = [...this.localSessions.values()].filter(
      (session) => session.runtimeId === runtimeId,
    );
    const localSessionIds = new Set(sessions.map((session) => session.threadId));
    const snapshots = sessions.map((session) => this.toLiveSessionSnapshot(session));
    const visited = new Set(localSessionIds);
    const appendRoutedDescendants = (
      retainedAncestor: CodexSessionState,
      parentExternalSessionId: string,
    ): void => {
      for (const route of this.subagents.routesForParent(parentExternalSessionId, runtimeId)) {
        if (visited.has(route.childExternalSessionId)) {
          continue;
        }
        visited.add(route.childExternalSessionId);
        snapshots.push(this.toRoutedChildLiveSessionSnapshot(retainedAncestor, route));
        appendRoutedDescendants(retainedAncestor, route.childExternalSessionId);
      }
    };
    for (const session of sessions) {
      appendRoutedDescendants(session, session.threadId);
    }
    return snapshots;
  }

  private changedLiveSessionSnapshots(
    runtimeId: string,
    changedSessionIds: ReadonlySet<string>,
  ): AgentSessionLiveSnapshot[] {
    const snapshots: AgentSessionLiveSnapshot[] = [];
    for (const threadId of changedSessionIds) {
      const owner = findRetainedSessionOwner({
        sessions: this.localSessions,
        subagents: this.subagents,
        runtimeId,
        threadId,
      });
      if (owner) {
        snapshots.push(
          owner.route
            ? this.toRoutedChildLiveSessionSnapshot(owner.retainedSession, owner.route)
            : this.toLiveSessionSnapshot(owner.retainedSession),
        );
      }
    }
    return snapshots;
  }

  async loadSessionTodos(input: LoadAgentSessionTodosInput): Promise<AgentSessionTodoItem[]> {
    assertCodexRuntimePolicyBinding(input, "load Codex session todos");
    const { client, runtimeId } = await this.runtimeClients.resolve(
      input,
      "load Codex session todos",
    );
    this.querySession(input, runtimeId);
    const liveTodos = this.runtimeEvents.latestTodos(input.externalSessionId);
    if (liveTodos !== undefined) return liveTodos;
    const response = await this.threadInventory.readThreadHistory(client, {
      externalSessionId: input.externalSessionId,
      workingDirectory: input.workingDirectory,
    });
    const historyTodos = codexTodosFromThreadRead(response);
    const latestLiveTodos = this.runtimeEvents.latestTodos(input.externalSessionId);
    return latestLiveTodos ?? historyTodos;
  }

  /** Reads a thread without its turns and checks that it is the selected session. */
  private async readScopedThread(client: CodexAppServerClient, input: SessionRef) {
    const { thread } = await client.threadRead({
      threadId: input.externalSessionId,
      includeTurns: false,
    });
    if (
      thread.id !== input.externalSessionId ||
      !(await this.options.directoriesMatch(thread.cwd, input.workingDirectory))
    ) {
      throw new AgentRuntimeQueryError(
        "scope_mismatch",
        "The native session does not match the selected session and working directory. Select the matching session.",
      );
    }
    return thread;
  }

  async resolveSessionParent(input: SessionRef): Promise<string | null> {
    const { client } = await this.runtimeClients.resolve(input, "read session parent");
    const thread = await this.readScopedThread(client, input);
    const sourceParent = codexSubAgentSourceMetadata(thread.source)?.parentThreadId;
    if (sourceParent && thread.parentThreadId && sourceParent !== thread.parentThreadId) {
      throw new AgentRuntimeQueryError(
        "invalid_runtime_response",
        "The native session has conflicting parent identities. Check the host runtime logs.",
      );
    }
    return thread.parentThreadId ?? sourceParent ?? null;
  }

  private querySession(
    input: SessionRef & {
      sessionScope?: import("@openducktor/contracts").RuntimeSessionScope | undefined;
    },
    runtimeId: string,
  ): CodexSessionState | undefined {
    const session = this.localSessions.get(input.externalSessionId);
    if (session && session.runtimeId !== runtimeId) {
      throw new AgentRuntimeQueryError(
        "runtime_unavailable",
        "The session belongs to a replaced runtime. Reload the runtime data.",
      );
    }
    const owner = findRetainedSessionOwner({
      sessions: this.localSessions,
      subagents: this.subagents,
      runtimeId,
      threadId: input.externalSessionId,
    });
    if (owner) {
      assertAgentRuntimeQuerySession(
        input,
        {
          runnerId: owner.retainedSession.runnerId,
          workspaceId: owner.retainedSession.workspaceId,
          runtimeKind: "codex",
          workingDirectory: owner.retainedSession.workingDirectory,
          externalSessionId: input.externalSessionId,
        },
        owner.retainedSession.summary.sessionAssociation,
      );
    }
    return session;
  }

  /** Lists native root sessions of every directory. The caller filters by repository. */
  async listSessionMetadataPage(input: {
    runtimeId: string;
    pageToken?: string;
    signal: AbortSignal;
  }) {
    return listCodexSessionMetadataPage(
      this.runtimeClients.clientForRuntime(input.runtimeId),
      input,
    );
  }

  async openExistingSession(
    input: RuntimePolicyBoundSessionRef,
  ): Promise<RuntimeSessionImportSource> {
    // The source keeps the open lock until the workspace attaches or disposes it.
    const unlock = await this.localSessions.lockOpen(input.externalSessionId);
    const { release, finish, markResponse } = this.runtimeEvents.resumeReplay.hold(
      input.externalSessionId,
    );
    try {
      const { metadata, session, response } = await this.resumeExistingThread(input, markResponse);
      return {
        metadata,
        selectedModel: session.model ? { ...session.model, runtimeKind: "codex" } : null,
        attach: async () => {
          try {
            this.localSessions.remember(session, response);
            await finish();
          } finally {
            unlock();
          }
        },
        dispose: () => {
          release();
          unlock();
        },
      };
    } catch (error) {
      release();
      unlock();
      throw error;
    }
  }

  private resolveInputMcpOverrides(
    input: RuntimePolicyBoundSessionRef | ResumeAgentSessionInput,
  ): ReadonlyArray<CodexSessionMcpOverride> | undefined {
    const planOverrides = "mcpPlan" in input ? input.mcpPlan?.overrides : undefined;
    if (planOverrides !== undefined) return planOverrides;
    return this.localSessions.get(input.externalSessionId)?.mcpOverrides;
  }

  private async resumeExistingThread(
    input: RuntimePolicyBoundSessionRef | ResumeAgentSessionInput,
    onResponse: () => void,
  ) {
    const sessionPolicy = resolveCodexSessionScopePolicy(
      input,
      input.externalSessionId,
      "open existing Codex session",
      this.options.resolveWorkflowRolePolicy,
    );
    const { client, runtimeId } = await this.resolveSessionClient(
      input,
      sessionPolicy,
      "open existing session",
    );
    const metadata = await getCodexSessionMetadata(client, input, this.options.directoriesMatch);
    await this.runtimeEvents.ensureRuntimeEventSubscription(runtimeId);
    const mcpOverrides = this.resolveInputMcpOverrides(input);
    const threadResumeInput: CodexAppServerThreadResumeParams = {
      config: await this.threadConfig(client, input, sessionPolicy, mcpOverrides),
      threadId: input.externalSessionId,
      excludeTurns: true,
    };
    if (!sessionPolicy.preserveNativeSettings) {
      Object.assign(threadResumeInput, codexTransportPolicy(sessionPolicy.runtimePolicy));
      threadResumeInput.cwd = input.workingDirectory;
      if ("systemPrompt" in input && input.systemPrompt)
        threadResumeInput.developerInstructions = input.systemPrompt;
    }
    assertAgentWorkStartCurrent(input);
    markAgentWorkIssued(input);
    const response = await this.resumeThread(client, runtimeId, threadResumeInput, onResponse);
    if (
      response.thread.id !== input.externalSessionId ||
      !(await this.options.directoriesMatch(response.cwd, input.workingDirectory))
    )
      throw new Error("Codex resumed a different conversation or directory.");
    const session = sessionStateFromExistingThread(input, runtimeId, undefined, response);
    session.preserveNativeSettings = sessionPolicy.preserveNativeSettings;
    session.summary = { ...session.summary, title: metadata.title ?? input.externalSessionId };
    return { client, metadata, response, session };
  }

  async updateSessionModel(
    input: UpdateAgentSessionModelInput,
    binding?: RuntimePolicyBoundSessionRef,
  ): Promise<void> {
    if (!this.localSessions.get(input.externalSessionId) && binding) {
      const guardedBinding = {
        ...binding,
        workStartGuard: input.workStartGuard,
        onWorkIssued: input.onWorkIssued,
      };
      const handle = await this.openExistingSession(guardedBinding);
      await handle.attach();
    }
    const session = this.localSessions.get(input.externalSessionId);
    if (!session) throw new Error(`Unknown Codex session '${input.externalSessionId}'.`);
    if (input.model) {
      const client = this.runtimeClients.clientForRuntime(session.runtimeId);
      await Promise.all([
        this.models.validate(client, session.runtimeId, input.model),
        isWorkflowDesignerSessionScope(session.summary.sessionAssociation)
          ? requireCodexWorkflowDesignerModelReview(
              client,
              toTransportModelSelection(input.model).model,
            )
          : undefined,
      ]);
    }
    assertAgentWorkStartCurrent(input);
    if (this.localSessions.get(input.externalSessionId) !== session)
      throw new Error(
        "The Codex session closed while its settings were checked. Reopen the chat and retry.",
      );
    if (input.model) {
      const turn = runningTurnOf(this.activeTurnsBySessionId, session.threadId);
      if (turn && !turn.turnId) await turn.turnStartPromise;
      if (turn?.turnId && !turn.isTurnSettled()) {
        assertAgentWorkStartCurrent(input);
        const client = this.runtimeClients.clientForRuntime(session.runtimeId);
        const update = client.turnSettingsUpdate({
          threadId: session.threadId,
          turnId: turn.turnId,
          ...toTransportModelSelection(input.model),
        });
        markAgentWorkIssued(input);
        const result = await update.catch((cause: unknown) => {
          const refusal = readCodexRpcError(cause);
          if (refusal?.code !== -32600) throw cause;
          if (refusal.message === "turn settings updates require the step_model_switching feature")
            return { status: "disabled" as const };
          if (
            refusal.message === "the destination changes the admitted node REPL review requirement"
          )
            return { status: "reviewChanged" as const };
          throw cause;
        });
        if (result.status !== "applied") {
          this.runtimeEvents.notifyDeferredSettings(session, result.status);
        } else if (!turn.isTurnSettled()) {
          turn.model = input.model;
          this.runtimeEvents.bindActiveTurnId(turn, turn.turnId);
        }
      }
      session.model = input.model;
    } else delete session.model;
    markAgentWorkAccepted(input);
  }

  async updateSessionTitle(
    input: AgentSessionControlUpdateTitleInput,
  ): Promise<AgentSessionTitleUpdateResult> {
    const session = this.localSessions.get(input.externalSessionId);
    if (!session) {
      return { status: "not_attached" };
    }
    assertCodexSessionRef(session, input, "update the title of");
    const { client } = await this.runtimeClients.resolve(input, "update session title");
    if (this.freshTitleState.has(session)) this.freshTitleState.set(session, "tried");
    await client.threadSetName({
      threadId: session.threadId,
      name: input.title,
    });
    this.freshTitleState.delete(session);
    session.nativeName = input.title;
    session.summary = withSummaryTitle(session.summary, input.title);
    return { status: "renamed", summary: session.summary };
  }

  private policyBoundSession(
    input: RuntimePolicyBoundSessionRef,
    actions: { context: string; lookup: string },
    bindMissing: true,
  ): CodexSessionState | Promise<CodexSessionState>;
  private policyBoundSession(
    input: RuntimePolicyBoundSessionRef,
    actions: { context: string; lookup: string },
    bindMissing: false,
  ): CodexSessionState | undefined | Promise<CodexSessionState>;
  private policyBoundSession(
    input: RuntimePolicyBoundSessionRef,
    actions: { context: string; lookup: string },
    bindMissing: boolean,
  ): CodexSessionState | undefined | Promise<CodexSessionState> {
    const resolution = {
      input,
      actions,
      getSession: (externalSessionId: string) => this.localSessions.get(externalSessionId),
      bindSession: async () => {
        await this.ensureSessionState(input);
        const session = this.localSessions.get(input.externalSessionId);
        if (!session) {
          throw new Error(`Unknown Codex session '${input.externalSessionId}'.`);
        }
        return session;
      },
    };
    return bindMissing
      ? resolveCodexPolicyBoundSession({ ...resolution, bindMissing: true })
      : resolveCodexPolicyBoundSession({ ...resolution, bindMissing: false });
  }

  /** Opens the thread of the ref, unless an open session already covers the ref. */
  private ensureSessionState(input: RuntimePolicyBoundSessionRef): Promise<AgentSessionSummary> {
    return this.localSessions.openExclusively(input.externalSessionId, async () => {
      const open = this.localSessions.get(input.externalSessionId);
      if (open && openSessionCovers(open, input)) return open.summary;
      return this.openThreadState(input);
    });
  }

  /** Resumes the thread of the ref. The caller holds the open lock of the thread. */
  private async openThreadState(input: RuntimePolicyBoundSessionRef): Promise<AgentSessionSummary> {
    assertCodexRuntimePolicyBinding(input, "ensure Codex session state");
    const sessionPolicy = resolveCodexSessionScopePolicy(
      input,
      input.externalSessionId,
      "ensure Codex session state",
      this.options.resolveWorkflowRolePolicy,
    );
    const { client, runtimeId } = await this.resolveSessionClient(
      input,
      sessionPolicy,
      "ensure session state",
    );
    await this.runtimeEvents.ensureRuntimeEventSubscription(runtimeId);
    const model = "model" in input ? (input.model ?? undefined) : undefined;
    if (model) {
      await this.models.validate(client, runtimeId, model);
    }

    const policy = sessionPolicy.runtimePolicy;
    const config = await this.threadConfig(
      client,
      input,
      sessionPolicy,
      this.resolveInputMcpOverrides(input),
    );
    const { preserveNativeSettings } = sessionPolicy;
    const threadResumeInput: CodexAppServerThreadResumeParams = preserveNativeSettings
      ? { config, threadId: input.externalSessionId, excludeTurns: true }
      : {
          ...codexTransportPolicy(policy),
          config,
          threadId: input.externalSessionId,
          cwd: input.workingDirectory,
          excludeTurns: true,
        };
    if ("systemPrompt" in input && input.systemPrompt) {
      threadResumeInput.developerInstructions = input.systemPrompt;
    }
    if (model) {
      threadResumeInput.model = toTransportModelSelection(model).model;
    }
    assertAgentWorkStartCurrent(input);
    markAgentWorkIssued(input);
    return this.runtimeEvents.resumeReplay.withHold(input.externalSessionId, async (onResponse) => {
      const response = await this.resumeThread(client, runtimeId, threadResumeInput, onResponse);
      const session = sessionStateFromExistingThread(input, runtimeId, model, response);
      if (sessionPolicy.kind === "repository") {
        session.preserveNativeSettings = preserveNativeSettings;
        await this.applyRepositoryTitle(input, session, sessionPolicy.title, {
          tolerateFailure: true,
        });
      }
      const { summary } = session;
      const existingThreadSession = preserveRuntimeContextForExistingThread(
        session,
        this.localSessions.get(summary.externalSessionId),
      );
      this.localSessions.remember(existingThreadSession, response);
      return summary;
    });
  }

  /** Resumes a thread and follows its subagents again. The caller holds the open lock of it. */
  private async resumeThread(
    client: CodexAppServerClient,
    runtimeId: string,
    input: CodexAppServerThreadResumeParams,
    onResponse: () => void,
  ): Promise<CodexThreadResumeResult> {
    const response = await client.threadResume(input, onResponse);
    await this.releasedThreads.reopened(runtimeId, input.threadId);
    return response;
  }

  private async readFirstTurnCompleted(
    client: CodexAppServerClient,
    response: CodexThreadResumeResult,
    threadId: string,
  ): Promise<boolean> {
    if (response.thread.historyMode === "paginated" && response.turnsBackwardsCursor === undefined)
      throw new Error("Codex did not report turn history. Reattach this chat to retry.");
    if (response.thread.historyMode !== "legacy" && response.turnsBackwardsCursor === null)
      return false;
    const firstTurn = await client.threadTurnsList({
      threadId,
      cursor: null,
      limit: 1,
      sortDirection: "asc",
      itemsView: "notLoaded",
    });
    if (!firstTurn.data[0] && response.turnsBackwardsCursor)
      throw new Error("Codex did not return the first turn. Reattach this chat to retry.");
    return firstTurn.data[0] !== undefined && firstTurn.data[0].status !== "inProgress";
  }

  private async applyRepositoryTitle(
    input: RuntimePolicyBoundSessionRef,
    session: CodexSessionState,
    repositoryTitle: string | undefined,
    options: { tolerateFailure?: boolean } = {},
  ): Promise<void> {
    if (repositoryTitle === undefined) return;
    const state = this.freshTitleState.get(session);
    if (state === "pending") return;
    if (session.nativeName === repositoryTitle) return;
    const { client } = await this.runtimeClients.resolve(
      input,
      "apply the repository session title",
    );
    try {
      await client.threadSetName({
        threadId: session.threadId,
        name: repositoryTitle,
      });
    } catch (cause) {
      // Codex may write the name before this call fails. A later attach checks it.
      // Session replacement must still fail.
      if (options.tolerateFailure !== true) throw cause;
      return;
    }
    this.freshTitleState.delete(session);
    session.nativeName = repositoryTitle;
    session.summary = withSummaryTitle(session.summary, repositoryTitle);
  }

  async releaseSession(input: SessionRef): Promise<void> {
    const session = this.localSessions.get(input.externalSessionId);
    if (session) {
      const sessionRef = codexSessionRef(session);
      if (!agentSessionRefsEqual(sessionRef, input)) {
        throw new Error(
          `Cannot release Codex session '${input.externalSessionId}' from workspace '${input.workspaceId}' and working directory '${input.workingDirectory}' because the registered session belongs to workspace '${sessionRef.workspaceId}' and working directory '${sessionRef.workingDirectory}'.`,
        );
      }
    }
    if (session) {
      this.releaseSessionTree(session);
    } else {
      this.generatedImages.releaseSession(input);
    }
  }

  async listSessionRuntimeSnapshots(
    input: ListSessionRuntimeSnapshotsInput,
  ): Promise<AgentSessionRuntimeSnapshot[]> {
    return listCodexSessionRuntimeSnapshots(this.runtimeSnapshotReaderDeps(), input);
  }

  async readSessionRuntimeSnapshot(
    input: ReadSessionRuntimeSnapshotInput,
  ): Promise<AgentSessionRuntimeSnapshot> {
    return readCodexSessionRuntimeSnapshot(this.runtimeSnapshotReaderDeps(), input);
  }

  async replyApproval(input: ReplyApprovalInput): Promise<void> {
    assertCodexRuntimePolicyBinding(input, "reply to Codex approval");
    requireCodexPendingRequestKey(input.requestId, "approval");
    const session = this.policyBoundSession(
      input,
      { lookup: "reply to approval for", context: "reply to approval" },
      true,
    );
    const reply = (boundSession: CodexSessionState) => {
      const approvalReply: CodexLiveApprovalReplyInput = {
        runtimeId: boundSession.runtimeId,
        externalSessionId: input.externalSessionId,
        requestId: input.requestId,
        outcome: input.outcome,
      };
      if (input.message !== undefined) {
        approvalReply.message = input.message;
      }
      return this.replyLiveApproval(approvalReply);
    };
    return session instanceof Promise ? session.then(reply) : reply(session);
  }

  resolvePendingApproval(
    input: import("@openducktor/contracts").AgentSessionLiveRef & {
      runtimeId: string;
      requestId: string;
    },
  ) {
    const sessions = this.listLiveSessionSnapshots(input.runtimeId);
    const caller = sessions.find(
      (value) => value.ref.externalSessionId === input.externalSessionId,
    );
    if (
      !caller ||
      caller.ref.runnerId !== input.runnerId ||
      caller.ref.workspaceId !== input.workspaceId ||
      caller.ref.workingDirectory !== input.workingDirectory ||
      input.runtimeKind !== "codex"
    )
      throw new Error("The approval caller does not match its registered runtime session.");
    const pending = this.pendingInput.requireApprovalForSession(
      input.requestId,
      input.externalSessionId,
      input.runtimeId,
    );
    const owner = sessions.find((value) => value.ref.externalSessionId === pending.threadId);
    if (
      !owner ||
      owner.ref.runnerId !== input.runnerId ||
      owner.ref.workspaceId !== input.workspaceId ||
      owner.ref.workingDirectory !== input.workingDirectory
    )
      throw new Error("The approval owner is not registered in this workspace.");
    let root = owner;
    const seen = new Set<string>();
    while (!this.localSessions.get(root.ref.externalSessionId)) {
      if (seen.has(root.ref.externalSessionId))
        throw new Error("The approval ancestry contains a cycle.");
      seen.add(root.ref.externalSessionId);
      const route = this.subagents.routeForChild(root.ref.externalSessionId, input.runtimeId);
      const parent =
        route &&
        sessions.find((value) => value.ref.externalSessionId === route.parentExternalSessionId);
      if (
        !parent ||
        parent.ref.runnerId !== input.runnerId ||
        parent.ref.workspaceId !== input.workspaceId ||
        parent.ref.workingDirectory !== input.workingDirectory
      )
        throw new Error("The approval parent chain is not registered in this workspace.");
      root = parent;
    }
    return { owner: owner.ref, root: root.ref, request: pending.request };
  }

  async replyLiveApproval(input: CodexLiveApprovalReplyInput): Promise<void> {
    requireCodexPendingRequestKey(input.requestId, "approval");
    const pending = this.pendingInput.claimApprovalForSession(
      input.requestId,
      input.externalSessionId,
      input.runtimeId,
    );
    const nativeRequest = pending.nativeRequest;
    let issued = false;
    try {
      const supportedOutcomes = pending.request.supportedReplyOutcomes ?? [
        "approve_once",
        "reject",
      ];
      if (!supportedOutcomes.includes(input.outcome)) {
        throw new Error(
          `Codex approval request '${input.requestId}' does not support outcome '${input.outcome}'.`,
        );
      }
      await this.requireServerRequestResponder(pending.runtimeId)(
        pending.runtimeId,
        nativeRequest.id,
        codexApprovalResponseForRequest({
          outcome: input.outcome,
          request: nativeRequest,
          message: input.message,
        }),
        undefined,
        () => {
          issued = true;
          // Codex ends the rejected item only after it gets the reply.
          if (input.denialSource === "read_only_role") {
            this.runtimeEvents.deniedActions.recordReadOnlyRoleReject(
              pending.runtimeId,
              pending.threadId,
              nativeRequest,
              input.message,
            );
          }
          input.onIssued?.();
        },
      );
    } catch (error) {
      if (!issued) this.pendingInput.releaseApprovalReplyClaim(input.requestId, pending.runtimeId);
      throw error;
    }
    const activeTurn = this.pendingInput.resolveApproval(input.requestId, pending.runtimeId);
    this.runtimeEvents.forgetHandledServerRequest(
      pending.runtimeId,
      pending.threadId,
      nativeRequest.id,
    );
    if (activeTurn && !activeTurn.isTurnSettled()) {
      void this.runtimeEvents.continueTurnAfterPendingInput(activeTurn);
    }
  }

  /** Moves an `available` denied action to `sending`, so only one Allow request runs. */
  claimDeniedAction(input: CodexDeniedActionLocator): CodexDeniedActionClaim {
    return this.runtimeEvents.deniedActions.claim(input);
  }

  /** Gives a claimed denied action back when its Allow request did not run. */
  releaseDeniedActionClaim(input: CodexDeniedActionLocator, failure: string): void {
    this.runtimeEvents.deniedActions.release(input, failure);
  }

  /** Sends the user approval of a claimed denied action, and lets an idle thread continue. */
  allowDeniedAction(input: CodexDeniedActionLocator): Promise<void> {
    return this.runtimeEvents.deniedActions.allow(input);
  }

  async replyQuestion(input: ReplyQuestionInput): Promise<AgentEvent> {
    assertCodexRuntimePolicyBinding(input, "reply to Codex question");
    const mustRestoreQuestions = !this.localSessions.has(input.externalSessionId);
    const session = this.policyBoundSession(
      input,
      { lookup: "reply to question for", context: "reply to question" },
      true,
    );
    const reply = async (boundSession: CodexSessionState): Promise<AgentEvent> => {
      if (mustRestoreQuestions) {
        await this.loadSessionHistory(input);
      }
      return this.replyLiveQuestion({
        runtimeId: boundSession.runtimeId,
        externalSessionId: input.externalSessionId,
        requestId: input.requestId,
        answers: input.answers,
      });
    };
    return session instanceof Promise ? session.then(reply) : reply(session);
  }

  private async publishAcceptedEvents(
    session: CodexSessionState,
    accepted: AcceptedAgentUserMessage,
    events: AgentEvent[],
  ): Promise<void> {
    const publishLiveSessionMutation = this.options.onLiveSessionMutation;
    if (publishLiveSessionMutation) {
      const sessionRef = codexSessionRef(session);
      try {
        await publishLiveSessionMutation({
          runtimeId: session.runtimeId,
          snapshotMode: "delta",
          removedRefs: [],
          snapshots: this.changedLiveSessionSnapshots(
            session.runtimeId,
            new Set([session.threadId]),
          ),
          transcriptEvents: events
            .filter((event) => isAgentSessionTranscriptEventType(event.type))
            .map((event) => withAgentSessionRef(sessionRef, event)),
          catalogInvalidated: false,
        });
      } catch (cause) {
        throw new CodexMessageAcceptedError(accepted, cause);
      }
    }
  }

  async replyLiveQuestion(input: CodexLiveQuestionReplyInput): Promise<AgentEvent> {
    const backgroundReplies = this.asyncQuestions.claimRepliesForSession(
      input.runtimeId,
      input.externalSessionId,
      input.requestId,
      input.answers,
    );
    if (backgroundReplies) {
      const session = this.localSessions.get(input.externalSessionId);
      if (!session || session.runtimeId !== input.runtimeId) {
        this.asyncQuestions.releaseReplyClaim(
          input.runtimeId,
          input.externalSessionId,
          input.requestId,
        );
        throw new Error(
          `Cannot answer Codex question '${input.requestId}' because its session is not loaded. Reload the session and try again.`,
        );
      }
      const text = codexAsyncQuestionReplyText(backgroundReplies);
      const parts = [{ kind: "text" as const, text }];
      const acceptedUserMessage = createCodexAcceptedUserMessage({
        session,
        parts,
        model: session.model ?? undefined,
        resolvedQuestionRequestIds: [input.requestId],
      });
      const nativeInput = [toCodexAsyncQuestionReplyInput(backgroundReplies)];
      let accepted: AcceptedAgentUserMessage;
      try {
        accepted = await sendCodexQuestionReply(
          this.turnLifecycleContext(),
          input.externalSessionId,
          nativeInput,
          acceptedUserMessage,
        );
      } catch (error) {
        this.asyncQuestions.releaseReplyClaim(
          input.runtimeId,
          input.externalSessionId,
          input.requestId,
        );
        throw error;
      }
      // The caller publishes this accepted reply, and the native echo is suppressed.
      session.firstTurnHistory?.record(accepted, session.model);
      const replyTools = codexAsyncQuestionReplyTools(backgroundReplies);
      const resolvedRequestIds = replyTools.map(({ requestId }) => requestId);
      this.asyncQuestions.resolve(input.runtimeId, input.externalSessionId, resolvedRequestIds);
      const timestamp = new Date().toISOString();
      const completionEvents: AgentEvent[] = [];
      for (const { requestId, invocation } of replyTools) {
        completionEvents.push({
          type: "question_resolved",
          requestId,
          externalSessionId: input.externalSessionId,
          timestamp,
        });
        const toolEvent: AgentEvent = {
          type: "assistant_part",
          externalSessionId: input.externalSessionId,
          timestamp,
          part: requireNormalizedCodexToolInvocation(invocation),
        };
        completionEvents.push(toolEvent);
      }
      for (const event of completionEvents) {
        this.emitSessionEvent(input.externalSessionId, event);
      }
      await this.publishAcceptedEvents(session, accepted, completionEvents);
      return accepted;
    }
    requireCodexPendingRequestKey(input.requestId, "question");
    const pending = this.pendingInput.claimQuestionForSession(
      input.requestId,
      input.externalSessionId,
      input.runtimeId,
    );
    const questionToolCallId = pending.request.requestInstanceId ?? pending.request.requestId;
    let completedQuestionEvent: AgentEvent;
    try {
      if (input.answers.length !== pending.questionIds.length) {
        throw new Error(
          `Codex question request '${input.requestId}' expected ${pending.questionIds.length} answer set(s) but received ${input.answers.length}.`,
        );
      }
      const answers = Object.fromEntries(
        pending.questionIds.map((questionId, index) => {
          const answerSet = input.answers[index];
          if (answerSet === undefined) {
            throw new Error(`Codex question '${questionId}' is missing its answer set.`);
          }
          return [questionId, { answers: answerSet }] as const;
        }),
      );
      // Codex gets every answer, but the transcript hides the answer of a secret question.
      const shownAnswers = toCodexShownAnswers(
        pending.request.questions,
        answers,
        pending.questionIds,
      );
      const output = JSON.stringify({ answers: shownAnswers });
      const questions = toCodexToolQuestions(pending.request.questions);
      const timestamp = new Date().toISOString();
      const part = requireNormalizedCodexToolInvocation({
        messageId: `codex-question-${questionToolCallId}`,
        partId: `codex-question-${questionToolCallId}`,
        callId: questionToolCallId,
        rawToolName: "request_user_input",
        status: "completed",
        input: { questions },
        output,
        metadata: {
          codexServerRequest: true,
          requestId: input.requestId,
          questions,
          answers: shownAnswers,
        },
      });
      completedQuestionEvent = {
        type: "assistant_part",
        externalSessionId: input.externalSessionId,
        timestamp,
        part,
      };
      await this.requireServerRequestResponder(pending.runtimeId)(
        pending.runtimeId,
        pending.nativeRequest.id,
        { answers },
        undefined,
      );
    } catch (error) {
      this.pendingInput.releaseQuestionReplyClaim(input.requestId, pending.runtimeId);
      throw error;
    }
    const activeTurn = this.pendingInput.resolveQuestion(input.requestId, pending.runtimeId);
    this.runtimeEvents.forgetHandledServerRequest(
      pending.runtimeId,
      pending.threadId,
      pending.nativeRequest.id,
    );
    this.questionHistory.add(pending.runtimeId, input.externalSessionId, {
      messageId: completedQuestionEvent.part.messageId,
      role: "assistant",
      timestamp: completedQuestionEvent.timestamp,
      text: "",
      parts: [completedQuestionEvent.part],
    });
    this.emitSessionEvent(input.externalSessionId, completedQuestionEvent);
    if (activeTurn && !activeTurn.isTurnSettled()) {
      void this.runtimeEvents.continueTurnAfterPendingInput(activeTurn);
    }
    return completedQuestionEvent;
  }

  private toLiveSessionSnapshot(session: CodexSessionState): AgentSessionLiveSnapshot {
    const pendingApprovals = this.pendingInput
      .pendingApprovalsForSession(session.threadId, session.runtimeId)
      .map(toLivePendingApproval);
    const pendingQuestions = [
      ...this.pendingInput.pendingQuestionsForSession(session.threadId, session.runtimeId),
      ...this.asyncQuestions.pendingForSession(session.runtimeId, session.threadId),
    ].map(toLivePendingQuestion);
    const runtimeActivity = codexSessionRuntimeActivity(session);
    const route = this.subagents.routeForChild(session.threadId, session.runtimeId);
    const snapshot: AgentSessionLiveSnapshot = {
      ref: codexSessionRef(session),
      activity: classifyAgentSessionActivity({
        runtimeActivity,
        pendingApprovals,
        pendingQuestions,
      }),
      title: session.summary.title ?? session.threadId,
      startedAt: session.summary.startedAt,
      pendingApprovals,
      pendingQuestions,
      contextUsage: this.runtimeEvents.latestContextUsage(session.runtimeId, session.threadId),
    };
    if (session.summary.sessionAssociation.kind === "repository") {
      snapshot.repositoryScope = toClientRepositoryScope(session.summary.sessionAssociation);
    }
    if (route) {
      snapshot.parentExternalSessionId = route.parentExternalSessionId;
    }
    if (session.model) {
      snapshot.model = session.model;
    }
    const turn = runningTurnOf(this.activeTurnsBySessionId, session.threadId);
    if (turn) {
      snapshot.runningTurnModel = turn.model ?? null;
      snapshot.canUpdateTurnSettings = true;
    }
    const goal = this.runtimeEvents.goals.goal(session.runtimeId, session.threadId);
    if (goal) {
      snapshot.goal = goal;
    }
    const deniedActions = this.runtimeEvents.deniedActions.snapshotEntries(
      session.runtimeId,
      session.threadId,
    );
    if (deniedActions) snapshot.deniedActions = deniedActions;
    // Between goal turns, and while only background terminals run, Codex runs no turn that a
    // message can join.
    if (
      this.runtimeEvents.isWaitingForGoalTurn(session) ||
      this.runtimeEvents.isWaitingOnBackground(session.runtimeId, session.threadId)
    ) {
      snapshot.foregroundTurnActive = false;
    }
    this.applyBackgroundWork(snapshot, session.runtimeId, session.threadId);
    return agentSessionLiveSnapshotSchema.parse(snapshot);
  }

  /** Adds the background terminals of the thread tree, and a tracking loss, to a snapshot. */
  private applyBackgroundWork(
    snapshot: AgentSessionLiveSnapshot,
    runtimeId: string,
    threadId: string,
  ): void {
    const terminals = this.runtimeEvents.backgroundTerminals(runtimeId);
    const tasks = terminals.backgroundTerminals(threadId);
    if (tasks.length > 0) {
      const stop = codexBackgroundTerminalStop(this.options.readRuntimeVersion?.() ?? null);
      snapshot.backgroundTasks = tasks.map((terminal): AgentSessionBackgroundTask => ({
        taskId: codexBackgroundTaskId(terminal),
        kind: "command",
        title: terminal.command,
        stop,
      }));
    }
    const lost = terminals.lostIn(threadId);
    if (lost) snapshot.statusUnavailableReason = lost.message;
  }

  private toRoutedChildLiveSessionSnapshot(
    parentSession: CodexSessionState,
    route: CodexSubagentRoute,
  ): AgentSessionLiveSnapshot {
    const pendingApprovals = this.pendingInput
      .pendingApprovalsForSession(route.childExternalSessionId, parentSession.runtimeId)
      .map(toLivePendingApproval);
    const pendingQuestions = [
      ...this.pendingInput.pendingQuestionsForSession(
        route.childExternalSessionId,
        parentSession.runtimeId,
      ),
      ...this.asyncQuestions.pendingForSession(
        parentSession.runtimeId,
        route.childExternalSessionId,
      ),
    ].map(toLivePendingQuestion);
    const contextUsage = this.runtimeEvents.latestContextUsage(
      parentSession.runtimeId,
      route.childExternalSessionId,
    );
    const childStatus = this.subagents.statusForChild(
      route.childExternalSessionId,
      parentSession.runtimeId,
    );
    const waitsOnBackground = this.runtimeEvents.isWaitingOnBackground(
      parentSession.runtimeId,
      route.childExternalSessionId,
    );
    const isRunning = childStatus === "pending" || childStatus === "running" || waitsOnBackground;
    const snapshot: AgentSessionLiveSnapshot = {
      ref: {
        ...codexSessionRef(parentSession),
        externalSessionId: route.childExternalSessionId,
      },
      activity: classifyAgentSessionActivity({
        runtimeActivity: isRunning ? "running" : "idle",
        pendingApprovals,
        pendingQuestions,
      }),
      title: route.childExternalSessionId,
      startedAt: parentSession.summary.startedAt,
      parentExternalSessionId: route.parentExternalSessionId,
      pendingApprovals,
      pendingQuestions,
      contextUsage,
    };
    if (parentSession.summary.sessionAssociation.kind === "repository") {
      snapshot.repositoryScope = toClientRepositoryScope(parentSession.summary.sessionAssociation);
    }
    const deniedActions = this.runtimeEvents.deniedActions.snapshotEntries(
      parentSession.runtimeId,
      route.childExternalSessionId,
    );
    if (deniedActions) snapshot.deniedActions = deniedActions;
    if (waitsOnBackground) snapshot.foregroundTurnActive = false;
    this.applyBackgroundWork(snapshot, parentSession.runtimeId, route.childExternalSessionId);
    return agentSessionLiveSnapshotSchema.parse(snapshot);
  }

  async subscribeEvents(
    input: RuntimePolicyBoundSessionRef,
    listener: (event: AgentEvent) => void,
  ): Promise<EventUnsubscribe> {
    assertCodexRuntimePolicyBinding(input, "subscribe Codex session events");
    const externalSessionId = input.externalSessionId;
    const wasRetained = this.localSessions.has(externalSessionId);
    const preparedRuntimeId = !wasRetained
      ? await this.prepareLiveSessionSubscription(input)
      : undefined;

    const session = this.policyBoundSession(
      input,
      { lookup: "subscribe to events for", context: "subscribe session events" },
      false,
    );
    const subscribe = (boundSession: CodexSessionState | undefined) => {
      const registeredSessionRef = boundSession ? codexSessionRef(boundSession) : input;
      const unsubscribe = this.sessionEvents.subscribe(registeredSessionRef, listener);
      for (const { request: approval, route } of this.pendingInput.pendingApprovalEventsForSession(
        externalSessionId,
        boundSession?.runtimeId ?? preparedRuntimeId,
      )) {
        listener(
          withAgentSessionRef(registeredSessionRef, {
            ...approval,
            type: "approval_required",
            externalSessionId,
            timestamp: new Date().toISOString(),
            ...codexSubagentRouteEventFields(route),
          }),
        );
      }
      for (const { request: question, route } of this.pendingInput.pendingQuestionEventsForSession(
        externalSessionId,
        boundSession?.runtimeId ?? preparedRuntimeId,
      )) {
        listener(
          withAgentSessionRef(registeredSessionRef, {
            ...question,
            type: "question_required",
            externalSessionId,
            timestamp: new Date().toISOString(),
            ...codexSubagentRouteEventFields(route),
          }),
        );
      }
      return unsubscribe;
    };
    return session instanceof Promise ? session.then(subscribe) : subscribe(session);
  }

  private async prepareLiveSessionSubscription(
    input: RuntimePolicyBoundSessionRef,
  ): Promise<string> {
    const { client, runtimeId } = await this.runtimeClients.resolve(
      input,
      "subscribe session events",
    );
    await this.runtimeEvents.ensureRuntimeEventSubscription(runtimeId);
    const inventory = await this.threadInventory.refresh(client, runtimeId);
    const thread = inventory.threadsById.get(input.externalSessionId);
    if (thread && !(await this.options.directoriesMatch(thread.cwd, input.workingDirectory))) {
      return runtimeId;
    }
    this.recordInventorySubagentRoutes(inventory, runtimeId, thread?.cwd ?? input.workingDirectory);
    if (!thread) {
      if (this.subagents.routeForChild(input.externalSessionId, runtimeId)) {
        await this.ensureSessionState(input);
        this.clearThreadInventory(runtimeId);
      }
      return runtimeId;
    }
    this.subagents.recordThread(thread, runtimeId);
    if (thread.status.classification === "idle") {
      const isRoutedChild = Boolean(
        this.subagents.routeForChild(input.externalSessionId, runtimeId),
      );
      const hasActiveRoutedChild = this.subagents
        .routesForParent(input.externalSessionId, runtimeId)
        .some((route) => {
          const childThread = inventory.threadsById.get(route.childExternalSessionId);
          return childThread !== undefined && childThread.status.classification !== "idle";
        });
      if (!isRoutedChild && !hasActiveRoutedChild) {
        return runtimeId;
      }
      await this.ensureSessionState(input);
      this.clearThreadInventory(runtimeId);
      return runtimeId;
    }

    await this.ensureSessionState(input);
    this.clearThreadInventory(runtimeId);
    return runtimeId;
  }

  /**
   * Ends the work of the session after the host interrupted its turn. `interruptedTurnId` is the
   * turn of that interrupt, if one ran.
   */
  async stopSession(input: SessionRef, interruptedTurnId?: string): Promise<void> {
    const session = this.localSessions.get(input.externalSessionId);
    if (!session) {
      throw new Error(`Unknown Codex session '${input.externalSessionId}'.`);
    }
    const sessionRef = codexSessionRef(session);
    if (!agentSessionRefsEqual(sessionRef, input)) {
      throw new Error(
        `Cannot stop Codex session '${input.externalSessionId}' from workspace '${input.workspaceId}' and working directory '${input.workingDirectory}' because the registered session belongs to workspace '${sessionRef.workspaceId}' and working directory '${sessionRef.workingDirectory}'.`,
      );
    }

    if (interruptedTurnId !== undefined)
      await this.runtimeEvents.waitForTurnEnd(session, interruptedTurnId);

    // `turn/interrupt` keeps background terminals, so Stop also ends them. Codex keeps the thread
    // loaded and subscribed after an interrupt, so the session stays open.
    // Codex answers `clean` before the commands end, so each round waits for their late
    // `item/completed`. A command end can arrive in one batch with a child command start, so each
    // read runs in event order and first checks that the session is still retained.
    const { runtimeId, threadId } = session;
    const terminals = this.runtimeEvents.backgroundTerminals(runtimeId);
    await stopBackgroundWork(terminals, threadId, {
      inEventOrder: (read) => {
        const known = this.runtimeEvents.backgroundTerminals(runtimeId).tasksIn(threadId);
        return this.runtimeEvents.inRuntimeEventOrder(runtimeId, () => {
          if (this.localSessions.get(threadId) !== session) {
            throw codexStopSessionReleasedError(known);
          }
          return read();
        });
      },
      stop: (commands) => {
        const commandEnds = terminals.watchCommandEnds(commands);
        return async () => {
          try {
            await cleanCodexBackgroundTerminals(this.runtimeClients.clientForRuntime(runtimeId), [
              ...new Set(commands.map((command) => command.threadId)),
            ]);
          } catch (error) {
            commandEnds.cancel();
            throw error;
          }
          await commandEnds.confirmed();
        };
      },
      tooMany: (commands) =>
        new Error(
          `The Codex session started background commands again after ${BACKGROUND_STOP_ROUNDS} stop rounds: ${codexCommandList(commands)}. The session keeps them. Stop the subagents or the commands that still run, then stop the session again.`,
        ),
    });
  }

  /**
   * Predicts the next prompt of the user after the latest finished turn of an attached root
   * session, through one ephemeral `thread/sample`. `null`: no prediction, or no finished turn.
   */
  async predictNextPrompt(ref: AgentSessionLiveRef): Promise<string | null> {
    const session = this.requireRegisteredSession(ref, "predict the next prompt of");
    const expectedTurnId = session.latestFinishedTurnId;
    if (!expectedTurnId) return null;
    return predictCodexNextPrompt({
      client: this.runtimeClients.clientForRuntime(session.runtimeId),
      threadId: session.threadId,
      expectedTurnId,
      runtimeVersion: this.options.readRuntimeVersion?.() ?? null,
    });
  }

  /** Stops one background terminal of the session tree of the ref. */
  async stopBackgroundTask(input: AgentSessionBackgroundTaskStopInput): Promise<void> {
    const owner = findRetainedSessionOwner({
      sessions: this.localSessions,
      subagents: this.subagents,
      runtimeId: this.options.runtime.runtimeId,
      threadId: input.externalSessionId,
    });
    if (
      !owner ||
      !agentSessionRefsEqual(
        { ...codexSessionRef(owner.retainedSession), externalSessionId: input.externalSessionId },
        input,
      )
    ) {
      throw new Error(
        `The Codex session '${input.externalSessionId}' is not attached, so OpenDucktor cannot stop its background task. Reopen the chat.`,
      );
    }
    const { runtimeId } = owner.retainedSession;
    const terminals = this.runtimeEvents.backgroundTerminals(runtimeId);
    // After a tracking loss the adapter cannot tell which commands of the tree still run.
    const lost = terminals.lostIn(input.externalSessionId);
    if (lost) throw lost;
    const terminal = terminals
      .backgroundTerminals(input.externalSessionId)
      .find((candidate) => codexBackgroundTaskId(candidate) === input.taskId);
    if (!terminal) return;
    const stop = codexBackgroundTerminalStop(this.options.readRuntimeVersion?.() ?? null);
    if (!stop.allowed) throw new Error(stop.reason);
    // Only a command end that Codex reports turns a failed request into success.
    await terminals.stopTask(terminal, () =>
      stopCodexBackgroundTerminal(this.runtimeClients.clientForRuntime(runtimeId), terminal),
    );
  }

  private releaseSessionTree(session: CodexSessionState): void {
    const { runtimeId, threadId } = session;
    // The release drops the route to the parent, so read the open owner first.
    const parentRoute = this.subagents.routeForChild(threadId, runtimeId);
    const openOwner =
      parentRoute &&
      findRetainedSessionOwner({
        sessions: this.localSessions,
        subagents: this.subagents,
        runtimeId,
        threadId: parentRoute.parentExternalSessionId,
      });
    this.settleGeneratedImages(session.runtimeId, codexSessionRef(session));
    const descendants = this.subagents.descendantRoutesForParent(
      session.threadId,
      session.runtimeId,
      (route) => {
        const child = this.localSessions.get(route.childExternalSessionId);
        return (
          !child ||
          (child.runtimeId === session.runtimeId && child.contextOwnerThreadId !== undefined)
        );
      },
    );
    this.generatedImages.releaseSession({ ...codexSessionRef(session), runtimeKind: "codex" });
    this.asyncQuestions.clearSession(session.runtimeId, session.threadId);
    for (const route of descendants.toReversed()) {
      this.generatedImages.releaseSession({
        ...codexSessionRef(session),
        runtimeKind: "codex",
        externalSessionId: route.childExternalSessionId,
      });
      this.asyncQuestions.clearSession(session.runtimeId, route.childExternalSessionId);
      if (this.localSessions.has(route.childExternalSessionId)) {
        this.localSessions.release(route.childExternalSessionId);
      }
    }
    this.localSessions.release(session.threadId);
    this.releasedThreads.release({
      runtimeId,
      threadId,
      subagentThreadIds: descendants.map((route) => route.childExternalSessionId),
      openOwnerThreadId: openOwner?.retainedSession.threadId,
    });
  }

  private runtimeSnapshotReaderDeps() {
    return {
      runtimeClients: this.runtimeClients,
      threadInventory: this.threadInventory,
      sessions: this.localSessions,
      pendingInput: this.pendingInput,
      asyncQuestions: this.asyncQuestions,
      directoriesMatch: this.options.directoriesMatch,
      hasActiveTurn: (externalSessionId: string) =>
        runningTurnOf(this.activeTurnsBySessionId, externalSessionId) !== null,
    };
  }

  private emitSessionEvent(externalSessionId: string, event: AgentEvent): void {
    const session = this.localSessions.get(externalSessionId);
    if (!session) {
      if (event.sessionRef) {
        this.sessionEvents.emit(event.sessionRef, event);
      }
      return;
    }
    this.sessionEvents.publish(session, event);
  }

  private turnLifecycleContext(): CodexTurnLifecycleContext {
    const context: CodexTurnLifecycleContext = {
      sessions: this.localSessions,
      activeTurnsBySessionId: this.activeTurnsBySessionId,
      clientForRuntime: (runtimeId) => this.runtimeClients.clientForRuntime(runtimeId),
      ensureRuntimeEventSubscription: (runtimeId) =>
        this.runtimeEvents.ensureRuntimeEventSubscription(runtimeId),
      bindActiveTurnId: (activeTurn, turnId, startedAtMs) =>
        this.runtimeEvents.bindActiveTurnId(activeTurn, turnId, startedAtMs),
      bindPendingInputToActiveTurn: (externalSessionId, activeTurn) =>
        this.runtimeEvents.bindPendingInputToActiveTurn(externalSessionId, activeTurn),
      setSessionLiveStatus: (session, liveStatus) =>
        this.runtimeEvents.setSessionLiveStatus(session, liveStatus),
      settleIdle: (session) => this.runtimeEvents.settleIdle(session),
      expectUserMessageEcho: (event, sourceParts) =>
        this.runtimeEvents.expectUserMessageEcho(event, sourceParts),
      emitUserMessage: (event) => this.runtimeEvents.emitUserMessage(event),
      codexPolicyForSession: (session) =>
        requireCodexRuntimePolicy(session.runtimePolicy, "start Codex turn"),
    };
    if (this.options.logSessionPolicy) {
      context.logSessionPolicy = this.options.logSessionPolicy;
    }
    return context;
  }

  async loadSessionDiff(
    input: LoadAgentSessionDiffInput,
  ): Promise<import("@openducktor/contracts").FileDiff[]> {
    const { client, runtimeId } = await this.runtimeClients.resolve(
      input,
      "load Codex session diff",
    );
    const session = this.querySession(input, runtimeId);
    if (!session) {
      await this.readScopedThread(client, input);
    }
    const diff = this.runtimeEvents.sessionDiff(
      runtimeId,
      input.externalSessionId,
      input.runtimeHistoryAnchor,
    );
    return fileDiffsFromUnifiedDiff(diff);
  }

  async loadFileStatus(
    _input: LoadAgentFileStatusInput,
  ): Promise<import("@openducktor/contracts").FileStatus[]> {
    return unsupported("loadFileStatus");
  }
}
