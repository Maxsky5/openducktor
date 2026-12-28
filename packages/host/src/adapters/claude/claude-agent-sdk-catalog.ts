import {
  type ModelInfo,
  type Options,
  type Query,
  query,
  type SDKUserMessage,
  type SlashCommand,
} from "@anthropic-ai/claude-agent-sdk";
import { CLAUDE_RUNTIME_DESCRIPTOR, type AgentSpeedAvailability } from "@openducktor/contracts";
import {
  AgentRuntimeQueryError,
  type AgentModelCatalog,
  type AgentModelDescriptor,
  type AgentRuntimeCatalogRead,
  type LoadAgentRuntimeCatalogInput,
  readCatalogSurface,
} from "@openducktor/core";
import { redactError } from "../../domain/runtimes/secret-redaction";
import {
  toClaudeSkillCatalog,
  toClaudeSlashCommandCatalog,
  toClaudeSubagentCatalog,
} from "./claude-agent-sdk-command-catalog";
import { formatClaudeAuthErrorMessage, isClaudeAuthenticationError } from "./claude-auth-error";
import { buildClaudeAgentSdkBaseOptions } from "./claude-agent-sdk-options";
import { AsyncInputQueue } from "./claude-agent-sdk-queue";
import { INIT_TIMEOUT_MS, withTimeout } from "./claude-agent-sdk-utils";
import { CLAUDE_FAST_SPEED_LEVEL, readClaudeSpeedAvailability } from "./claude-speed-metadata";

export { toClaudeHistoryMessages } from "./claude-agent-sdk-history";
export { loadClaudeHistory } from "./claude-agent-sdk-history-loader";
export { toClaudeSkillCatalog, toClaudeSlashCommandCatalog };

export type ClaudeCatalogQueryFactory = (input: {
  prompt: AsyncIterable<SDKUserMessage>;
  options: Options;
}) => Pick<
  Query,
  | "close"
  | "initializationResult"
  | "mcpServerStatus"
  | "next"
  | "supportedAgents"
  | "supportedCommands"
  | "supportedModels"
>;

type ClaudeCatalogQuery = ReturnType<ClaudeCatalogQueryFactory>;

type ClaudeCatalogSession = {
  queue: AsyncInputQueue<SDKUserMessage>;
  sdkQuery: ClaudeCatalogQuery;
  speedAvailability: AgentSpeedAvailability | undefined;
};

/**
 * A catalog timeout is a known query failure. Its message names no connection details, so the
 * client can show it instead of a generic failure.
 */
const catalogTimeout = (message: string): AgentRuntimeQueryError =>
  new AgentRuntimeQueryError("request_failed", message);

export type ClaudeCatalogLaunchOptions = {
  readonly profileArguments?: readonly string[] | undefined;
  readonly redact?: ((text: string) => string) | undefined;
  readonly profileLabel?: string | undefined;
  readonly loginFolder?: string | null | undefined;
};

export const loadClaudeModelCatalog = async (
  repoPath: string,
  processEnv: NodeJS.ProcessEnv | undefined,
  claudeExecutablePath: string,
  createQuery: ClaudeCatalogQueryFactory,
  launchOptions?: ClaudeCatalogLaunchOptions,
): Promise<AgentModelCatalog> => {
  const session = await openClaudeCatalogSession(
    repoPath,
    processEnv,
    claudeExecutablePath,
    createQuery,
    launchOptions,
  );
  try {
    const models = await withTimeout(
      session.sdkQuery.supportedModels(),
      INIT_TIMEOUT_MS,
      `${launchOptions?.profileLabel ?? "Claude"} did not return its model catalog. Check Claude authentication and retry.`,
      catalogTimeout,
    );
    return toClaudeModelCatalog(models, session.speedAvailability);
  } catch (error) {
    throw formatClaudeCatalogError(error, launchOptions);
  } finally {
    closeClaudeCatalogSession(session);
  }
};

