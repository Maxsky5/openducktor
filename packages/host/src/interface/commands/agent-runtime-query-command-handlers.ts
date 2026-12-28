import {
  AGENT_RUNTIME_QUERY_COMMAND_CONTRACTS,
  type AgentRuntimeCatalog,
  type AgentRuntimePreviewModelsInput,
  type AgentTextGenerationInput,
  type SchemaCommandContract,
  type RepoRuntimeRef,
  runnerCommandEnvelopeSchema,
  runtimeKindSchema,
} from "@openducktor/contracts";
import { Effect } from "effect";
import { z } from "zod";
import { withHistoryTurnReads } from "../../application/runtimes/session-history-turn-reads";
import type { SubagentHistory } from "../../application/subagents/subagent-history";
import type { AgentRuntimeQueryPort } from "../../ports/agent-runtime-query-port";
import type { ClaudeToolCatalogPort } from "../../ports/claude-tool-catalog-port";
import type { HostError } from "../../effect/host-errors";
import { HostValidationError } from "../../effect/host-errors";
import {
  runtimeQueryError,
  type RuntimeQueryError,
  type RuntimeQueryIdentity,
} from "../../ports/runtime-query-error";
import type { HostCommandHandlerDefinitions } from "../router/host-command-router";
import type { HostCommandArgs } from "./command-inputs";
import { sliceSessionHistoryPageResult } from "../../application/runtimes/session-history-paging";
import {
  findSessionToolPart,
  withToolDetailsOnDemand,
} from "../../application/runtimes/session-history-tool-details";
import { withSubagentContentOnly } from "../../application/runtimes/session-history-subagent-content";

/** Reads the models of a runtime for a repository, before any runtime of that kind runs. */
export const createAgentRuntimePreviewModelsCommandHandlers = (
  previewModels: (
    input: AgentRuntimePreviewModelsInput,
  ) => Effect.Effect<AgentRuntimeCatalog, RuntimeQueryError>,
) =>
  ({
    agent_runtime_preview_models: createQueryHandler(
      AGENT_RUNTIME_QUERY_COMMAND_CONTRACTS.previewModels,
      previewModels,
      (input, result) => result.runtime?.kind === input.runtimeKind,
    ),
  }) satisfies HostCommandHandlerDefinitions;

/** Runs the text generation and the Claude tool catalog commands on the runner. */
export const createAgentRuntimeToolCommandHandlers = (
  claudeToolCatalog: ClaudeToolCatalogPort,
  /** Generates text in the checkout of the workspace of the input. */
  generateText: (input: AgentTextGenerationInput) => Effect.Effect<string, HostError>,
) =>
  ({
    agent_runtime_generate_text: (args) =>
      Effect.gen(function* () {
        const contract = AGENT_RUNTIME_QUERY_COMMAND_CONTRACTS.generateText;
        const input = yield* Effect.try({
          try: () => contract.inputSchema.parse(runnerCommandEnvelopeSchema.parse(args).input),
          catch: (cause) =>
            new HostValidationError({
              field: "input",
              message: "Select a model, and give instructions and a prompt for the text.",
              cause,
            }),
        });
        const text = yield* generateText(input);
        return yield* Effect.try({
          try: () => contract.responseSchema.parse({ text }),
          catch: (cause) =>
            new HostValidationError({
              field: "text",
              message:
                "The model returned no text. Generate the text again or select another model.",
              cause,
            }),
        });
      }),
    agent_runtime_claude_tool_catalog: (args) =>
      Effect.gen(function* () {
        const contract = AGENT_RUNTIME_QUERY_COMMAND_CONTRACTS.claudeToolCatalog;
        const input = yield* Effect.try({
          try: () => contract.inputSchema.parse(runnerCommandEnvelopeSchema.parse(args).input),
          catch: (cause) =>
            new HostValidationError({
              field: "input",
              message: "Select a ready Claude runtime and retry the tool catalog read.",
              cause,
            }),
        });
        const result = yield* claudeToolCatalog.load(input);
        return yield* Effect.try({
          try: () => contract.responseSchema.parse(result),
          catch: (cause) =>
            new HostValidationError({
              field: "claudeToolCatalog",
              message: "Claude returned invalid tool metadata. Update Claude Code and retry.",
              cause,
            }),
        });
      }),
  }) satisfies HostCommandHandlerDefinitions;

