import type { ManagedMcpServer, WorkflowRolePolicyResolver } from "@openducktor/core";
import { specPlanBuildWorkflow } from "@openducktor/workflows";
import { mock } from "bun:test";
import { setImmediate } from "node:timers/promises";
import {
  CODEX_RUNTIME_DESCRIPTOR,
  type CodexAppServerModelListResponse,
  type CodexAppServerProtocolMessage,
  type CodexAppServerRequestResult,
  type CodexAppServerThread,
  type CodexAppServerThreadGoal,
  type CodexAppServerTurn,
  type CodexAppServerTurnStartResult,
  type AgentSessionLiveSnapshot,
  type CodexEffectivePolicy,
  type CodexRuntimeConfig,
  DEFAULT_CODEX_RUNTIME_POLICY,
  type RuntimeInstanceSummary,
} from "@openducktor/contracts";
import type {
  AgentEvent,
  PolicyBoundSessionRef,
  SendAgentUserMessageInput,
  StartAgentSessionInput,
} from "@openducktor/core";
import { workflowAgentSessionScope } from "@openducktor/core";
import type {
  CodexAppServerStreamEvent,
  CodexLiveSessionMutation,
  CodexServerRequestResponder,
  CodexSessionState,
} from "./types";
import type { CodexAppServerConfigReadResponse } from "@openducktor/contracts";

import {
  CodexAppServerAdapter,
  type CodexAppServerAdapterOptions,
  type CodexJsonRpcRequest,
  type CodexJsonRpcTransport,
} from "./index";
import { codexTurnFixture } from "./test-fixtures/codex-protocol";
import { extractStringField, isPlainObject } from "./codex-app-server-shared";

export const TEST_RUNNER_ID = "00000000-0000-4000-8000-000000000001";

export { codexTurnFixture };

/** The MCP servers of a Codex configuration, by name. */
export type CodexConfiguredMcpServers = NonNullable<
  CodexAppServerConfigReadResponse["config"]["mcp_servers"]
>;

/** The role policy of the built-in task workflow. */
export const testWorkflowRolePolicy: WorkflowRolePolicyResolver = ({ role }) => {
  const workflowRole = specPlanBuildWorkflow.role(role);
  return { tools: workflowRole.tools, readOnly: workflowRole.workspaceAccess === "read" };
};

export const makeRuntimeSummary = (runtimeId: string): RuntimeInstanceSummary => ({
  kind: "codex",
  runtimeId,
  runtimeRoute: { type: "stdio", identity: runtimeId },
  startedAt: "2026-05-07T00:00:00.000Z",
  descriptor: CODEX_RUNTIME_DESCRIPTOR,
});

export const codexSessionRef = (
  externalSessionId = "thread/start-runtime-live",
): PolicyBoundSessionRef => ({
  externalSessionId,
  runnerId: TEST_RUNNER_ID,
  workspaceId: "repo",
  runtimeKind: "codex",
  workingDirectory: "/repo",
  sessionScope: workflowAgentSessionScope("repo", "task-1", "build"),
  runtimePolicy: { kind: "codex", policy: defaultCodexEffectivePolicy() },
});

/** The state of a retained workflow session. */
export const codexSessionStateFixture = (
  threadId: string,
  overrides: Partial<CodexSessionState> = {},
): CodexSessionState => ({
  summary: {
    externalSessionId: threadId,
    title: threadId,
    status: "running",
    sessionAssociation: { kind: "workflow", workspaceId: "repo", taskId: "task-1", role: "build" },
    runtimeKind: "codex",
    startedAt: "2026-06-13T00:00:00.000Z",
  },
  systemPrompt: "",
  role: "build",
  runtimeId: "runtime-1",
  runnerId: TEST_RUNNER_ID,
  workspaceId: "repo",
  threadId,
  workingDirectory: "/repo",
  taskId: "task-1",
  ...overrides,
});

