import {
  type AgentContext,
  agent,
  type ClientConnection,
  type ForkSessionRequest,
  type LoadSessionRequest,
  type McpServer,
  methods,
  type NewSessionRequest,
  PROTOCOL_VERSION,
  type PromptRequest,
  type PromptResponse,
  RequestError,
  type SessionConfigOption,
  type SessionInfo,
  type SessionUpdate,
  type SetSessionConfigOptionRequest,
} from "@agentclientprotocol/sdk/unstable";
import {
  type AgentSessionLiveRef,
  type AgentTextGenerationInput,
  type AntigravityMode,
  ODT_WORKFLOWS_MCP_SERVER_NAME,
  type RuntimeApprovalReplyOutcome,
} from "@openducktor/contracts";
import type { AgentModelSelection } from "@openducktor/core";
import {
  createWorkflowsMcpReadiness,
  type WorkflowsMcpReadiness,
} from "../../application/mcp/workflows/workflows-mcp-readiness";
import { createAntigravityClientApp } from "./antigravity-acp-process";
import { AntigravityAgentConnection } from "./antigravity-agent-connection";
import type { AntigravityLiveChange } from "./antigravity-live-change";
import type { AntigravitySendInput } from "./antigravity-turn";
import { ANTIGRAVITY_CLIENT_CAPABILITIES } from "./antigravity-native-contract";
import {
  type AntigravityMcpServerConfig,
  findListedAntigravitySession,
} from "./antigravity-native-sessions";
import {
  type AntigravityForkInput,
  type AntigravityReattachInput,
  AntigravitySessionController,
  type AntigravitySessionControllerOptions,
  type AntigravityStartInput,
} from "./antigravity-session-controller";
import { AntigravitySessionRegistry } from "./antigravity-session-registry";
import { generateAntigravityText } from "./antigravity-text-generation";

type OpenPrompt = {
  readonly params: PromptRequest;
  readonly client: AgentContext;
  readonly respond: (response: PromptResponse | Error) => void;
};

/** The caller binding of the `openducktor_workflows` server of a session request. */
export const workflowsServerBinding = (servers: McpServer[]): string | undefined => {
  const server = servers.find(({ name }) => name === ODT_WORKFLOWS_MCP_SERVER_NAME);
  return server && "env" in server
    ? server.env.find(({ name }) => name === "ODT_RUNTIME_CALLER_BINDING_ID")?.value
    : undefined;
};

/**
 * An in-process ACP agent that answers like Antigravity. A test drives each prompt: it sends
 * updates through `client` and answers the prompt with `respond`. Like Antigravity, it starts the
 * MCP servers of `session/new` and `session/load` before it answers, so an `openducktor_workflows`
 * server reports connected to `readiness` unless `settings.workflowsServerStarts` is false.
 */