export const createAgentRuntimeQueryCommandHandlers = (
  service: AgentRuntimeQueryPort,
  projectSubagents: SubagentHistory["project"],
) =>
  ({
    agent_runtime_load_catalog: createQueryHandler(
      AGENT_RUNTIME_QUERY_COMMAND_CONTRACTS.loadCatalog,
      (input) => service.loadRuntimeCatalog(input),
      (input, result) => result.runtime === undefined || result.runtime.kind === input.runtimeKind,
    ),
    agent_runtime_search_files: createQueryHandler(
      AGENT_RUNTIME_QUERY_COMMAND_CONTRACTS.searchFiles,
      (input) => service.searchFiles(input),
    ),
    agent_runtime_load_session_history: createQueryHandler(
      AGENT_RUNTIME_QUERY_COMMAND_CONTRACTS.loadSessionHistory,
      ({ toolDetails, content, ...input }) =>
        Effect.gen(function* () {
          const history = yield* service.loadSessionHistory(input);
          const transcript = yield* projectSubagents(input, history).pipe(
            Effect.mapError((cause) =>
              runtimeQueryError(
                "loadSessionHistory",
                input,
                "runtime_unavailable",
                cause.message,
                cause,
              ),
            ),
          );
          if (content === "subagents") return withSubagentContentOnly(transcript);
          return toolDetails === "on_demand" ? withToolDetailsOnDemand(transcript) : transcript;
        }).pipe(withHistoryTurnReads),
    ),
    agent_runtime_load_session_history_page: createQueryHandler(
      AGENT_RUNTIME_QUERY_COMMAND_CONTRACTS.loadSessionHistoryPage,
      ({ includeSystemPrompt, beforeMessageId, limit, maxBytes, ...input }) => {
        const queryInput =
          includeSystemPrompt === false
            ? (({ systemPromptContext: _ignored, ...rest }) => rest)(input)
            : input;
        // Read full history without adapter `limit` so all runtimes support backward pagination.
        return Effect.gen(function* () {
          const history = yield* service.loadSessionHistory(queryInput);
          const transcript = yield* projectSubagents(queryInput, history).pipe(
            Effect.mapError((cause) =>
              runtimeQueryError(
                AGENT_RUNTIME_QUERY_COMMAND_CONTRACTS.loadSessionHistoryPage.command,
                input,
                "runtime_unavailable",
                cause.message,
                cause,
              ),
            ),
          );
          const sliced = sliceSessionHistoryPageResult(transcript, {
            beforeMessageId,
            limit,
            maxBytes,
            includeSystemPrompt,
          });
          if (sliced.kind === "page") return sliced.page;
          return yield* Effect.fail(
            runtimeQueryError(
              AGENT_RUNTIME_QUERY_COMMAND_CONTRACTS.loadSessionHistoryPage.command,
              input,
              "invalid_input",
              "The session history changed while loading earlier messages. Reload the session.",
            ),
          );
        }).pipe(withHistoryTurnReads);
      },
    ),
    agent_runtime_load_session_tool_part: createQueryHandler(
      AGENT_RUNTIME_QUERY_COMMAND_CONTRACTS.loadSessionToolPart,
      ({ partId, callId, ...input }) =>
        service.loadSessionHistory({ ...input, toolPart: { partId, callId } }).pipe(
          Effect.flatMap((history) => {
            const part = findSessionToolPart(history, { partId, callId });
            return part
              ? Effect.succeed(part)
              : Effect.fail(
                  runtimeQueryError(
                    AGENT_RUNTIME_QUERY_COMMAND_CONTRACTS.loadSessionToolPart.command,
                    input,
                    "invalid_input",
                    "The session history no longer has this tool call. Reload the session.",
                  ),
                );
          }),
        ),
    ),
    agent_runtime_load_session_todos: createQueryHandler(
      AGENT_RUNTIME_QUERY_COMMAND_CONTRACTS.loadSessionTodos,
      (input) => service.loadSessionTodos(input),
    ),
    agent_runtime_load_session_mcp_servers: createQueryHandler(
      AGENT_RUNTIME_QUERY_COMMAND_CONTRACTS.loadSessionMcpServers,
      (input) => service.loadSessionMcpServers(input),
    ),
    agent_runtime_load_session_diff: createQueryHandler(
      AGENT_RUNTIME_QUERY_COMMAND_CONTRACTS.loadSessionDiff,
      (input) => service.loadSessionDiff(input),
    ),
    agent_runtime_file_status: createQueryHandler(
      AGENT_RUNTIME_QUERY_COMMAND_CONTRACTS.fileStatus,
      (input) => service.loadFileStatus(input),
    ),
  }) satisfies HostCommandHandlerDefinitions;

const identitySchema = z.object({
  repoPath: z.string().optional().catch(undefined),
  runtimeKind: runtimeKindSchema.optional().catch(undefined),
  workingDirectory: z.string().optional().catch(undefined),
  externalSessionId: z.string().optional().catch(undefined),
});

const createQueryHandler =
  <Input extends Pick<RepoRuntimeRef, "runnerId" | "runtimeKind">, Result>(
    contract: SchemaCommandContract<Input, Result>,
    invoke: (input: Input) => Effect.Effect<Result, RuntimeQueryError>,
    validateIdentity?: (input: Input, result: Result) => boolean,
  ): ((args: HostCommandArgs) => Effect.Effect<Result, RuntimeQueryError>) =>
  (args) =>
    Effect.gen(function* () {
      const identityResult = identitySchema.safeParse(args?.input);
      const identity: RuntimeQueryIdentity = identityResult.success ? identityResult.data : {};
      const input = yield* Effect.try({
        try: () => contract.inputSchema.parse(runnerCommandEnvelopeSchema.parse(args).input),
        catch: (cause) =>
          runtimeQueryError(
            contract.command,
            identity,
            "invalid_input",
            "The runtime query input is invalid. Check its repository, runtime, directory, session, and policy fields.",
            cause,
          ),
      });
      const output = yield* invoke(input);
      const result = yield* Effect.try({
        try: () => contract.responseSchema.parse(output),
        catch: (cause) =>
          runtimeQueryError(
            contract.command,
            input,
            "invalid_runtime_response",
            "The runtime returned invalid query data. Check the host runtime logs and update the runtime.",
            cause,
          ),
      });
      if (validateIdentity && !validateIdentity(input, result)) {
        return yield* runtimeQueryError(
          contract.command,
          input,
          "invalid_runtime_response",
          "The runtime returned data for a different runtime or session. Reload the runtime data.",
        );
      }
      return result;
    });