export const codexSessionRuntimeRef = (
  externalSessionId = "thread/start-runtime-live",
  overrides: Partial<PolicyBoundSessionRef> = {},
): PolicyBoundSessionRef => ({
  ...codexSessionRef(externalSessionId),
  systemPrompt: "Use the repo rules.",
  model: { providerId: "openai", modelId: "gpt-5", variant: "medium" },
  ...overrides,
});

export const codexStartSessionInput = (
  overrides: Partial<StartAgentSessionInput> = {},
): StartAgentSessionInput => ({
  runnerId: TEST_RUNNER_ID,
  workspaceId: "repo",
  runtimeKind: "codex",
  workingDirectory: "/repo",
  sessionScope: workflowAgentSessionScope("repo", "task-1", "build"),
  runtimePolicy: { kind: "codex", policy: defaultCodexEffectivePolicy() },
  systemPrompt: "Use the repo rules.",
  model: { providerId: "openai", modelId: "gpt-5", variant: "medium" },
  ...overrides,
});

export const codexUserMessageInput = (
  input: Pick<SendAgentUserMessageInput, "parts"> &
    Partial<Omit<SendAgentUserMessageInput, "parts">>,
): SendAgentUserMessageInput => {
  const { model: _defaultModel, ...base } = codexSessionRuntimeRef(input.externalSessionId);
  return {
    ...base,
    delivery: "new_turn",
    ...input,
  };
};

type TestRuntimeStreamListener = (event: CodexAppServerStreamEvent) => void;

type TestRuntimeStreamSubscription = {
  runtimeId: string;
  listener: TestRuntimeStreamListener;
  active: boolean;
};

export const createRuntimeStreamSubscription = () => {
  const subscriptions: TestRuntimeStreamSubscription[] = [];
  const subscribeEvents = mock((runtimeId: string, listener: TestRuntimeStreamListener) => {
    const subscription = { runtimeId, listener, active: true };
    subscriptions.push(subscription);
    return () => {
      subscription.active = false;
    };
  });
  const emitEvent = (
    subscription: TestRuntimeStreamSubscription,
    kind: "notification" | "server_request",
    message: CodexAppServerProtocolMessage,
    receivedAt = new Date().toISOString(),
  ) => {
    subscription.listener({
      runtimeId: subscription.runtimeId,
      kind,
      receivedAt,
      message,
    });
  };
  const latestActiveSubscription = (): TestRuntimeStreamSubscription => {
    const subscription = subscriptions.findLast(({ active }) => active);
    if (!subscription) {
      throw new Error("Expected an active runtime stream subscription.");
    }
    return subscription;
  };
  const capturedSubscription = (subscription: TestRuntimeStreamSubscription) => ({
    emitNotification: (message: CodexAppServerProtocolMessage, receivedAt?: string) =>
      emitEvent(subscription, "notification", message, receivedAt),
  });
  const emitNotification = (message: CodexAppServerProtocolMessage, receivedAt?: string) =>
    emitEvent(latestActiveSubscription(), "notification", message, receivedAt);
  const emitServerRequest = (message: CodexAppServerProtocolMessage, receivedAt?: string) =>
    emitEvent(latestActiveSubscription(), "server_request", message, receivedAt);
  const captureLatestSubscription = () => capturedSubscription(latestActiveSubscription());
  return {
    subscribeEvents,
    emitNotification,
    emitServerRequest,
    captureLatestSubscription,
    subscriptionCount: () => subscriptions.length,
  };
};

export const childQuestionRequest = () =>
  ({
    id: 50,
    method: "item/tool/requestUserInput",
    params: {
      autoResolutionMs: null,
      isBlocking: true,
      itemId: "child-question-item",
      threadId: "child-thread",
      turnId: "turn-child",
      questions: [
        {
          id: "question-item-1",
          header: "Choose",
          question: "Proceed?",
          isOther: false,
          isSecret: false,
          options: [
            { label: "Yes", description: "Continue" },
            { label: "No", description: "Stop" },
          ],
        },
      ],
    },
  }) satisfies CodexAppServerProtocolMessage;