export const loadClaudeRuntimeCatalog = async (
  input: LoadAgentRuntimeCatalogInput,
  processEnv: NodeJS.ProcessEnv | undefined,
  claudeExecutablePath: string,
  createQuery: ClaudeCatalogQueryFactory,
  launchOptions?: ClaudeCatalogLaunchOptions,
): Promise<AgentRuntimeCatalogRead> => {
  const session = await openClaudeCatalogSession(
    input.workingDirectory,
    input.modelsOnly
      ? // Startup also waits for each server with `alwaysLoad: true`. Zero selects the default wait.
        { ...processEnv, MCP_CONNECT_TIMEOUT_MS: "1" }
      : input.forSubagent
        ? { ...processEnv, MCP_CONNECTION_NONBLOCKING: "0", MCP_CONNECT_TIMEOUT_MS: "5000" }
        : {
            ...processEnv,
            // Initialization does not wait for MCP servers, also not for a server with `alwaysLoad`.
            // Zero selects the default wait. The first turn then waits for them, 5 seconds at most.
            MCP_CONNECTION_NONBLOCKING: "1",
            MCP_CONNECT_TIMEOUT_MS: "1",
            CLAUDE_CODE_MCP_STARTUP_WAIT_MS: String(MCP_STARTUP_WAIT_MS),
          },
    claudeExecutablePath,
    createQuery,
    launchOptions,
    // The turn that waits for the MCP servers leaves no transcript.
    input.forSubagent
      ? { strictMcpConfig: true, skills: [] }
      : input.modelsOnly
        ? {}
        : { persistSession: false },
  );
  try {
    if (input.modelsOnly)
      return { runtime: CLAUDE_RUNTIME_DESCRIPTOR, models: await readClaudeModelSurface(session) };
    if (input.forSubagent) return await readClaudeCatalogSurfaces(session);
    // Read the status first. A server can connect before the list is read, and the list then has
    // its prompts only after the wait.
    const servers = await session.sdkQuery.mcpServerStatus();
    const isPending = servers.some(({ status }) => status === "pending");
    if (!isPending && !servers.some(({ status }) => status === "connected"))
      return await readClaudeCatalogSurfaces(session);
    if (isPending) input.onPartialCatalog?.(await readClaudeCatalogSurfaces(session));
    const hasStarted = await waitForClaudeMcpServers(session);
    const catalog = await readClaudeCatalogSurfaces(session);
    if (hasStarted) return catalog;
    // The lists can miss MCP prompts, so they fail. The models and subagents do not need the wait.
    const failed = { status: "failed", cause: new Error(MCP_STARTUP_NOT_CONFIRMED) } as const;
    return { ...catalog, slashCommands: failed, skills: failed };
  } catch (error) {
    throw formatClaudeCatalogError(error, launchOptions);
  } finally {
    closeClaudeCatalogSession(session);
  }
};

const formatClaudeCatalogError = (
  cause: unknown,
  launchOptions?: ClaudeCatalogLaunchOptions,
): Error => {
  const redact = launchOptions?.redact ?? ((text: string) => text);
  if (isClaudeAuthenticationError(cause)) {
    const detail = cause instanceof Error ? redact(cause.message) : redact(String(cause));
    return new AgentRuntimeQueryError(
      "request_failed",
      formatClaudeAuthErrorMessage(
        launchOptions?.profileLabel ?? "Claude",
        launchOptions?.loginFolder ?? null,
        detail,
      ),
    );
  }
  if (launchOptions?.redact) {
    return redactError(cause, redact);
  }
  return cause instanceof Error ? cause : new Error(String(cause));
};

const openClaudeCatalogSession = async (
  cwd: string,
  processEnv: NodeJS.ProcessEnv | undefined,
  claudeExecutablePath: string,
  createQuery: ClaudeCatalogQueryFactory,
  launchOptions?: ClaudeCatalogLaunchOptions,
  readOptions: Partial<Options> = {},
): Promise<ClaudeCatalogSession> => {
  const queue = new AsyncInputQueue<SDKUserMessage>();
  const abortController = new AbortController();
  const options = {
    ...buildClaudeAgentSdkBaseOptions({
      claudeExecutablePath,
      cwd,
      processEnv,
      profileArguments: launchOptions?.profileArguments,
      redact: launchOptions?.redact,
    }),
    ...readOptions,
    abortController,
  } satisfies NonNullable<Parameters<typeof query>[0]>["options"];
  const sdkQuery = createQuery({
    prompt: queue,
    options,
  });
  try {
    const initialization = await withTimeout(
      sdkQuery.initializationResult(),
      INIT_TIMEOUT_MS,
      `${launchOptions?.profileLabel ?? "Claude"} Agent SDK catalog initialization timed out. Check Claude authentication and network connectivity.`,
      catalogTimeout,
    );
    return {
      queue,
      sdkQuery,
      speedAvailability: readClaudeSpeedAvailability(initialization),
    };
  } catch (error) {
    queue.close();
    sdkQuery.close();
    throw formatClaudeCatalogError(error, launchOptions);
  }
};

const closeClaudeCatalogSession = ({ queue, sdkQuery }: ClaudeCatalogSession): void => {
  queue.close();
  sdkQuery.close();
};

/** The startup wait of Claude for MCP servers, and the time that its answer can need after it. */
const MCP_STARTUP_WAIT_MS = 5_000;
const MCP_STARTUP_ANSWER_MS = 3_000;
const MCP_STARTUP_NOT_CONFIRMED =
  "Claude did not confirm that its MCP servers started, so MCP prompts can be missing. Remove CLAUDE_CODE_MCP_STARTUP_WAIT_MS from the Claude settings if it is set, or update OpenDucktor.";

/**
 * Claude ends the first turn after its MCP servers connected or failed, or after the startup wait.
 * A message with `shouldQuery: false` makes a turn without a model request.
 * https://code.claude.com/docs/en/agent-sdk/mcp#connection-timing
 *
 * Two parts are not documented: this turn ends with a `result`, and the prompts of a server come in
 * `commands_changed` before it. Returns false when no `result` comes in time.
 */