export const createFakeAntigravityAgent = (
  readiness?: Pick<WorkflowsMcpReadiness, "markReady">,
) => {
  const created: NewSessionRequest[] = [];
  const forked: ForkSessionRequest[] = [];
  const loaded: LoadSessionRequest[] = [];
  const closed: string[] = [];
  const cancelled: string[] = [];
  const configOptions: SetSessionConfigOptionRequest[] = [];
  const prompts: OpenPrompt[] = [];
  const sessions: SessionInfo[] = [];
  const unprompted = new Map<string, string>();
  const replays = new Map<string, SessionUpdate[]>();
  /** Config values that `session/set_config_option` refuses. */
  const refusedConfigValues = new Set(["unknown-model"]);
  /** `omitOpenConfigOptions` makes `session/new` answer without config options, as ACP allows. */
  const settings = { forkId: "fork-1", omitOpenConfigOptions: false, workflowsServerStarts: true };
  const startMcpServers = (servers: McpServer[]) => {
    const binding = workflowsServerBinding(servers);
    if (binding !== undefined && settings.workflowsServerStarts) readiness?.markReady(binding);
  };
  /** Updates that the agent sends just after it answers `session/load`, as Antigravity does. */
  const updatesAfterLoad: SessionUpdate[] = [];
  /** Updates that the agent sends before it answers each `session/set_config_option`. */
  const updatesOnConfig: SessionUpdate[] = [];
  const nativeModels = new Map<string, { model: string; thought_level: string }>();
  /** The session modes that `session/set_config_option` set, apart from the model writes. */
  const modes: SetSessionConfigOptionRequest[] = [];
  const modesBySession = new Map<string, string>();
  /** The modes that the agent offers. A test can remove one. */
  const offeredModes = ["default", "accept-edits", "auto", "plan"];
  const configOptionsOf = (sessionId: string): SessionConfigOption[] => {
    const values = nativeModels.get(sessionId) ?? {
      model: "gemini-flash",
      thought_level: "medium",
    };
    nativeModels.set(sessionId, values);
    const mode = modesBySession.get(sessionId) ?? "default";
    return [
      ...(["model", "thought_level"] as const).map((id): SessionConfigOption => ({
        id,
        name: id,
        type: "select",
        currentValue: values[id],
        options: [{ value: values[id], name: values[id] }],
      })),
      {
        id: "mode",
        name: "Mode",
        category: "mode",
        type: "select",
        currentValue: mode,
        options: offeredModes.map((value) => ({ value, name: value })),
      },
    ];
  };
  let nextSessionId = 1;
  let promptWaiters: Array<() => void> = [];
  const app = agent({ name: "fake-antigravity" })
    .onRequest(methods.agent.initialize, () => ({
      protocolVersion: 1,
      agentCapabilities: {
        loadSession: true,
        sessionCapabilities: { list: {}, close: {}, fork: {} },
        _meta: { antigravity: { systemPrompt: { append: true } } },
      },
      agentInfo: { name: "Antigravity ACP Server", version: "1.5.14" },
    }))
    .onRequest(methods.agent.session.new, async ({ params, client }) => {
      created.push(params);
      startMcpServers(params.mcpServers);
      const sessionId = `session-${nextSessionId++}`;
      // Antigravity lists a session only after its first prompt.
      unprompted.set(sessionId, params.cwd);
      // Antigravity can report the context use of a new session before it answers.
      await client.notify(methods.client.session.update, {
        sessionId,
        update: { sessionUpdate: "usage_update", used: 0, size: 1000 },
      });
      const configOptions = configOptionsOf(sessionId);
      return settings.omitOpenConfigOptions ? { sessionId } : { sessionId, configOptions };
    })
    .onRequest(methods.agent.session.fork, ({ params }) => {
      forked.push(params);
      return { sessionId: settings.forkId };
    })
    .onRequest(methods.agent.session.load, async ({ params, client }) => {
      loaded.push(params);
      startMcpServers(params.mcpServers);
      for (const update of replays.get(params.sessionId) ?? []) {
        await client.notify(methods.client.session.update, { sessionId: params.sessionId, update });
      }
      setTimeout(() => {
        for (const update of updatesAfterLoad) {
          void client.notify(methods.client.session.update, {
            sessionId: params.sessionId,
            update,
          });
        }
      }, 5);
      return { configOptions: configOptionsOf(params.sessionId) };
    })
    .onRequest(methods.agent.session.list, () => ({ sessions }))
    .onRequest(methods.agent.session.close, ({ params }) => {
      closed.push(params.sessionId);
      return {};
    })
    .onRequest(methods.agent.session.setConfigOption, async ({ params, client }) => {
      if (params.configId === "mode") {
        modes.push(params);
        modesBySession.set(params.sessionId, String(params.value));
        return { configOptions: configOptionsOf(params.sessionId) };
      }
      configOptions.push(params);
      for (const update of updatesOnConfig) {
        await client.notify(methods.client.session.update, { sessionId: params.sessionId, update });
      }
      const value = String(params.value);
      if (refusedConfigValues.has(value)) {
        throw RequestError.invalidParams(undefined, `Unknown model '${value}'.`);
      }
      const values = nativeModels.get(params.sessionId);
      if (values && (params.configId === "model" || params.configId === "thought_level")) {
        values[params.configId] = value;
      }
      return { configOptions: configOptionsOf(params.sessionId) };
    })
    .onRequest(
      methods.agent.session.prompt,
      ({ params, client }) =>
        new Promise<PromptResponse>((resolve, reject) => {
          const cwd = unprompted.get(params.sessionId);
          if (cwd !== undefined) {
            unprompted.delete(params.sessionId);
            sessions.push({ sessionId: params.sessionId, cwd, title: null, updatedAt: null });
          }
          prompts.push({
            params,
            client,
            respond: (response) =>
              response instanceof Error ? reject(response) : resolve(response),
          });
          for (const wake of promptWaiters.splice(0)) wake();
        }),
    )
    .onNotification(methods.agent.session.cancel, ({ params }) => {
      cancelled.push(params.sessionId);
    });
  return {
    app,
    created,
    forked,
    loaded,
    closed,
    cancelled,
    configOptions,
    modes,
    offeredModes,
    refusedConfigValues,
    updatesOnConfig,
    updatesAfterLoad,
    settings,
    prompts,
    sessions,
    replays,
    /** Waits until the agent received `count` prompts. */
    waitForPrompts: async (count: number): Promise<OpenPrompt> => {
      while (prompts.length < count) {
        await new Promise<void>((resolve) => promptWaiters.push(resolve));
      }
      const prompt = prompts[count - 1];
      if (!prompt) throw new Error(`Prompt ${count} is missing.`);
      return prompt;
    },
    resetWaiters: () => {
      promptWaiters = [];
    },
  };
};