/** The first pending approval of a live session, after the adapter processed the runtime events. */
export const readPendingApproval = async (
  adapter: CodexAppServerAdapter,
  externalSessionId?: string,
) => {
  const [approval] = (await readLiveSession(adapter, externalSessionId)).pendingApprovals;
  if (!approval) throw new Error("Expected a pending approval.");
  return approval;
};

/** The first pending question of a live session, after the adapter processed the runtime events. */
export const readPendingQuestion = async (
  adapter: CodexAppServerAdapter,
  externalSessionId?: string,
) => {
  const [question] = (await readLiveSession(adapter, externalSessionId)).pendingQuestions;
  if (!question) throw new Error("Expected a pending question.");
  return question;
};

/** Records the transcript events of one session that the adapter gives to the host. */
export const createTranscriptRecorder = (externalSessionId = "thread/start-runtime-live") => {
  const events: AgentEvent[] = [];
  return {
    events,
    onLiveSessionMutation: ({ transcriptEvents }: CodexLiveSessionMutation): void => {
      events.push(
        ...transcriptEvents.filter((event) => event.externalSessionId === externalSessionId),
      );
    },
  };
};

/** The live snapshot of one session, after the adapter processed the events of the fake runtime. */
export const readLiveSession = async (
  adapter: CodexAppServerAdapter,
  externalSessionId = "thread/start-runtime-live",
): Promise<AgentSessionLiveSnapshot> => {
  await flushCodexAdapterWork();
  const snapshot = adapter
    .listLiveSessionSnapshots("runtime-live")
    .find(({ ref }) => ref.externalSessionId === externalSessionId);
  if (!snapshot) {
    throw new Error(`Expected a live snapshot of the session '${externalSessionId}'.`);
  }
  return snapshot;
};

export const codexGoalFixture = (
  overrides: Partial<CodexAppServerThreadGoal> = {},
): CodexAppServerThreadGoal => ({
  threadId: "thread/start-runtime-live",
  objective: "Ship the release",
  status: "active",
  tokenBudget: null,
  tokensUsed: 0,
  timeUsedSeconds: 0,
  createdAt: 1_778_112_000,
  updatedAt: 1_778_112_000,
  ...overrides,
});

/** A JSON-RPC error answer of Codex, as the host transport reports it. */
export const codexRpcError = (message: string): Error =>
  new Error(`Codex app-server request failed for runtime runtime-live: ${message}`, {
    cause: { code: -32600, message },
  });

