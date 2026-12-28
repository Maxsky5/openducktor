import { TEST_RUNNER_ID } from "../../test-support/runner-id";
import { mock } from "bun:test";
import type {
  Query,
  SDKControlGetContextUsageResponse,
  SDKControlInitializeResponse,
  SDKMessage,
  SDKUserMessage,
} from "@anthropic-ai/claude-agent-sdk";
import type { SendAgentUserMessageInput } from "@openducktor/core";
import { Effect } from "effect";
import type { HostOperationErrorAggregate } from "../../effect/host-errors";
import { AsyncInputQueue } from "./claude-agent-sdk-queue";
import { applyClaudeUserMessageSignal } from "./claude-agent-sdk-user-message-admission";
import type { ClaudeSession, ClaudeSessionQuery } from "./claude-agent-sdk-types";

export const ignoreClaudeBackgroundFailure = (_failure: HostOperationErrorAggregate) => Effect.void;

export const createClaudeQueryFixture = (query: Partial<Query>): Query => {
  const overrides = { ...query };
  const stream = isClaudeMessageStream(query)
    ? query[Symbol.asyncIterator]()
    : emptyClaudeMessageStream();
  return Object.assign(stream, defaultQueryControls(), overrides);
};

/** The context of a chat whose last request measured every token. */
export const createClaudeContextUsageResponse = (
  totalTokens: number,
  maxTokens: number,
): SDKControlGetContextUsageResponse => ({
  agents: [],
  apiUsage: {
    input_tokens: totalTokens,
    output_tokens: 0,
    cache_creation_input_tokens: 0,
    cache_read_input_tokens: 0,
  },
  categories: [{ id: "messages", name: "Messages", tokens: totalTokens, color: "", kind: "used" }],
  gridRows: [],
  isAutoCompactEnabled: false,
  maxTokens,
  memoryFiles: [],
  mcpTools: [],
  model: "test-model",
  percentage: maxTokens === 0 ? 0 : (totalTokens / maxTokens) * 100,
  rawMaxTokens: maxTokens,
  totalTokens,
});

/** Admits each pushed user message, like the CLI does with a `command_lifecycle` frame. */
const admitClaudeInput = (session: ClaudeSession): ClaudeSession => {
  const push = session.queue.push.bind(session.queue);
  session.queue.push = (message) => {
    push(message);
    if (!message.uuid) return;
    applyClaudeUserMessageSignal({
      emit: () => {},
      session,
      message: { type: "command_lifecycle", command_uuid: message.uuid, state: "queued" },
    });
  };
  return session;
};

export const createClaudeSession = (overrides: Partial<ClaudeSession> = {}): ClaudeSession =>
  admitClaudeInput(createNonAdmittingClaudeSession(overrides));

/** A session whose CLI never admits input. */
export const createNonAdmittingClaudeSession = (
  overrides: Partial<ClaudeSession> = {},
): ClaudeSession => ({
  acceptedUserMessages: [],
  transcriptEnvironment: {},
  checkoutPath: "/repo",
  activeSdkUserTurnCount: 0,
  abortController: new AbortController(),
  activity: "idle",
  externalSessionId: "session-1",
  input: {
    runnerId: TEST_RUNNER_ID,
    workspaceId: "repo",
    runtimeKind: "claude",
    workingDirectory: "/repo",
    runtimePolicy: { kind: "claude" },
    sessionScope: { kind: "workflow", workspaceId: "repo", taskId: "task-1", role: "build" },
    systemPrompt: "Build",
  },
  model: undefined,
  pendingApprovals: new Map(),
  pendingQuestions: new Map(),
  pendingUserMessageAdmissions: new Map(),
  unreadSteeredUserMessages: new Map(),
  toolDenialsByCallId: new Map(),
  pendingUserTurnCount: 0,
  query: createClaudeQueryFixture({}),
  queue: new AsyncInputQueue<SDKUserMessage>(),
  runtimeId: "claude-runtime-1",
  startedAt: "2026-06-25T20:00:00.000Z",
  summary: {
    externalSessionId: "session-1",
    runtimeKind: "claude",
    workingDirectory: "/repo",
    sessionAssociation: { kind: "workflow", workspaceId: "repo", taskId: "task-1", role: "build" },
    startedAt: "2026-06-25T20:00:00.000Z",
    status: "idle",
  },
  streamAssistantMessageOrdinal: 0,
  streamAssistantMessageIdsByBlockIndex: new Map(),
  subagentMessageIdsByTaskId: new Map(),
  subagentTaskIdsByToolUseId: new Map(),
  toolEndedAtMsByCallId: new Map(),
  toolInputsByCallId: new Map(),
  toolMessageIdsByCallId: new Map(),
  toolNamesByCallId: new Map(),
  toolStartedAtMsByCallId: new Map(),
  todosById: new Map(),
  ...overrides,
});

const emptySdkMessages: SDKMessage[] = [];

const emptyClaudeMessageStream = async function* (): AsyncGenerator<SDKMessage, void> {
  yield* emptySdkMessages;
};

const isClaudeMessageStream = (
  query: Partial<Query>,
): query is Partial<Query> & AsyncGenerator<SDKMessage, void> => Symbol.asyncIterator in query;

