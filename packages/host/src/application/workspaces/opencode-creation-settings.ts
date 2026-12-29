import type { RuntimeSessionScope, OpenCodeCreationSettings } from "@openducktor/contracts";
import { Effect } from "effect";
import { HostOperationError } from "../../effect/host-errors";
import type { OpenCodeCreationSettingsPort } from "../../ports/opencode-creation-settings-port";
import type { AgentRuntimesReaderPort } from "../../ports/agent-runtimes-reader-port";

export const createOpenCodeCreationSettings = (
  settings: AgentRuntimesReaderPort,
): OpenCodeCreationSettingsPort => ({
  resolve: (scope: RuntimeSessionScope) =>
    settings.readAgentRuntimes().pipe(
      Effect.mapError(
        (cause) =>
          new HostOperationError({
            operation: "opencode.creationSettings",
            message: `Cannot load permissions for a new or forked OpenCode session. Correct the saved OpenCode settings and retry. ${cause.message}`,
            cause,
          }),
      ),
      Effect.map((agentRuntimes): OpenCodeCreationSettings => {
        const opencode = agentRuntimes.opencode;
        return {
          defaults: opencode.defaults.rules,
          role: scope.kind === "workflow" ? (opencode.roleOverrides[scope.role]?.rules ?? []) : [],
        };
      }),
    ),
});