const recordingTransportHistoryTurns = () => [
  codexTurnFixture({
    id: "turn-1",
    startedAt: 1_778_112_001,
    completedAt: 1_778_112_031,
    durationMs: 30_000,
    status: "completed",
    items: [
      {
        id: "user-history-1",
        type: "userMessage",
        clientId: null,
        content: [{ type: "text", text: "Hello Codex", text_elements: [] }],
      },
      {
        id: "reason-1",
        type: "reasoning",
        summary: ["Thinking"],
        content: [],
      },
      {
        id: "cmd-read-1",
        type: "commandExecution",
        pluginId: null,
        scriptPath: null,
        command: "cat src/app.ts",
        cwd: "/repo",
        processId: "pty-1",
        source: "agent",
        status: "completed",
        commandActions: [
          {
            type: "read",
            command: "cat src/app.ts",
            name: "app.ts",
            path: "/repo/src/app.ts",
          },
        ],
        aggregatedOutput: "export const app = true;",
        exitCode: 0,
        durationMs: 12,
      },
      {
        id: "cmd-bash-1",
        type: "commandExecution",
        pluginId: null,
        scriptPath: null,
        command: "bun test",
        cwd: "/repo",
        processId: "pty-2",
        source: "agent",
        status: "completed",
        commandActions: [{ type: "unknown", command: "bun test" }],
        aggregatedOutput: "1 pass",
        exitCode: 0,
        durationMs: 34,
      },
      {
        id: "file-change-1",
        type: "fileChange",
        status: "completed",
        changes: [
          {
            path: "/repo/src/app.ts",
            kind: { type: "update", move_path: null },
            diff: "--- a/src/app.ts\n+++ b/src/app.ts\n@@\n-old\n+new",
          },
        ],
      },
      {
        id: "file-change-failed-1",
        type: "fileChange",
        status: "failed",
        changes: [
          {
            path: "/repo/src/broken.ts",
            kind: { type: "update", move_path: null },
            diff: "--- a/src/broken.ts\n+++ b/src/broken.ts\n@@\n-old\n+broken",
          },
        ],
      },
      {
        id: "dynamic-tool-1",
        type: "dynamicToolCall",
        namespace: "codex",
        tool: "read",
        arguments: { path: "/repo/README.md" },
        status: "completed",
        contentItems: [{ type: "inputText", text: "README" }],
        success: true,
        durationMs: 5,
      },
      {
        id: "web-search-1",
        type: "webSearch",
        query: "OpenDucktor Codex runtime",
        action: null,
        results: ["search results"],
      },
      {
        id: "tool-1",
        type: "mcpToolCall",
        server: "openducktor",
        tool: "odt_read_task",
        status: "completed",
        arguments: { taskId: "task-1" },
        appContext: null,
        pluginId: null,
        readOnlyHint: null,
        result: {
          content: [{ type: "text", text: "ok" }],
          structuredContent: null,
          _meta: null,
        },
        error: null,
        durationMs: null,
      },
      {
        id: "tool-failed-1",
        type: "mcpToolCall",
        server: "openducktor",
        tool: "odt_read_task",
        status: "failed",
        arguments: { taskId: "missing" },
        appContext: null,
        pluginId: null,
        readOnlyHint: null,
        result: null,
        error: { message: "task missing" },
        durationMs: null,
      },
      {
        id: "msg-1",
        type: "agentMessage",
        phase: "final_answer",
        text: "Hello from history",
        memoryCitation: null,
      },
      {
        id: "msg-commentary-1",
        type: "agentMessage",
        phase: "commentary",
        text: "Later commentary",
        memoryCitation: null,
      },
    ],
  }),
];

export const codexThreadFixture = (
  input: Pick<CodexAppServerThread, "id" | "status"> & Partial<CodexAppServerThread>,
): CodexAppServerThread => ({
  extra: null,
  sessionId: input.id,
  forkedFromId: null,
  parentThreadId: null,
  preview: "Live Codex session",
  ephemeral: false,
  section: null,
  sectionEnteredAt: null,
  projectId: null,
  historyMode: "paginated",
  modelProvider: "openai",
  model: null,
  reasoningEffort: null,
  createdAt: 1_778_112_000,
  updatedAt: 1_778_112_000,
  recencyAt: 1_778_112_000,
  path: null,
  cwd: "/repo",
  cliVersion: "0.149.0-test",
  source: "appServer",
  canAcceptDirectInput: true,
  threadSource: null,
  agentNickname: null,
  agentRole: null,
  gitInfo: null,
  name: null,
  turns: [],
  ...input,
});

export const codexThreadStartResultFixture = (
  threadId: string,
  method: "thread/start" | "thread/resume" | "thread/fork" = "thread/start",
  firstTurnStatus?: "completed" | "inProgress" | "interrupted" | null,
  historyMode: "paginated" | "legacy" = "paginated",
) => {
  const result = {
    approvalPolicy: "on-request",
    approvalsReviewer: "user",
    activePermissionProfile: null,
    cwd: "/repo",
    instructionSources: [],
    model: "gpt-5",
    modelProvider: "openai",
    multiAgentMode: "explicitRequestOnly",
    reasoningEffort: "medium",
    runtimeWorkspaceRoots: ["/repo"],
    sandbox: {
      type: "workspaceWrite",
      excludeSlashTmp: false,
      excludeTmpdirEnvVar: false,
      networkAccess: false,
      writableRoots: ["/repo"],
    },
    serviceTier: null,
    thread: codexThreadFixture({
      id: threadId,
      status:
        firstTurnStatus === "inProgress" ? { type: "active", activeFlags: [] } : { type: "idle" },
      historyMode,
    }),
  };
  if (method === "thread/resume") {
    return {
      ...result,
      initialTurnsPage: null,
      turnsBackwardsCursor: firstTurnStatus && historyMode === "paginated" ? "first-turn" : null,
      itemsBackwardsCursor: null,
    };
  }
  return result;
};