const waitForClaudeMcpServers = async ({
  queue,
  sdkQuery,
}: ClaudeCatalogSession): Promise<boolean> => {
  queue.push({
    type: "user",
    shouldQuery: false,
    message: { role: "user", content: "Wait for the MCP servers." },
    parent_tool_use_id: null,
  });
  const readResult = async (): Promise<true> => {
    while (true) {
      const next = await sdkQuery.next();
      if (next.done)
        throw new Error("Claude ended before its MCP servers started. Retry the read.");
      if (next.value.type === "result") return true;
    }
  };
  const result = readResult();
  let timeout: ReturnType<typeof setTimeout> | undefined;
  const limit = new Promise<false>((resolve) => {
    timeout = setTimeout(() => resolve(false), MCP_STARTUP_WAIT_MS + MCP_STARTUP_ANSWER_MS);
  });
  try {
    return await Promise.race([result, limit]);
  } finally {
    clearTimeout(timeout);
    // After the limit, the closed session ends this read.
    void result.catch(() => {});
  }
};

const readClaudeModelSurface = ({ sdkQuery, speedAvailability }: ClaudeCatalogSession) =>
  readCatalogSurface(async () =>
    toClaudeModelCatalog(await sdkQuery.supportedModels(), speedAvailability),
  );

const readClaudeCatalogSurfaces = async (
  session: ClaudeCatalogSession,
): Promise<AgentRuntimeCatalogRead> => {
  const { sdkQuery } = session;
  let commands: Promise<SlashCommand[]> | undefined;
  const readCommands = (): Promise<SlashCommand[]> => {
    commands ??= sdkQuery.supportedCommands();
    return commands;
  };
  const [models, slashCommands, skills, subagents] = await Promise.all([
    readClaudeModelSurface(session),
    readCatalogSurface(async () => toClaudeSlashCommandCatalog(await readCommands())),
    readCatalogSurface(async () => toClaudeSkillCatalog(await readCommands())),
    readCatalogSurface(async () => toClaudeSubagentCatalog(await sdkQuery.supportedAgents())),
  ]);
  return {
    runtime: CLAUDE_RUNTIME_DESCRIPTOR,
    models,
    slashCommands,
    skills,
    subagents,
  };
};

const CLAUDE_DEFAULT_MODEL_ALIAS = "default";

const toClaudeModelCatalog = (
  models: ModelInfo[],
  speedAvailability: AgentSpeedAvailability | undefined,
): AgentModelCatalog => {
  const rowsByModelId = new Map<string, [ModelInfo, ...ModelInfo[]]>();
  let defaultModelId: string | undefined;
  for (const row of models) {
    const modelId = readClaudeModelId(row);
    if (row.value === CLAUDE_DEFAULT_MODEL_ALIAS) defaultModelId = modelId;
    const listed = rowsByModelId.get(modelId);
    rowsByModelId.set(modelId, listed ? [...listed, row] : [row]);
  }
  const descriptors = [...rowsByModelId].map(([modelId, rows]) => {
    const namedRow = rows.find((row) => row.value !== CLAUDE_DEFAULT_MODEL_ALIAS) ?? rows[0];
    const aliases = rows.map((row) => row.value).filter((value) => value !== modelId);
    return toClaudeModelDescriptor(namedRow, aliases);
  });
  const catalogDefaultModelId = defaultModelId ?? descriptors[0]?.modelId;
  return {
    runtime: CLAUDE_RUNTIME_DESCRIPTOR,
    speedAvailability,
    models: descriptors,
    defaultModelsByProvider: catalogDefaultModelId ? { claude: catalogDefaultModelId } : {},
    profiles: [],
  };
};

const readClaudeModelId = (model: ModelInfo): string => {
  if (!model.resolvedModel)
    throw new Error(
      `Claude did not report the model ID of '${model.value}'. Update Claude Code, then refresh the model catalog.`,
    );
  return model.resolvedModel;
};

export const toClaudeModelDescriptor = (
  model: ModelInfo,
  aliases: string[] = [],
): AgentModelDescriptor => {
  const modelId = readClaudeModelId(model);
  const descriptor: AgentModelDescriptor = {
    id: modelId,
    providerId: "claude",
    providerName: "Claude",
    modelId,
    modelName: model.displayName,
    variants: [...(model.supportedEffortLevels ?? [])],
    liveSessionUpdates: { profile: false },
    attachmentSupport: {
      image: true,
      audio: false,
      video: false,
      pdf: true,
      mimeTypes: {
        image: ["image/jpeg", "image/png", "image/gif", "image/webp"],
        pdf: ["application/pdf"],
      },
    },
  };
  if (aliases.length > 0) descriptor.aliases = aliases;
  // Claude omits this flag for models without fast mode.
  if (model.supportsFastMode === true) descriptor.speedLevels = [CLAUDE_FAST_SPEED_LEVEL];
  return descriptor;
};
