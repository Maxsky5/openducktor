import {
  type AgentModelCatalog,
  type AgentModelFavorite,
  type AgentSessionLiveRef,
  type RuntimeProfileSettings,
  type SubagentModelPage,
  type SubagentModelSearch,
  type SubagentProblem,
  SUBAGENT_MODEL_PAGE_BYTES,
  SUBAGENT_MODEL_PAGE_LIMIT,
  agentModelFavoriteKey,
  fitsModelToolResponse,
  odtStructuredToolResult,
} from "@openducktor/contracts";
import { Effect } from "effect";
import { HostValidationError } from "../../effect/host-errors";
import type { AgentRuntimeQueryPort } from "../../ports/agent-runtime-query-port";
import type { SettingsConfigPort } from "../../ports/settings-config-port";
import type { RuntimeProfileSettingsPort } from "../runtimes/runtime-profile-settings";

type ModelMatches = Pick<SubagentModelPage, "models" | "problem">;
type Entry = SubagentModelPage["models"][number];
type Digest = (bytes: Uint8Array) => string;
const encoder = new TextEncoder();
const encode = (value: (string | number | undefined | Entry[])[]): Uint8Array =>
  encoder.encode(JSON.stringify(value));
const fits = (value: SubagentModelPage): boolean =>
  fitsModelToolResponse(odtStructuredToolResult(value));

const settingsUnavailable = (): HostValidationError =>
  new HostValidationError({
    field: "model",
    message:
      "Cannot load the runner’s model choices. Check the profiles and favorites in Settings, then repeat the search.",
  });

const invalidCursor = (): HostValidationError =>
  new HostValidationError({
    field: "cursor",
    message:
      "This model page is invalid or the catalog changed. Repeat the search without a cursor.",
  });

function modelPage(
  { models, problem }: ModelMatches,
  search: SubagentModelSearch,
  caller: AgentSessionLiveRef,
  digest: Digest,
): Effect.Effect<SubagentModelPage, HostValidationError> {
  const { query, runtimeKind, runtimeProfileId, providerId, cursor } = search;
  const scope = digest(
    encode([
      caller.runnerId,
      caller.workspaceId,
      caller.runtimeKind,
      caller.runtimeProfileId,
      caller.workingDirectory,
      caller.externalSessionId,
      query,
      runtimeKind,
      runtimeProfileId,
      providerId,
      models,
    ]),
  );
  const cursorAt = (index: number) => index + "." + digest(encode([scope, index]));
  let start = 0;
  if (cursor !== undefined) {
    start = Number(cursor.split(".", 1)[0]);
    if (
      !Number.isSafeInteger(start) ||
      start < 1 ||
      start >= models.length ||
      cursor !== cursorAt(start)
    )
      return Effect.fail(invalidCursor());
  }
  const page = (entries: Entry[], end: number): SubagentModelPage => ({
    models: entries,
    remaining: models.length - end,
    ...(models.length > end && { nextCursor: cursorAt(end) }),
    ...(problem && { problem }),
  });
  const maxEnd = Math.min(start + SUBAGENT_MODEL_PAGE_LIMIT, models.length);
  for (let end = maxEnd; end > start; end--) {
    const candidate = page(models.slice(start, end), end);
    if (fits(candidate)) return Effect.succeed(candidate);
  }
  const empty = page([], Math.min(start + 1, models.length));
  if (start < models.length) {
    const reason =
      problem && fits({ ...empty, models: [models[start]!], problem: undefined })
        ? "The model and the catalog errors cannot fit in one response. Filter by profile."
        : "An exact model target is too large for the 4096-byte response.";
    empty.problem = {
      reason: [reason, problem?.reason].filter(Boolean).join(" "),
      correction: empty.remaining
        ? "Select it with @ in the composer or continue to the next page."
        : "Select it with @ in the composer.",
    };
  }
  if (fits(empty)) return Effect.succeed(empty);
  return Effect.fail(
    new HostValidationError({
      field: "model",
      message:
        "The model page metadata exceeds 4096 bytes. Filter by runtime and profile and repeat the search without a cursor.",
    }),
  );
}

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

const matchesProfile = (profile: RuntimeProfileSettings, filter: SubagentModelSearch): boolean =>
  profile.enabled &&
  (!filter.runtimeKind || profile.runtimeKind === filter.runtimeKind) &&
  (!filter.runtimeProfileId || profile.id === filter.runtimeProfileId);

type ProfileCatalog = {
  profile: RuntimeProfileSettings;
  entries: AgentModelCatalog["models"] | null;
};

function rankModels(
  runnerId: string,
  catalogs: ProfileCatalog[],
  search: SubagentModelSearch,
  current: AgentModelFavorite | null,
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
        ...(variants.length > 0 && { variants }),
      };
      if (!query) {
        const key = agentModelFavoriteKey({ ...entry, runnerId });
        if (key === currentKey) group = exactOrCurrent;
        else if (favoriteKeys.has(key)) group = favorites;
      }
      group.push(entry);
    }
  }

  let problem = failedScopes(failed);
  if (!problem && !hasEnabledModels) {
    problem = {
      reason: "No enabled models are available in this scope.",
      correction:
        "Enable a profile and models in Settings > Agent runtimes or change the search filters.",
    };
  }
  return { models: exactOrCurrent.concat(favorites, others), problem };
}

type ModelDiscovery = (
  caller: AgentSessionLiveRef,
  current: AgentModelFavorite | null,
  search: SubagentModelSearch,
) => Effect.Effect<SubagentModelPage, HostValidationError>;

export function createModelDiscovery(deps: {
  profiles: Pick<RuntimeProfileSettingsPort, "listActiveProfiles">;
  queries: Pick<AgentRuntimeQueryPort, "loadRuntimeCatalog">;
  settings: Pick<SettingsConfigPort, "readGlobalConfig">;
  digest: Digest;
}): ModelDiscovery {
  const loadCatalog = (caller: AgentSessionLiveRef, profile: RuntimeProfileSettings) =>
    deps.queries
      .loadRuntimeCatalog({
        runnerId: caller.runnerId,
        workspaceId: caller.workspaceId,
        workingDirectory: caller.workingDirectory,
        forSubagent: true,
        runtimeKind: profile.runtimeKind,
        runtimeProfileId: profile.id,
      })
      .pipe(
        Effect.match({
          onFailure: () => ({ profile, entries: null }),
          onSuccess: ({ models }) => ({
            profile,
            entries: models?.status === "available" ? models.catalog.models : null,
          }),
        }),
      );

  return (caller, current, search) =>
    Effect.gen(function* () {
      const active = yield* deps.profiles
        .listActiveProfiles()
        .pipe(Effect.mapError(settingsUnavailable));
      const profiles = active.filter((profile) => matchesProfile(profile, search));
      const favoriteKeys = new Set<string>();
      if (!search.query) {
        const { agentModelFavorites } = yield* deps.settings
          .readGlobalConfig()
          .pipe(Effect.mapError(settingsUnavailable));
        for (const favorite of agentModelFavorites)
          favoriteKeys.add(agentModelFavoriteKey(favorite));
      }
      const catalogs = yield* Effect.forEach(profiles, (profile) => loadCatalog(caller, profile), {
        concurrency: "unbounded",
      });
      const matches = rankModels(caller.runnerId, catalogs, search, current, favoriteKeys);
      return yield* modelPage(matches, search, caller, deps.digest);
    });
}
