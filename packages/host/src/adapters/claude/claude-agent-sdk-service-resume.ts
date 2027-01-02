import type { ResumeAgentSessionInput, RuntimeSessionScope } from "@openducktor/core";
import { Effect } from "effect";
import {
  reopenedClaudeSessionLaunch,
  resumedClaudeSessionLaunch,
} from "./claude-agent-sdk-session-policy";
import { fromPromise } from "./claude-agent-sdk-utils";
import { findClaudeRootTranscript } from "./claude-transcript-reader";

/**
 * The launch of a saved session without a process. Claude saves a session at its first message, so
 * a session that took none starts again. `hasNoMessages` stays only in the input of that launch.
 */
export const prepareClaudeResume = (
  input: ResumeAgentSessionInput,
  scope: RuntimeSessionScope,
  environment: NodeJS.ProcessEnv,
) => {
  const { externalSessionId } = input;
  const resume = {
    input: { ...input, hasNoMessages: undefined },
    launch: resumedClaudeSessionLaunch(scope, externalSessionId),
  };
  if (!input.hasNoMessages) return Effect.succeed(resume);
  return fromPromise("claudeRuntime.findTranscript", () =>
    findClaudeRootTranscript(environment, externalSessionId),
  ).pipe(
    Effect.map((transcript) =>
      transcript === null
        ? { input, launch: reopenedClaudeSessionLaunch(scope, externalSessionId) }
        : resume,
    ),
  );
};
