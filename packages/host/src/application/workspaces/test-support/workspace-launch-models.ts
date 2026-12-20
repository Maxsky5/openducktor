import type { AgentSessionModelSettings } from "@openducktor/contracts";
import { Effect } from "effect";
import type { LaunchModelDependencies } from "../../runtimes/runtime-model-selection";

export const workspaceLaunchModels = (
  disabled?: AgentSessionModelSettings,
): LaunchModelDependencies => ({
  readModelPreferences: (_, id) =>
    Effect.succeed({
      name: id,
      disabledModels: disabled
        ? [{ providerId: disabled.providerId, modelIds: [disabled.modelId] }]
        : [],
    }),
  queries: {
    loadRuntimeCatalog: () =>
      disabled
        ? Effect.succeed({
            models: {
              status: "available",
              catalog: {
                defaultModelsByProvider: {},
                models: [],
                disabledEntries: [
                  {
                    ...disabled,
                    id: disabled.modelId,
                    providerName: "Provider",
                    modelName: "Model",
                    variants: [],
                  },
                ],
              },
            },
          })
        : Effect.die("Launching without exclusions must not load a catalog."),
  },
});
