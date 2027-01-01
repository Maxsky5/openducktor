import { matchesSubagentProfile, rankSubagentModels } from "@openducktor/core";
import {
  type AgentModelFavorite,
  type AgentSessionLiveRef,
  type RuntimeProfileSettings,
  type SubagentModelPage,
  type SubagentModelSearch,
  SUBAGENT_MODEL_PAGE_LIMIT,
  fitsModelToolResponse,
  modelRefKey,
  odtStructuredToolResult,
} from "@openducktor/contracts";
import { Effect } from "effect";
import { HostValidationError } from "../../effect/host-errors";
import type { AgentRuntimeQueryPort } from "../../ports/agent-runtime-query-port";
import type { ModelSettingsService } from "../models/model-settings-service";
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
  return Effect.succeed(empty);
}

type ModelDiscovery = (
  caller: AgentSessionLiveRef,
  current: AgentModelFavorite | null,
  search: SubagentModelSearch,
) => Effect.Effect<SubagentModelPage, HostValidationError>;

export function createModelDiscovery(deps: {
  profiles: Pick<RuntimeProfileSettingsPort, "listActiveProfiles">;
  queries: Pick<AgentRuntimeQueryPort, "loadRuntimeCatalog">;
  modelSettings: Pick<ModelSettingsService, "readFavorites">;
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
      const profiles = active.filter((profile) => matchesSubagentProfile(profile, search));
      const favoriteKeys = new Set<string>();
      if (!search.query) {
        const favorites = yield* deps.modelSettings
          .readFavorites()
          .pipe(Effect.mapError(settingsUnavailable));
        for (const favorite of favorites)
          if (favorite.runnerId === caller.runnerId) favoriteKeys.add(modelRefKey(favorite));
      }
      const catalogs = yield* Effect.forEach(profiles, (profile) => loadCatalog(caller, profile), {
        concurrency: "unbounded",
      });
      const matches = rankSubagentModels(caller.runnerId, catalogs, search, current, favoriteKeys);
      return yield* modelPage(matches, search, caller, deps.digest);
    });
}