export const codexModelListFixture = (): CodexAppServerModelListResponse => ({
  data: [
    {
      id: "gpt-5",
      model: "gpt-5",
      displayName: "GPT-5",
      description: "GPT-5 model",
      hidden: false,
      supportedReasoningEfforts: [
        { reasoningEffort: "medium", description: "Balanced reasoning" },
        { reasoningEffort: "high", description: "Deep reasoning" },
      ],
      defaultReasoningEffort: "medium",
      inputModalities: ["text"],
      serviceTiers: [{ id: "priority", name: "Fast", description: "Fast processing" }],
      isDefault: true,
    },
  ],
  nextCursor: null,
});

export const requestThreadId = (params: { threadId: string }): string => params.threadId;

export class RecordingTransport implements CodexJsonRpcTransport {
  readonly calls: CodexJsonRpcRequest[] = [];
  readonly turnStartDeferred = Promise.withResolvers<CodexAppServerTurnStartResult | null>();
  resumeStatus?: CodexAppServerThread["status"];
  firstTurnStatus: "completed" | "inProgress" | "interrupted" | null = "completed";
  historyMode: "paginated" | "legacy" = "paginated";
  /** The failure of the next goal requests, like a JSON-RPC error answer of Codex. */
  goalError: Error | null = null;
  /** Runs before a goal request answers, like a goal update that Codex sends first. */
  beforeGoalAnswer: (() => Promise<void>) | null = null;
  goalsEnabled = true;
  turnSettingsError: Error | null = null;
  turnSettingsStatus: "applied" | "targetUnavailable" = "applied";
  beforeSettingsAnswer: (() => Promise<void>) | null = null;
  beforeTurnStartAnswer: (() => Promise<void>) | null = null;
  /** The answer of each next `turn/start`, in place of `turnStartDeferred`. */
  turnStartAnswer: (() => Promise<CodexAppServerTurnStartResult>) | null = null;
  unsubscribeError: Error | null = null;
  /** The answer of `thread/backgroundTerminals/terminate`. */
  terminateBackgroundTerminal: () => Promise<{ terminated: boolean }> = async () => ({
    terminated: true,
  });
  /** The answer of `thread/backgroundTerminals/list` for the cursor of the request. */
  listBackgroundTerminals: (cursor: string | null) => Promise<{
    data: Array<{ itemId: string; processId: string; command: string }>;
    nextCursor: string | null;
  }> = async () => ({ data: [], nextCursor: null });
  /** The failure of `thread/backgroundTerminals/clean`, like a JSON-RPC error answer of Codex. */
  cleanBackgroundTerminalsError: Error | null = null;
  /** Runs before `thread/backgroundTerminals/clean` answers. */
  beforeCleanAnswer: (() => Promise<void>) | null = null;
  /** The MCP servers of the effective configuration that `config/read` reports. */
  configuredMcpServers: CodexConfiguredMcpServers = {};
  /** The config layers and the managed feature pins that the configuration reads report. */
  configLayers: NonNullable<CodexAppServerConfigReadResponse["layers"]> = [];
  featureRequirements: Record<string, boolean> | null = null;
  allowManagedHooksOnly: boolean | null = null;
  /** The models that managed requirements send to automatic review. An older Codex sends none. */
  autoReview: { requiredOnModels: string[] } | undefined = undefined;
  /** The failure of `configRequirements/read`, like a JSON-RPC error answer of Codex. */
  configRequirementsError: Error | null = null;
  beforeConfigReadAnswer: (() => Promise<void>) | null = null;
  /** The answer of `thread/sample`, or its failure, like a JSON-RPC error answer of Codex. */
  sampleAnswer: (() => Promise<{ text: string | null }>) | null = null;
  /** The failure of the next `thread/approveGuardianDeniedAction` requests. */
  approveGuardianError: Error | null = null;
  private turnStartCount = 0;

