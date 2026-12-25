import {
  defaultRuntimeProfileId,
  type AgentJsonGenerationInput,
  type AgentTextGenerationInput,
} from "@openducktor/contracts";
import { Effect } from "effect";
import { withModelAvailability } from "@openducktor/core";
import { toCatalogResponse } from "./agent-runtime-catalog-response";
import { toHostOperationError } from "../../effect/host-errors";
import { validateCatalogChoice, type ReadModelPreferences } from "./runtime-model-selection";
import type { AgentSessionLiveAdapterRegistryPort } from "../../ports/agent-session-live-adapter-port";
import type {
  AgentTextGenerationFolder,
  AgentTextGenerationPort,
} from "../../ports/agent-text-generation-port";
import type { RuntimeReadyOptions, RuntimeRegistryPort } from "../../ports/runtime-registry-port";

/** Runs a text generation on the ready runtime profile of the selected model. */
export const createAgentTextGenerationService = ({
  runtimeRegistry,
  adapterRegistry,
  readModelPreferences,
}: {
  readModelPreferences: ReadModelPreferences;
  runtimeRegistry: Pick<RuntimeRegistryPort, "requireReady">;
  adapterRegistry: Pick<AgentSessionLiveAdapterRegistryPort, "resolveForScope">;
}): AgentTextGenerationPort => {
  const adapterFor = (
    input: AgentTextGenerationInput & AgentTextGenerationFolder,
    options?: RuntimeReadyOptions,
  ) =>
    Effect.gen(function* () {
      const { runtimeKind } = input.model;
      const runtimeProfileId = input.model.runtimeProfileId ?? defaultRuntimeProfileId(runtimeKind);
      const profile = yield* readModelPreferences(runtimeKind, runtimeProfileId);
      const runtime = yield* runtimeRegistry.requireReady(runtimeProfileId, options);
      const scope = {
        runnerId: input.runnerId,
        workspaceId: input.workspaceId,
        runtimeKind,
        runtimeProfileId,
      };
      const adapter = yield* adapterRegistry.resolveForScope(scope);
      if (profile.disabledModels?.length) {
        const native = yield* adapter.queries
          .loadRuntimeCatalog({
            ...scope,
            workingDirectory: input.repoPath,
          })
          .pipe(Effect.mapError((cause) => toHostOperationError(cause, "generation.checkModel")));
        const { models } = withModelAvailability(
          toCatalogResponse(native, runtime),
          profile.disabledModels,
          profile.name,
        );
        yield* validateCatalogChoice(runtimeKind, profile, input.model, models);
      }
      return adapter;
    });
  return {
    generate: (input) =>
      adapterFor(input, { waitForFirstStart: true }).pipe(
        Effect.flatMap((adapter) => adapter.textGeneration.generate(input)),
      ),
    // A session start asks for its names here while it holds the task gate, so this does not wait.
    generateJson: <Answer>(input: AgentJsonGenerationInput<Answer> & AgentTextGenerationFolder) =>
      adapterFor(input).pipe(
        Effect.flatMap((adapter) => adapter.textGeneration.generateJson(input)),
      ),
  };
};
