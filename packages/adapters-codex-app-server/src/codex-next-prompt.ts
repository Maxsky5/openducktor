import { compareRuntimeVersion } from "@openducktor/core";
import type { CodexAppServerClient } from "./types";

/** Codex adds `thread/sample` in this version. */
const CODEX_THREAD_SAMPLE_MINIMUM_VERSION = "0.165.0";

/**
 * The instruction of the sample that predicts the next prompt of the user. The wording comes from
 * T3 Code (MIT), where evals tuned it. A longer, multi-line instruction made the model refuse or
 * try a tool call more often in live checks.
 */
export const CODEX_NEXT_PROMPT_INSTRUCTION =
  "Predict the human user's next message in their own words, under 20 words. Never mimic automatic notifications. If there's no clear follow-up, reply with nothing. Output only the message. Do not use tools.";

/**
 * Asks Codex for the next prompt of the user after `expectedTurnId`, the latest finished turn of
 * the thread. Codex samples an ephemeral fork, so the thread history does not change. Below the
 * minimum version it sends no request. With an unknown version it sends the request, and a
 * refusal fails the call.
 */
export const predictCodexNextPrompt = async ({
  client,
  threadId,
  expectedTurnId,
  runtimeVersion,
}: {
  client: Pick<CodexAppServerClient, "threadSample">;
  threadId: string;
  expectedTurnId: string;
  runtimeVersion: string | null;
}): Promise<string | null> => {
  const comparison = compareRuntimeVersion(runtimeVersion, CODEX_THREAD_SAMPLE_MINIMUM_VERSION);
  if (comparison !== null && !comparison.supported) return null;
  const { text } = await client.threadSample({
    threadId,
    expectedTurnId,
    prompt: CODEX_NEXT_PROMPT_INSTRUCTION,
    effort: "low",
  });
  // The host trims and filters the text, as it does for every runtime.
  return text;
};
