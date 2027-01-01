import { Effect } from "effect";
import { createModelSettingsService } from "../../../application/models/model-settings-service";
import {
  type ReadDisabledModels,
  createServerGenerationCheck,
  readServerModelPreferences,
  type ServerModelChoices,
  withServerModelChoices,
} from "../../../application/runtimes/runtime-model-selection";
import type { AgentTextGenerationPort } from "../../../ports/agent-text-generation-port";
import { selectedRunnerId } from "../../../ports/runner-registry-port";

type TextGeneration = Pick<AgentTextGenerationPort, "generateJson">;
type ServiceInput = Parameters<typeof createModelSettingsService>[0];

/** The model settings of the server, and the runtime reads that apply them to the selected runner. */
export const createNodeModelSettings = (
  ports: {
    modelSettingsStore: ServiceInput["store"];
    peers: { notify: ServiceInput["notify"] };
  },
  runnerPorts: {
    runtimeProfiles: Parameters<typeof readServerModelPreferences>[0];
    runtimeHost: { textGeneration: TextGeneration };
    runtimes: { queryReads: Parameters<typeof withServerModelChoices>[0] };
  },
  eventBus: { publish: ServiceInput["publish"] },
) => {
  const modelSettings = createModelSettingsService({
    store: ports.modelSettingsStore,
    publish: (event) => eventBus.publish(event),
    notify: ports.peers.notify,
  });
  const readDisabledModels: ReadDisabledModels = (kind) =>
    Effect.flatMap(selectedRunnerId, (runnerId) =>
      modelSettings.readDisabledModels(runnerId, kind),
    );
  const readModelPreferences = readServerModelPreferences(
    runnerPorts.runtimeProfiles,
    readDisabledModels,
  );
  const queryReads = withServerModelChoices(runnerPorts.runtimes.queryReads, readDisabledModels);
  const checkGeneration = createServerGenerationCheck({
    readModelPreferences,
    queries: queryReads,
  });
  const textGeneration: TextGeneration = {
    generateJson: (input) =>
      checkGeneration(input, Effect.succeed(input.repoPath)).pipe(
        Effect.andThen(runnerPorts.runtimeHost.textGeneration.generateJson(input)),
      ),
  };
  const serverModelChoices: ServerModelChoices = { readDisabledModels, checkGeneration };
  return { modelSettings, readModelPreferences, queryReads, textGeneration, serverModelChoices };
};
