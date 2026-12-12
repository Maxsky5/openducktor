import { resolveClaudePolicy, type ClaudePolicyFields } from "@openducktor/contracts";
import { Effect } from "effect";
import { toHostOperationError, type HostOperationErrorAggregate } from "../../effect/host-errors";
import type { AgentRuntimesReaderPort } from "../../ports/agent-runtimes-reader-port";

export type ClaudeLaunchPolicyPort = {
  resolve(input: {
    role: string | null;
  }): Effect.Effect<ClaudePolicyFields, HostOperationErrorAggregate>;
};

export const createClaudeLaunchPolicy = (
  settings: AgentRuntimesReaderPort,
): ClaudeLaunchPolicyPort => ({
  resolve: (input) =>
    Effect.gen(function* () {
      const agentRuntimes = yield* settings.readAgentRuntimes();
      return resolveClaudePolicy(agentRuntimes.claude, input.role).settings;
    }).pipe(Effect.mapError((cause) => toHostOperationError(cause, "claudePolicy.resolve"))),
});
