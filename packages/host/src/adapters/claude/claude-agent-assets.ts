import { spawn } from "node:child_process";
import {
  query as createQuery,
  type McpServerStatus,
  type Options,
  type SDKControlGetContextUsageResponse,
  type SDKUserMessage,
} from "@anthropic-ai/claude-agent-sdk";
import { Effect } from "effect";
import {
  errorMessage,
  HostOperationError,
  type HostOperationErrorAggregate,
  toHostOperationError,
} from "../../effect/host-errors";
import { buildClaudeAgentSdkBaseOptions } from "./claude-agent-sdk-options";
import { AsyncInputQueue } from "./claude-agent-sdk-queue";
import { INIT_TIMEOUT_MS } from "./claude-agent-sdk-utils";
import { withTimeout } from "../../infrastructure/with-timeout";

export type ClaudeAssetRuntime = {
  readonly claudeExecutablePath: string;
  readonly processEnv: NodeJS.ProcessEnv;
};

export type ClaudeAssetQuery = {
  close(): void;
  initializationResult(): Promise<object>;
  getContextUsage(options: {
    detail: "summary";
  }): Promise<Pick<SDKControlGetContextUsageResponse, "agents" | "skills">>;
  mcpServerStatus(): Promise<McpServerStatus[]>;
};

export type ClaudeAssetQueryFactory = (input: {
  prompt: AsyncIterable<SDKUserMessage>;
  options: Options;
}) => ClaudeAssetQuery;

export type ClaudeNativeAssets = {
  readonly skills: NonNullable<SDKControlGetContextUsageResponse["skills"]>["skillFrontmatter"];
  readonly agents: SDKControlGetContextUsageResponse["agents"];
  readonly mcpServers: McpServerStatus[];
};

const withClaudeQuery = <A>(
  runtime: ClaudeAssetRuntime,
  cwd: string,
  blockingMcp: boolean,
  read: (query: ClaudeAssetQuery) => Promise<A>,
  factory: ClaudeAssetQueryFactory,
  operation: string,
) =>
  Effect.tryPromise({
    try: async (signal) => {
      const queue = new AsyncInputQueue<SDKUserMessage>();
      const abortController = new AbortController();
      const processEnv = blockingMcp
        ? {
            ...runtime.processEnv,
            MCP_CONNECTION_NONBLOCKING: "0",
            MCP_CONNECT_TIMEOUT_MS: "10000",
          }
        : runtime.processEnv;
      const query = factory({
        prompt: queue,
        options: {
          ...buildClaudeAgentSdkBaseOptions({
            claudeExecutablePath: runtime.claudeExecutablePath,
            cwd,
            processEnv,
          }),
          persistSession: false,
          abortController,
          canUseTool: async () => ({
            behavior: "deny",
            message: "Tool execution is unavailable during an agent asset read.",
          }),
        },
      });
      const close = () => {
        abortController.abort();
        queue.close();
        query.close();
      };
      signal.addEventListener("abort", close, { once: true });
      try {
        await withTimeout(
          query.initializationResult(),
          INIT_TIMEOUT_MS,
          "Claude did not start for the agent asset read. Check Claude authentication and retry.",
        );
        return await read(query);
      } finally {
        signal.removeEventListener("abort", close);
        close();
      }
    },
    catch: (cause) => toHostOperationError(cause, operation),
  });

export const readClaudeNativeAssets = (
  runtime: ClaudeAssetRuntime,
  cwd: string,
  factory: ClaudeAssetQueryFactory = createQuery,
): Effect.Effect<ClaudeNativeAssets, HostOperationErrorAggregate> =>
  withClaudeQuery(
    runtime,
    cwd,
    false,
    async (query) => {
      const usage = await query.getContextUsage({ detail: "summary" });
      return {
        skills: usage.skills?.skillFrontmatter ?? [],
        agents: usage.agents,
        mcpServers: await query.mcpServerStatus(),
      };
    },
    factory,
    "claudeAssets.list",
  );

export const readClaudeMcpConnections = (
  runtime: ClaudeAssetRuntime,
  cwd: string,
  factory: ClaudeAssetQueryFactory = createQuery,
): Effect.Effect<McpServerStatus[], HostOperationErrorAggregate> =>
  withClaudeQuery(
    runtime,
    cwd,
    true,
    (query) => query.mcpServerStatus(),
    factory,
    "claudeAssets.mcpConnections",
  );

export type ClaudeCliRunner = (input: {
  args: string[];
  cwd: string;
}) => Effect.Effect<void, HostOperationError>;

export const createClaudeCliRunner =
  (runtime: ClaudeAssetRuntime): ClaudeCliRunner =>
  (input) => {
    const command = `claude ${input.args.slice(0, 2).join(" ")}`;
    return Effect.tryPromise({
      try: () =>
        new Promise<void>((resolve, reject) => {
          const child = spawn(runtime.claudeExecutablePath, input.args, {
            cwd: input.cwd,
            env: runtime.processEnv,
            stdio: "ignore",
          });
          child.once("error", reject);
          child.once("close", (code) =>
            code === 0 ? resolve() : reject(new Error(`exit code ${code}`)),
          );
        }),
      catch: (cause) =>
        new HostOperationError({
          operation: "claudeAssets.cli",
          message: `${command} failed (${errorMessage(cause)}). Run it in a terminal to see the reason.`,
        }),
    });
  };