  constructor(
    private readonly runtimeId: string,
    deferTurnStart: boolean,
  ) {
    if (!deferTurnStart) {
      this.turnStartDeferred.resolve(null);
    }
  }

  async request({ method, params }: CodexJsonRpcRequest): Promise<CodexAppServerRequestResult> {
    this.calls.push({ method, params });
    switch (method) {
      case "config/read":
        await this.beforeConfigReadAnswer?.();
        return { config: { mcp_servers: this.configuredMcpServers }, layers: this.configLayers };
      case "configRequirements/read":
        if (this.configRequirementsError) throw this.configRequirementsError;
        return {
          requirements:
            this.featureRequirements === null &&
            this.allowManagedHooksOnly === null &&
            this.autoReview === undefined
              ? null
              : {
                  featureRequirements: this.featureRequirements,
                  allowManagedHooksOnly: this.allowManagedHooksOnly,
                  autoReview: this.autoReview,
                },
        };
      case "experimentalFeature/list":
        return { data: [{ name: "goals", enabled: this.goalsEnabled }], nextCursor: null };
      case "model/list":
        return codexModelListFixture();
      case "thread/start":
      case "thread/resume":
      case "thread/fork": {
        const threadId =
          method === "thread/resume" ? requestThreadId(params) : `${method}-${this.runtimeId}`;
        if (method === "thread/start")
          this.goalsEnabled = params.config?.["features.goals"] !== false;
        const result = codexThreadStartResultFixture(
          threadId,
          method,
          method === "thread/resume" ? this.firstTurnStatus : undefined,
          this.historyMode,
        );
        return method === "thread/resume" && this.resumeStatus
          ? { ...result, thread: { ...result.thread, status: this.resumeStatus } }
          : result;
      }
      case "thread/sample":
        if (!this.sampleAnswer) throw new Error("Unexpected thread/sample.");
        return this.sampleAnswer();
      case "turn/settings/update":
        if (this.turnSettingsError) throw this.turnSettingsError;
        return { status: this.turnSettingsStatus };
      case "thread/settings/update":
        await this.beforeSettingsAnswer?.();
        return {};
      case "thread/name/set":
      case "thread/compact/start":
      case "turn/interrupt":
        return {};
      case "thread/approveGuardianDeniedAction":
        if (this.approveGuardianError) throw this.approveGuardianError;
        return {};
      case "thread/backgroundTerminals/terminate":
        return this.terminateBackgroundTerminal();
      case "thread/backgroundTerminals/list":
        return this.listBackgroundTerminals(params.cursor ?? null);
      case "thread/backgroundTerminals/clean":
        await this.beforeCleanAnswer?.();
        if (this.cleanBackgroundTerminalsError) throw this.cleanBackgroundTerminalsError;
        return {};
      case "thread/unsubscribe":
        if (this.unsubscribeError) throw this.unsubscribeError;
        return { status: "unsubscribed" };
      case "thread/goal/set":
        if (this.goalError) throw this.goalError;
        await this.beforeGoalAnswer?.();
        return {
          goal: codexGoalFixture({
            threadId: params.threadId,
            objective: params.objective ?? "Ship the release",
            status: params.status ?? "active",
          }),
        };
      case "thread/goal/clear":
        if (this.goalError) throw this.goalError;
        return { cleared: true };
      case "turn/start": {
        await this.beforeTurnStartAnswer?.();
        if (!isPlainObject(params) || !Array.isArray(params.input)) {
          throw new Error("Invalid request: missing field `type`");
        }
        for (const part of params.input) {
          if (!isPlainObject(part) || !extractStringField(part, ["type"])) {
            throw new Error("Invalid request: missing field `type`");
          }
        }
        if (this.turnStartAnswer) return this.turnStartAnswer();
        const deferred = await this.turnStartDeferred.promise;
        if (deferred !== null) {
          return deferred;
        }
        this.turnStartCount += 1;
        return {
          turn: {
            completedAt: 1_778_112_031,
            durationMs: 1_000,
            error: null,
            id: `turn-${this.turnStartCount}`,
            items: [],
            itemsView: "full",
            startedAt: 1_778_112_030,
            status: "completed",
          },
        };
      }
      case "turn/steer":
        return { turnId: "turn-steered" };
      case "skills/list":
        return {
          data: [
            {
              cwd: "/repo",
              skills: [
                {
                  name: "create-pr",
                  description: "Create a pull request",
                  path: "/repo/.codex/skills/create-pr/SKILL.md",
                  scope: "repo",
                  enabled: true,
                },
              ],
              errors: [],
            },
          ],
        };
      case "thread/read":
        return {
          thread: codexThreadFixture({
            id: requestThreadId(params),
            status: { type: "active", activeFlags: [] },
          }),
        };
      case "thread/list":
        return {
          data: [
            codexThreadFixture({ id: "thread/start-runtime-live", status: { type: "idle" } }),
            codexThreadFixture({
              id: "thread-saved",
              status: { type: "active", activeFlags: [] },
              preview: "Saved running session",
            }),
            codexThreadFixture({
              id: "thread-idle",
              createdAt: 1_778_112_010,
              status: { type: "idle" },
              preview: "Saved idle session",
            }),
          ],
          nextCursor: null,
          backwardsCursor: null,
        };
      case "thread/turns/list":
        return {
          data:
            this.firstTurnStatus === null
              ? []
              : params.limit === 1
                ? recordingTransportHistoryTurns()
                    .slice(0, 1)
                    .map((turn) => ({
                      ...turn,
                      status: this.firstTurnStatus ?? "completed",
                      completedAt: this.firstTurnStatus === "inProgress" ? null : turn.completedAt,
                      durationMs: this.firstTurnStatus === "inProgress" ? null : turn.durationMs,
                    }))
                : recordingTransportHistoryTurns(),
          nextCursor: null,
          backwardsCursor: null,
        };
      default:
        throw new Error(`Unexpected method '${method}'.`);
    }
  }
}

