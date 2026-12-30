import {
  modelTargetSchema,
  followUpGuidance,
  SUBAGENT_RUNNING_NEXT,
  SUBAGENT_TIMEOUT_NEXT,
} from "@openducktor/contracts";
import type { DelegationSimulation } from "@openducktor/host/evaluation";
import {
  matchesSubagentProfile,
  rankSubagentModels,
  exactModelProblem,
  missingEffortProblem,
  subagentModelSelection,
} from "@openducktor/core";
import { catalog } from "./scenarios";

const profiles = Array.from(
  Map.groupBy(catalog, (model) => model.runtimeProfileId),
  ([id, models]) => ({
    profile: {
      id,
      enabled: true,
      runtimeKind: models[0]!.runtimeKind,
      name: models[0]!.profileName,
    },
    entries: models.map(({ modelId, modelName, providerId, efforts }) => ({
      id: modelId,
      modelId,
      modelName,
      providerId,
      providerName: providerId,
      variants: efforts,
    })),
  }),
);

export function createSimulation(): DelegationSimulation {
  const ids = new Set<string>();
  return {
    search(search) {
      if (search.cursor) throw new Error("The scenario catalog has one page.");
      const scope = profiles.filter(({ profile }) => matchesSubagentProfile(profile, search));
      return { ...rankSubagentModels("fixture", scope, search, null, new Set()), remaining: 0 };
    },
    send: () => ({ sendId: "sent", delivery: "started", note: followUpGuidance("started") }),
    launch({ model, mode, clientRequestId, title }) {
      const identity = modelTargetSchema.strip().parse(model);
      const selected = { ...model, ...identity };
      const source = profiles.find(
        ({ profile }) =>
          profile.id === identity.runtimeProfileId && profile.runtimeKind === identity.runtimeKind,
      );
      if (!source) throw new Error("Expected the exact model and runtime profile.");
      const selection = subagentModelSelection(identity, model);
      const models = { models: source.entries, defaultModelsByProvider: {} };
      const problem =
        missingEffortProblem(models, selection) ??
        exactModelProblem(source.profile, models, selection);
      if (problem) throw new Error(problem);
      if (ids.has(clientRequestId)) throw new Error("Duplicate clientRequestId.");
      ids.add(clientRequestId);
      const key = { subagentId: "worker-" + ids.size, runId: "run-" + ids.size };
      if (mode === "wait")
        return {
          returned: "timeout",
          next: SUBAGENT_TIMEOUT_NEXT,
          run: {
            ...key,
            model: selected,
            title,
            startedAt: "2026-01-01T00:00:00Z",
            status: "active",
            waitingFor: [],
            pendingInput: [],
            questions: [],
          },
        };
      return {
        ...key,
        returned: "started",
        status: "starting",
        next: SUBAGENT_RUNNING_NEXT,
      };
    },
  };
}