const managedMcpServer = (workspaceId: string): AntigravityMcpServerConfig => ({
  command: ["/bin/odt-mcp", "--stdio"],
  environment: {
    ODT_WORKSPACE_ID: workspaceId,
    ODT_HOST_URL: "http://127.0.0.1:1",
    ODT_HOST_TOKEN: "token",
    ODT_FORBID_WORKSPACE_ID_INPUT: "true",
    ODT_ALLOWED_TOOLS: "odt_read_task",
    ODT_RUNTIME_KIND: "antigravity",
  },
});

/**
 * The sessions of one runtime connected to an initialized fake agent, with the calls of the live
 * adapter. It records every published change.
 */
export const createConnectedController = async (
  options: Partial<Pick<AntigravitySessionControllerOptions, "stopDeadlineMs">> & {
    readonly now?: () => Date;
  } = {},
) => {
  const readiness = createWorkflowsMcpReadiness();
  const fake = createFakeAntigravityAgent(readiness);
  const changes: AntigravityLiveChange[] = [];
  const agentConnection = new AntigravityAgentConnection(options.now);
  const sessions = new AntigravitySessionRegistry();
  const controller = new AntigravitySessionController({
    connection: agentConnection,
    sessions,
    attachmentStageDirectory: "/tmp/openducktor-local-attachments",
    resolveWorkflowRolePolicy: ({ role }) =>
      role === "qa"
        ? { tools: ["odt_read_task"], readOnly: true }
        : { tools: ["odt_read_task", "odt_set_task_artifact"], readOnly: false },
    publish: async (change) => {
      changes.push(change);
    },
    workflowsReadiness: readiness,
    ...(options.stopDeadlineMs !== undefined && { stopDeadlineMs: options.stopDeadlineMs }),
  });
  const connection: ClientConnection = createAntigravityClientApp(sessions.handlers).connect(
    fake.app,
  );
  await connection.agent.request(methods.agent.initialize, {
    protocolVersion: PROTOCOL_VERSION,
    clientCapabilities: ANTIGRAVITY_CLIENT_CAPABILITIES,
  });
  agentConnection.attach(connection, true);
  const runtime = {
    startSession: (
      input: Omit<AntigravityStartInput, "managedMcpServer" | "mode"> & {
        mode?: AntigravityMode;
      },
    ) =>
      controller.startSession({
        mode: "auto",
        ...input,
        managedMcpServer: managedMcpServer(input.sessionScope.workspaceId),
      }),
    forkSession: (input: Omit<AntigravityForkInput, "managedMcpServer" | "mode" | "knownIds">) =>
      controller.forkSession({
        knownIds: new Set(fake.sessions.map((session) => session.sessionId)),
        ...input,
        mode: "auto",
        managedMcpServer: managedMcpServer(input.sessionScope.workspaceId),
      }),
    reattachSession: async (
      input: Omit<AntigravityReattachInput, "nativeSession" | "managedMcpServer" | "mode"> & {
        mode?: AntigravityMode;
      },
    ) =>
      controller.reattachSession({
        mode: "auto",
        ...input,
        nativeSession: await findListedAntigravitySession(agentConnection, input.externalSessionId),
        managedMcpServer: managedMcpServer(input.sessionScope.workspaceId),
      }),
    loadHistory: (ref: AgentSessionLiveRef & { limit?: number }) =>
      sessions.find(ref)?.history(ref.limit) ?? controller.replayHistory(ref),
    sendUserMessage: (input: AgentSessionLiveRef & AntigravitySendInput) =>
      sessions.require(input).send(input),
    updateModel: (ref: AgentSessionLiveRef, model: AgentModelSelection | null) =>
      sessions.require(ref).selectModel(model),
    replyApproval: (
      input: AgentSessionLiveRef & { requestId: string; outcome: RuntimeApprovalReplyOutcome },
    ) => sessions.require(input).replyApproval(input.requestId, input.outcome),
    generateText: (input: AgentTextGenerationInput, signal: AbortSignal) =>
      generateAntigravityText(agentConnection, sessions, input, signal),
    stopSession: (ref: AgentSessionLiveRef) => controller.stopSession(ref),
    releaseSession: (ref: AgentSessionLiveRef) => controller.releaseSession(ref),
    releaseRuntime: (reason: string) => controller.releaseRuntime(reason),
    settleRuntime: (reason: string) => controller.settleRuntime(reason),
    hasRunningTurn: (sessionId: string) => sessions.hasRunningTurn(sessionId),
    listSnapshots: () => sessions.snapshots(),
    resolveCallerBinding: (callerBindingId: string) =>
      sessions.resolveCallerBinding(callerBindingId),
  };
  return { controller: runtime, fake, changes, connection, readiness };
};
