import {
  RUNTIME_DESCRIPTORS_BY_KIND,
  persistedGlobalConfigV4Schema,
  knownRuntimeKindValues,
  type PersistedGlobalConfigV2,
} from "@openducktor/contracts";
import { Effect } from "effect";
import {
  createDefaultGlobalConfig,
  type LegacyGlobalConfig,
  upgradePersistedGlobalConfigV2,
} from "../../config/global-config";
import { parseConfig } from "../../config/parse-config";
import type { HostValidationError } from "../../effect/host-errors";
import type { ToolDiscoveryPort } from "../../ports/tool-discovery-port";

export type RuntimeConfigInitializer = (
  legacyConfig: PersistedGlobalConfigV2 | null,
) => Effect.Effect<LegacyGlobalConfig, HostValidationError>;

export const createRuntimeConfigInitializer =
  (toolDiscovery: ToolDiscoveryPort): RuntimeConfigInitializer =>
  (legacyConfig) =>
    Effect.gen(function* () {
      const discoveredPaths = yield* Effect.forEach(
        knownRuntimeKindValues,
        (kind) =>
          toolDiscovery.discoverTool(kind).pipe(
            Effect.map((resolved) => [kind, resolved.path] as const),
            Effect.catchTag("HostDependencyError", () => Effect.succeed([kind, ""] as const)),
          ),
        { concurrency: 3 },
      );
      const executablePaths = Object.fromEntries(discoveredPaths);

      if (legacyConfig) {
        return upgradePersistedGlobalConfigV2(legacyConfig, executablePaths);
      }

      const config = createDefaultGlobalConfig();
      const agentRuntimes = Object.fromEntries(
        knownRuntimeKindValues.map((kind) => {
          const executablePath = executablePaths[kind] ?? "";
          return [
            kind,
            {
              ...config.agentRuntimes[kind],
              enabled:
                executablePath.length > 0 && RUNTIME_DESCRIPTORS_BY_KIND[kind].enableOnDiscovery,
              executablePath,
            },
          ];
        }),
      );
      const payload = { ...config, agentRuntimes };
      return yield* parseConfig(persistedGlobalConfigV4Schema, payload);
    });
