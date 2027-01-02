import {
  type AgentModelCatalog,
  type AgentModelFavorite,
  type RuntimeProfileSettings,
  type SubagentModelPage,
  type SubagentModelSearch,
  type SubagentProblem,
  SUBAGENT_MODEL_PAGE_BYTES,
  agentModelFavoriteKey,
  fitsModelToolResponse,
  modelRefKey,
  odtStructuredToolResult,
} from "@openducktor/contracts";
type Entry = SubagentModelPage["models"][number];
type ModelMatches = Pick<SubagentModelPage, "models" | "problem">;

const failedScopes = (failed: string[]): SubagentProblem | undefined => {
  if (!failed.length) return undefined;
  const correction = "Check the profile in Settings > Agent runtimes and repeat the search.";
  const problem = (scopes: string) => ({
    reason: `Could not load ${scopes}. Counts cover loaded catalogs only.`,
    correction,
  });
  const all = problem(failed.join(", "));
  // Reserve at least three quarters of a page for results, including the escaped text copy.
  const compact = (value: SubagentProblem) =>
    fitsModelToolResponse(odtStructuredToolResult(value), SUBAGENT_MODEL_PAGE_BYTES / 4);
  if (compact(all)) return all;
  const others = failed.length - 1;
  if (others) {
    const unit = others === 1 ? "profile" : "profiles";
    const first = problem(`${failed[0]} and ${others} other ${unit}`);
    if (compact(first)) return first;
  }
  const harnesses = new Set(failed.map((scope) => scope.split("/", 1)[0]));
  return problem(
    `${failed.length} ${failed.length === 1 ? "profile" : "profiles"} for ${[...harnesses].join(", ")}`,
  );
};

export const matchesSubagentProfile = (
  profile: Pick<RuntimeProfileSettings, "enabled" | "id" | "runtimeKind">,
  filter: SubagentModelSearch,
): boolean =>
  profile.enabled &&
  (!filter.runtimeKind || profile.runtimeKind === filter.runtimeKind) &&
  (!filter.runtimeProfileId || profile.id === filter.runtimeProfileId);

type ProfileCatalog = {
  profile: Pick<RuntimeProfileSettings, "id" | "runtimeKind" | "name">;
  entries: AgentModelCatalog["models"] | null;
};

export function rankSubagentModels(
  runnerId: string,
  catalogs: ProfileCatalog[],
  search: SubagentModelSearch,
  current: AgentModelFavorite | null,
  /** The `modelRefKey` of each favorite of the runner. */
  favoriteKeys: ReadonlySet<string>,
): ModelMatches {
  const query = search.query?.toLowerCase();
  const terms = query?.split(/\s+/) ?? [];
  const currentKey = current && agentModelFavoriteKey(current);
  const failed: string[] = [];
  const exactOrCurrent: Entry[] = [];
  const favorites: Entry[] = [];
  const others: Entry[] = [];
  let hasEnabledModels = false;
  for (const { profile, entries } of catalogs) {
    if (!entries) {
      failed.push(profile.runtimeKind + "/" + profile.id);
      continue;
    }
    for (const { modelId, modelName, providerId, variants } of entries) {
      if (search.providerId && providerId !== search.providerId) continue;
      hasEnabledModels = true;
      let group = others;
      if (query) {
        const id = modelId.toLowerCase();
        const name = modelName.toLowerCase();
        if (name === query || id === query) group = exactOrCurrent;
        else if (!terms.every((term) => name.includes(term) || id.includes(term))) continue;
      }
      const entry = {
        runtimeKind: profile.runtimeKind,
        runtimeProfileId: profile.id,
        profileName: profile.name,
        providerId,
        modelId,
        modelName,
        efforts: variants,
      };
      if (!query) {
        const key = agentModelFavoriteKey({ ...entry, runnerId });
        if (key === currentKey) group = exactOrCurrent;
        else if (favoriteKeys.has(modelRefKey(entry))) group = favorites;
      }
      group.push(entry);
    }
  }

  let problem = failedScopes(failed);
  if (!problem && !hasEnabledModels) {
    problem = {
      reason: "No enabled models are available in this scope.",
      correction:
        "Turn on a profile in Settings > Agent runtimes and models in Settings > Models, or change the search filters.",
    };
  }
  return { models: exactOrCurrent.concat(favorites, others), problem };
}