export const defaultCodexRuntimeConfig = (): CodexRuntimeConfig => ({
  enabled: true,
  defaults: { ...DEFAULT_CODEX_RUNTIME_POLICY },
  roleOverrides: {},
});

export const defaultCodexEffectivePolicy = (): CodexEffectivePolicy => ({
  ...DEFAULT_CODEX_RUNTIME_POLICY,
  approvalsReviewerApplies: true,
});

/** Fake managed MCP server whose workspace identity comes from the workspace ID. */
export const testManagedMcpServer = async (workspaceId: string): Promise<ManagedMcpServer> => ({
  environment: {
    ODT_WORKSPACE_ID: `workspace:${workspaceId}`,
    ODT_HOST_URL: "http://127.0.0.1:4000",
    ODT_HOST_TOKEN: "host-token",
  },
});

/**
 * Thread config that `testManagedMcpServer` produces for one workspace and tool list. A thread
 * must get no other key: `env_vars` forwarding or a parent `mcp_servers` table would let one
 * process environment serve several workspaces.
 */
export const expectedThreadConfig = (workspaceId: string, enabledTools: readonly string[]) => ({
  "features.step_model_switching": true,
  "mcp_servers.openducktor.url": "http://127.0.0.1:4000/mcp",
  "mcp_servers.openducktor.http_headers": {
    "x-openducktor-app-token": "host-token",
    "x-odt-workspace-id": `workspace%3A${workspaceId}`,
  },
  "mcp_servers.openducktor.enabled": true,
  "mcp_servers.openducktor.required": true,
  "mcp_servers.openducktor.tool_timeout_sec": 604800,
  "mcp_servers.openducktor.default_tools_approval_mode": "approve",
  "mcp_servers.openducktor.enabled_tools": [...enabledTools],
});

