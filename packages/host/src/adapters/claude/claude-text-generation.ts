import {
  query,
  type Options,
  type Query,
  type SDKMessage,
  type SDKResultSuccess,
} from "@anthropic-ai/claude-agent-sdk";
import {
  agentJsonAnswerMismatch,
  agentJsonOutputSchema,
  type AgentJsonGenerationInput,
  type AgentJsonOutputSchema,
  type AgentTextGenerationInput,
} from "@openducktor/contracts";
import { Effect } from "effect";
import { redactError } from "../../domain/runtimes/secret-redaction";
import { toHostOperationError } from "../../effect/host-errors";
import type {
  AgentTextGenerationFolder,
  AgentTextGenerationPort,
} from "../../ports/agent-text-generation-port";
import { buildClaudeAgentSdkBaseOptions } from "./claude-agent-sdk-options";
import { formatClaudeAuthErrorMessage } from "./claude-auth-error";
import { toClaudeEffort } from "./claude-effort";

export type ClaudeTextQueryFactory = (input: {
  prompt: string;
  options: Options;
}) => Pick<Query, "close"> & AsyncIterable<SDKMessage>;

type ClaudeTextRuntime = {
  claudeExecutablePath: string;
  processEnv?: NodeJS.ProcessEnv | undefined;
  profileArguments?: readonly string[] | undefined;
  redact?: ((text: string) => string) | undefined;
  profileLabel?: string | undefined;
  loginFolder?: string | null | undefined;
  createQuery?: ClaudeTextQueryFactory;
};

/**
 * The result of one Claude answer with no tools, no MCP servers, no hooks, and no saved session.
 * It loads the settings files as sessions do, so it uses the same provider and authentication
 * setup. The instructions replace the Claude Code system prompt. With `outputSchema`, Claude
 * constrains the answer to it and returns the value as `structured_output`.
 */
const answerClaude = async (
  input: AgentTextGenerationInput & AgentTextGenerationFolder,
  outputSchema: AgentJsonOutputSchema | null,
  {
    claudeExecutablePath,
    processEnv,
    profileArguments,
    redact,
    profileLabel = "Claude",
    loginFolder = null,
    createQuery = query,
  }: ClaudeTextRuntime,
  signal: AbortSignal,
): Promise<SDKResultSuccess> => {
  const abortController = new AbortController();
  signal.addEventListener("abort", () => abortController.abort(), { once: true });
  const options: Options = {
    ...buildClaudeAgentSdkBaseOptions({
      claudeExecutablePath,
      cwd: input.repoPath,
      processEnv,
      profileArguments,
      redact,
    }),
    abortController,
    model: input.model.modelId,
    systemPrompt: input.instructions,
    tools: [],
    skills: [],
    mcpServers: {},
    strictMcpConfig: true,
    settings: { disableAllHooks: true },
    persistSession: false,
    maxTurns: 1,
  };
  if (input.model.variant !== undefined) options.effort = toClaudeEffort(input.model.variant);
  if (outputSchema !== null) options.outputFormat = { type: "json_schema", schema: outputSchema };
  const answer = createQuery({ prompt: input.prompt, options });
  let authFailed = false;
  try {
    for await (const message of answer) {
      if (message.type === "assistant" && message.error === "authentication_failed") {
        authFailed = true;
      }
      if (message.type !== "result") continue;
      if (message.subtype === "success" && !message.is_error) return message;
      const rawReason = message.subtype === "success" ? message.result : message.errors.join(" ");
      const reason = redact ? redact(rawReason) : rawReason;
      if (authFailed) {
        throw new Error(formatClaudeAuthErrorMessage(profileLabel, loginFolder, reason));
      }
      throw new Error(`${profileLabel} did not generate the answer: ${reason || message.subtype}`);
    }
  } finally {
    answer.close();
  }
  if (authFailed) {
    throw new Error(formatClaudeAuthErrorMessage(profileLabel, loginFolder));
  }
  throw new Error(`${profileLabel} ended without an answer. Generate it again.`);
};

/** The final text of one Claude answer. */
export const generateClaudeText = async (
  input: AgentTextGenerationInput & AgentTextGenerationFolder,
  runtime: ClaudeTextRuntime,
  signal: AbortSignal,
): Promise<string> => (await answerClaude(input, null, runtime, signal)).result;

/** One Claude answer of `answerSchema`, which Claude constrains to its JSON Schema. */
export const generateClaudeJson = async <Answer>(
  input: AgentJsonGenerationInput<Answer> & AgentTextGenerationFolder,
  runtime: ClaudeTextRuntime,
  signal: AbortSignal,
): Promise<Answer> => {
  const result = await answerClaude(
    input,
    agentJsonOutputSchema(input.answerSchema),
    runtime,
    signal,
  );
  if (result.structured_output === undefined)
    throw new Error(
      "Claude returned no structured answer for the output schema. Generate it again.",
    );
  const answer = input.answerSchema.safeParse(result.structured_output);
  if (!answer.success) throw agentJsonAnswerMismatch("Claude", answer.error);
  return answer.data;
};

export const createClaudeTextGeneration = (runtime: ClaudeTextRuntime): AgentTextGenerationPort => {
  const toRedactedOperationError = (cause: unknown, operation: string) =>
    toHostOperationError(runtime.redact ? redactError(cause, runtime.redact) : cause, operation);
  return {
    generate: (input) =>
      Effect.tryPromise({
        try: (signal) => generateClaudeText(input, runtime, signal),
        catch: (cause) => toRedactedOperationError(cause, "claudeRuntime.generateText"),
      }),
    generateJson: <Answer>(input: AgentJsonGenerationInput<Answer> & AgentTextGenerationFolder) =>
      Effect.tryPromise({
        try: (signal) => generateClaudeJson(input, runtime, signal),
        catch: (cause) => toRedactedOperationError(cause, "claudeRuntime.generateJson"),
      }),
  };
};
