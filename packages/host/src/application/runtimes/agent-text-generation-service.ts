import {
  defaultRuntimeProfileId,
  type AgentJsonGenerationInput,
  type AgentTextGenerationInput,
} from "@openducktor/contracts";
import { Effect } from "effect";
import type { AgentSessionLiveAdapterRegistryPort } from "../../ports/agent-session-live-adapter-port";
import type {
  AgentTextGenerationFolder,
  AgentTextGenerationPort,
} from "../../ports/agent-text-generation-port";
import type { RuntimeRegistryPort } from "../../ports/runtime-registry-port";

/** Runs a text generation on the ready runtime profile of the selected model. */
export const createAgentTextGenerationService = ({
  runtimeRegistry,
  adapterRegistry,
}: {
  runtimeRegistry: Pick<RuntimeRegistryPort, "requireReady">;
  adapterRegistry: Pick<AgentSessionLiveAdapterRegistryPort, "resolveForScope">;
}): AgentTextGenerationPort => {
  const adapterFor = (input: AgentTextGenerationInput) =>
    Effect.gen(function* () {
      const { runtimeKind } = input.model;
      const runtimeProfileId = input.model.runtimeProfileId ?? defaultRuntimeProfileId(runtimeKind);
      yield* runtimeRegistry.requireReady(runtimeProfileId);
      return yield* adapterRegistry.resolveForScope({
        runnerId: input.runnerId,
        workspaceId: input.workspaceId,
        runtimeKind,
        runtimeProfileId,
      });
    });
  return {
    generate: (input) =>
      adapterFor(input).pipe(Effect.flatMap((adapter) => adapter.textGeneration.generate(input))),
    generateJson: <Answer>(input: AgentJsonGenerationInput<Answer> & AgentTextGenerationFolder) =>
      adapterFor(input).pipe(
        Effect.flatMap((adapter) => adapter.textGeneration.generateJson(input)),
      ),
  };
};