type AdapterTransportOptions = Pick<
  CodexAppServerAdapterOptions,
  "respondServerRequest" | "transportFactory"
>;

const createAdapter = (
  options: AdapterTransportOptions,
  overrides: Partial<CodexAppServerAdapterOptions>,
) =>
  new CodexAppServerAdapter({
    resolveWorkflowRolePolicy: testWorkflowRolePolicy,
    runtime: makeRuntimeSummary("runtime-live"),
    resolveManagedMcpServer: testManagedMcpServer,
    directoriesMatch: async (left, right) => left === right,
    onRuntimeEventQueueFailure: () => {
      return undefined;
    },
    subscribeEvents: () => () => {},
    ...options,
    ...overrides,
  });

export const createAdapterWithTransport = (
  transport: CodexJsonRpcTransport,
  overrides: Partial<CodexAppServerAdapterOptions> = {},
) =>
  createAdapter(
    { transportFactory: () => transport, respondServerRequest: issueServerRequestReply },
    overrides,
  );

/** Like the host transport, a responder reports the reply as issued before it writes it. */
const issueServerRequestReply: CodexServerRequestResponder = async (
  _runtimeId,
  _requestId,
  _result,
  _error,
  onIssued,
) => {
  onIssued?.();
};

export const createHarness = (
  overrides: Partial<CodexAppServerAdapterOptions> = {},
  options: { deferTurnStart?: boolean } = {},
) => {
  const transports = new Map<string, RecordingTransport>();
  const transportFactory = mock((runtimeId: string) => {
    const existing = transports.get(runtimeId);
    if (existing) {
      return existing;
    }
    const transport = new RecordingTransport(runtimeId, options.deferTurnStart ?? false);
    transports.set(runtimeId, transport);
    return transport;
  });
  const respondServerRequest = mock(issueServerRequestReply);

  const adapter = createAdapter({ transportFactory, respondServerRequest }, overrides);

  return {
    adapter,
    transports,
    transportFactory,
    respondServerRequest,
  };
};

export function waitForEvent<Event, Match extends Event>(
  events: Event[],
  predicate: (event: Event) => event is Match,
): Promise<Match>;
export function waitForEvent<Event>(
  events: Event[],
  predicate: (event: Event) => boolean,
): Promise<Event>;
export async function waitForEvent<Event>(
  events: Event[],
  predicate: (event: Event) => boolean,
): Promise<Event> {
  await flushCodexAdapterWork();
  const event = events.find(predicate);
  if (event === undefined) {
    throw new Error("Expected a matching event after processing the fake Codex runtime's events.");
  }
  return event;
}

/** The failure of an operation, or `null` when it succeeds. */
export const failureOf = (operation: Promise<unknown>): Promise<Error | null> =>
  operation.then(
    () => null,
    (error: Error) => error,
  );

/** Yields to the promise queues that process the fake runtime's events. */
export const flushCodexAdapterWork = (): Promise<void> => setImmediate();

/** Answers the history reads of one thread, and gives each other request to `fallback`. */
export const createHistoryTransport = (
  thread: Parameters<typeof codexThreadFixture>[0],
  readTurns: () => Promise<CodexAppServerTurn[]>,
  fallback: CodexJsonRpcTransport = new RecordingTransport("runtime-live", false),
): CodexJsonRpcTransport => ({
  request: async (request) => {
    if (request.method === "thread/read") return { thread: codexThreadFixture(thread) };
    if (request.method === "thread/turns/list")
      return { data: await readTurns(), nextCursor: null, backwardsCursor: null };
    return fallback.request(request);
  },
});