const createClaudeProjectionQuery = (
  stream: AsyncGenerator<SDKMessage, void>,
): ClaudeSessionQuery => Object.assign(stream, defaultQueryControls());

const defaultInitializationResponse = (): SDKControlInitializeResponse => ({
  commands: [],
  agents: [],
  output_style: "default",
  available_output_styles: [],
  claude_code_version: "2.1.332",
  models: [],
  account: {},
});

type ClaudeQueryControlMethods = Pick<
  Query,
  | "accountInfo"
  | "applyFlagSettings"
  | "backgroundTasks"
  | "close"
  | "getContextUsage"
  | "initializationResult"
  | "interrupt"
  | "mcpServerStatus"
  | "readFile"
  | "readMcpResource"
  | "reconnectMcpServer"
  | "reinitialize"
  | "reloadOutputStyles"
  | "reloadPlugins"
  | "reloadSkills"
  | "rewindFiles"
  | "seedReadState"
  | "setMaxThinkingTokens"
  | "setMcpPermissionModeOverride"
  | "setMcpServers"
  | "setModel"
  | "setPermissionMode"
  | "stopTask"
  | "streamInput"
  | "supportedAgents"
  | "supportedCommands"
  | "supportedModels"
  | "toggleMcpServer"
  | "updateSettings"
  | "usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET"
>;

const unusedQueryControl = async (): Promise<never> => {
  throw new Error("Claude query control is not configured for this test.");
};

const defaultQueryControls = (): ClaudeQueryControlMethods => ({
  accountInfo: mock(unusedQueryControl),
  applyFlagSettings: mock(async () => {}),
  backgroundTasks: mock(unusedQueryControl),
  close: mock(() => {}),
  getContextUsage: mock(async () => createClaudeContextUsageResponse(0, 0)),
  initializationResult: mock(async () => defaultInitializationResponse()),
  interrupt: mock(unusedQueryControl),
  mcpServerStatus: mock(async () => []),
  readFile: mock(unusedQueryControl),
  readMcpResource: mock(unusedQueryControl),
  reconnectMcpServer: mock(unusedQueryControl),
  reinitialize: mock(unusedQueryControl),
  reloadOutputStyles: mock(unusedQueryControl),
  reloadPlugins: mock(unusedQueryControl),
  reloadSkills: mock(unusedQueryControl),
  rewindFiles: mock(unusedQueryControl),
  seedReadState: mock(unusedQueryControl),
  setMaxThinkingTokens: mock(unusedQueryControl),
  setMcpPermissionModeOverride: mock(unusedQueryControl),
  setMcpServers: mock(unusedQueryControl),
  setModel: mock(async () => {}),
  setPermissionMode: mock(unusedQueryControl),
  stopTask: mock(unusedQueryControl),
  streamInput: mock(unusedQueryControl),
  supportedAgents: mock(unusedQueryControl),
  supportedCommands: mock(unusedQueryControl),
  supportedModels: mock(unusedQueryControl),
  toggleMcpServer: mock(unusedQueryControl),
  updateSettings: mock(async () => {}),
  usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET: mock(unusedQueryControl),
});

export const emptyClaudeQuery = (): ClaudeSession["query"] =>
  createClaudeProjectionQuery((async function* (): AsyncGenerator<SDKMessage> {})());

export const claudeQueryWithMessages = (messages: SDKMessage[]): ClaudeSession["query"] =>
  createClaudeProjectionQuery(
    (async function* (): AsyncGenerator<SDKMessage> {
      yield* messages;
    })(),
  );

export const openClaudeQueryWithMessages = (messages: SDKMessage[]) => {
  let release!: () => void;
  const openStream = new Promise<void>((resolve) => {
    release = resolve;
  });
  const query = Object.assign(
    (async function* (): AsyncGenerator<SDKMessage> {
      yield* messages;
      await openStream;
    })(),
    {
      ...defaultQueryControls(),
      close: mock(() => {
        release();
      }),
    },
  );
  return { query, release } satisfies { query: ClaudeSession["query"]; release: () => void };
};

export const throwingClaudeQuery = (
  error: Error,
  messages: SDKMessage[] = emptySdkMessages,
): ClaudeSession["query"] =>
  createClaudeProjectionQuery(
    (async function* (): AsyncGenerator<SDKMessage> {
      yield* messages;
      throw error;
    })(),
  );

export const waitForTimers = async (): Promise<void> => {
  await Promise.resolve();
  await new Promise<void>((resolve) => setTimeout(resolve, 0));
  await new Promise<void>((resolve) => setTimeout(resolve, 0));
  await Promise.resolve();
};

export const messageInput = (
  overrides: Partial<Pick<SendAgentUserMessageInput, "delivery" | "parts" | "systemPrompt">> = {},
): SendAgentUserMessageInput => ({
  externalSessionId: "session-1",
  runnerId: TEST_RUNNER_ID,
  workspaceId: "repo",
  runtimeKind: "claude",
  workingDirectory: "/repo",
  runtimePolicy: { kind: "claude" },
  sessionScope: { kind: "workflow", workspaceId: "repo", taskId: "task-1", role: "build" },
  delivery: "new_turn",
  parts: [{ kind: "text", text: "Continue" }],
  ...overrides,
});
