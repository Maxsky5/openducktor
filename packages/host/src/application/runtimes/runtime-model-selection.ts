import {
  type AgentRuntimeCatalog,
  type AgentRuntimeLoadCatalogInput,
  type RuntimeProfileSettings,
  type RuntimeProfileId,
  type RuntimeKind,
  type AgentSessionModelSettings,
  RUNTIME_DESCRIPTORS_BY_KIND,
  resolveRuntimeProfileId,
} from "@openducktor/contracts";
import {
  disabledSelectionMessage,
  disabledModelMessage,
  isModelDisabled,
  withModelAvailability,
} from "@openducktor/core";
import { Effect } from "effect";
import type { RuntimeProfileService } from "./runtime-profile-service";
import type { AgentRuntimeQueryPort } from "../../ports/agent-runtime-query-port";
import type { RuntimeProfileSettingsPort } from "./runtime-profile-settings";
import {
  toHostOperationError,
  HostValidationError,
  type HostError,
} from "../../effect/host-errors";
import { runtimeQueryError } from "../../ports/runtime-query-error";

type SelectionProfile = Pick<RuntimeProfileSettings, "name" | "disabledModels">;
export type ReadModelPreferences = (
  kind: RuntimeKind,
  profileId: RuntimeProfileId,
) => Effect.Effect<SelectionProfile, HostError>;

const missingProfile = () =>
  new HostValidationError({
    field: "runtimeProfileId",
    message: "This profile is unavailable. Select another runtime profile.",
  });

export const readModelPreferences =
  (profiles: Pick<RuntimeProfileService, "requireProfileForKind">): ReadModelPreferences =>
  (kind, id) =>
    Effect.gen(function* () {
      const { profile } = yield* profiles.requireProfileForKind(kind, id, {
        rejectMissing: true,
        rejectRemoved: true,
      });
      if (!profile) return yield* missingProfile();
      return profile;
    });

export const readServerModelPreferences =
  (profiles: Pick<RuntimeProfileSettingsPort, "listActiveProfiles">): ReadModelPreferences =>
  (kind, id) =>
    profiles.listActiveProfiles().pipe(
      Effect.map((active) =>
        active.find((profile) => profile.id === id && profile.runtimeKind === kind),
      ),
      Effect.filterOrFail((profile) => profile !== undefined, missingProfile),
    );

export type LaunchModelDependencies = {
  readModelPreferences: ReadModelPreferences;
  queries: Pick<AgentRuntimeQueryPort, "loadRuntimeCatalog">;
};

/** Check exclusions and their aliases before saving the launch or changing its checkout. */
export const requireLaunchModel = (
  deps: LaunchModelDependencies,
  input: AgentRuntimeLoadCatalogInput,
  selection: AgentSessionModelSettings | undefined | null,
) =>
  Effect.gen(function* () {
    const profile = yield* deps.readModelPreferences(
      input.runtimeKind,
      resolveRuntimeProfileId(input.runtimeKind, input.runtimeProfileId),
    );
    if (!profile.disabledModels?.length) return;
    const { models } = yield* deps.queries
      .loadRuntimeCatalog({ ...input, modelsOnly: true })
      .pipe(Effect.mapError((cause) => toHostOperationError(cause, "session.checkModel")));
    yield* validateCatalogChoice(input.runtimeKind, profile, selection, models);
  });

export const validateCatalogChoice = (
  runtimeKind: RuntimeKind,
  profile: SelectionProfile,
  selection: AgentSessionModelSettings | undefined | null,
  models: AgentRuntimeCatalog["models"],
) =>
  Effect.gen(function* () {
    if (models?.status !== "available")
      return yield* new HostValidationError({
        field: "model",
        message: `Cannot check models in profile “${profile.name}”. ${models?.message ?? "The runtime returned no model catalog."} Check Settings > Agent runtimes.`,
      });
    const message = disabledSelectionMessage(models.catalog, selection, profile.name);
    if (message) return yield* new HostValidationError({ field: "model", message });
    // The catalog can omit a saved disabled ID.
    yield* requireEnabledModel(runtimeKind, profile, selection);
  });

export const applyModelPreferences = (
  read: ReadModelPreferences,
  method: "loadRuntimeCatalog" | "agent_runtime_preview_models",
  input: { runtimeKind: RuntimeKind; runtimeProfileId?: string | undefined },
  native: AgentRuntimeCatalog,
) =>
  read(input.runtimeKind, resolveRuntimeProfileId(input.runtimeKind, input.runtimeProfileId)).pipe(
    Effect.map((profile) =>
      withModelAvailability(native, profile.disabledModels ?? [], profile.name),
    ),
    Effect.mapError((cause) =>
      runtimeQueryError(method, input, "request_failed", cause.message, cause),
    ),
  );

export function requireEnabledModel(
  runtimeKind: RuntimeKind,
  profile: SelectionProfile,
  selection: AgentSessionModelSettings | undefined | null,
) {
  if (!profile.disabledModels?.length) return Effect.void;
  // Only OpenCode sends the provider to the runtime. An alias would bypass saved exclusions.
  if (runtimeKind !== "opencode" && selection && selection.providerId !== runtimeKind)
    return Effect.fail(
      new HostValidationError({
        field: "model",
        message: `Select an enabled ${RUNTIME_DESCRIPTORS_BY_KIND[runtimeKind].label} model from profile “${profile.name}”. The selected provider is unavailable.`,
      }),
    );
  if (!selection || isModelDisabled(profile.disabledModels, selection))
    return Effect.fail(
      new HostValidationError({
        field: "model",
        message: selection
          ? disabledModelMessage(profile.name, selection)
          : `Choose an enabled model for “${profile.name}” in Settings > Agent runtimes.`,
      }),
    );
  return Effect.void;
}
