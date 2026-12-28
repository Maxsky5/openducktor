import type { Options, Query, SDKUserMessage } from "@anthropic-ai/claude-agent-sdk";
import type { AgentSessionContextUsage } from "@openducktor/contracts";
import { readClaudeContextUsageFromQuery } from "./claude-agent-sdk-context-usage";
import { buildClaudeAgentSdkBaseOptions } from "./claude-agent-sdk-options";
import { AsyncInputQueue } from "./claude-agent-sdk-queue";
import { INIT_TIMEOUT_MS } from "./claude-agent-sdk-utils";
import { withTimeout } from "../../infrastructure/with-timeout";

export type ClaudeContextUsageQueryFactory = (input: {
  prompt: AsyncIterable<SDKUserMessage>;
  options: Options;
}) => Pick<Query, "close" | "getContextUsage" | "initializationResult">;

export const loadClaudeDetachedSessionContextUsage = async (input: {
  claudeExecutablePath: string;
  createQuery: ClaudeContextUsageQueryFactory;
  externalSessionId: string;
  processEnv?: NodeJS.ProcessEnv | undefined;
  profileArguments?: readonly string[] | undefined;
  redact?: ((text: string) => string) | undefined;
  workingDirectory: string;
}): Promise<AgentSessionContextUsage | null> => {
  const queue = new AsyncInputQueue<SDKUserMessage>();
  let sdkQuery: ReturnType<ClaudeContextUsageQueryFactory> | undefined;
  try {
    sdkQuery = input.createQuery({
      prompt: queue,
      options: {
        ...buildClaudeAgentSdkBaseOptions({
          claudeExecutablePath: input.claudeExecutablePath,
          cwd: input.workingDirectory,
          processEnv: input.processEnv,
          profileArguments: input.profileArguments,
          redact: input.redact,
        }),
        resume: input.externalSessionId,
        // A read must not write the transcript. A write moves the native modified time that
        // the session list uses as the latest activity time.
        persistSession: false,
      },
    });
    await withTimeout(
      sdkQuery.initializationResult(),
      INIT_TIMEOUT_MS,
      "Claude Agent SDK session initialization timed out while loading context usage.",
    );
    const usage = await readClaudeContextUsageFromQuery(sdkQuery);
    return usage ? { totalTokens: usage.usedTokens, contextWindow: usage.maxTokens } : null;
  } finally {
    queue.close();
    sdkQuery?.close();
  }
};
