import {
  type AgentRuntimeCatalog,
  type AgentRuntimeLoadCatalogInput,
  type RuntimeProfileSettings,
  type RuntimeProfileId,
  type RuntimeKind,
  type AgentSessionModelSettings,
  type AgentTextGenerationInput,
  type DisabledProviderModels,
  RUNNER_MODEL_CHOICES_CAPABILITY,
  RUNTIME_DESCRIPTORS_BY_KIND,
  resolveRuntimeProfileId,
} from "@openducktor/contracts";
import {
  catalogDisabledModels,
  disabledSelectionMessage,
  disabledModelMessage,
  isModelDisabled,
  mergeDisabledModels,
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
import { selectedRunner } from "../../ports/runner-registry-port";
import { RuntimeQueryError, runtimeQueryError } from "../../ports/runtime-query-error";
import type { RuntimeQueryReadPort } from "../../ports/runtime-query-read-port";
import type { SettingsConfigError } from "../../ports/settings-config-port";

type SelectionProfile = Pick<RuntimeProfileSettings, "name" | "disabledModels">;
export type ReadModelPreferences = (
  kind: RuntimeKind,
  profileId: RuntimeProfileId,
) => Effect.Effect<SelectionProfile, HostError>;

/** The models of a runtime that are off on a runner. They apply to each profile of the runtime. */
export type ReadDisabledModels = (
  kind: RuntimeKind,
) => Effect.Effect<DisabledProviderModels[], SettingsConfigError>;

/** The choices that the server keeps for a runner, or null when the server keeps none. */
export type ReadServerModelChoices = (
  kind: RuntimeKind,
) => Effect.Effect<DisabledProviderModels[] | null, SettingsConfigError>;

const missingProfile = () =>
  new HostValidationError({
    field: "runtimeProfileId",
    message: "This profile is unavailable. Select another runtime profile.",
  });

/**
 * The choices of a runner profile. A server of an older version keeps no choices. It edits the list
 * of each profile in the runner store, so that list applies.
 */
export const readModelPreferences =
  (
    profiles: Pick<RuntimeProfileService, "requireProfileForKind">,
    readServerChoices: ReadServerModelChoices,
  ): ReadModelPreferences =>
  (kind, id) =>
    Effect.gen(function* () {
      const { profile } = yield* profiles.requireProfileForKind(kind, id, {
        rejectMissing: true,
        rejectRemoved: true,
      });
      if (!profile) return yield* missingProfile();
      return {
        name: profile.name,
        disabledModels: (yield* readServerChoices(kind)) ?? profile.disabledModels,
      };
    });

export const readServerModelPreferences =
  (
    profiles: Pick<RuntimeProfileSettingsPort, "listActiveProfiles">,
    readDisabledModels: ReadDisabledModels,
  ): ReadModelPreferences =>
  (kind, id) =>
    Effect.gen(function* () {
      const active = yield* profiles.listActiveProfiles();
      const profile = active.find((entry) => entry.id === id && entry.runtimeKind === kind);
      if (!profile) return yield* missingProfile();
      return { name: profile.name, disabledModels: yield* readDisabledModels(kind) };
    });

/** True for a selected runner that applies the choices of the server itself. */
const runnerReadsChoices = Effect.map(selectedRunner, ({ capabilities }) =>
  capabilities.includes(RUNNER_MODEL_CHOICES_CAPABILITY),
);

/**
 * Applies the choices of the server to a catalog of a runner that cannot read them. That runner also
 * excludes the models of its own list.
 */
export const withServerCatalogChoices = (
  native: AgentRuntimeCatalog,
  runtimeKind: RuntimeKind,
  readDisabledModels: ReadDisabledModels,
) =>
  Effect.gen(function* () {
    if (native.models?.status !== "available" || (yield* runnerReadsChoices)) return native;
    const disabled = yield* readDisabledModels(runtimeKind);
    return withModelAvailability(
      native,
      mergeDisabledModels(catalogDisabledModels(native.models.catalog), disabled),
    );
  });

export const withServerModelChoices = (
  reads: RuntimeQueryReadPort,
  readDisabledModels: ReadDisabledModels,
): RuntimeQueryReadPort => ({
  ...reads,
  loadRuntimeCatalog: (input) =>
    reads.loadRuntimeCatalog(input).pipe(
      Effect.flatMap((native) =>
        withServerCatalogChoices(native, input.runtimeKind, readDisabledModels),
      ),
      Effect.mapError((cause) =>
        cause instanceof RuntimeQueryError
          ? cause
          : runtimeQueryError("loadRuntimeCatalog", input, "request_failed", cause.message, cause),
      ),
    ),
});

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

/**
 * Checks the model of a text generation for a runner that cannot read the choices of the server. That
 * runner then checks its own list.
 */
export const createServerGenerationCheck =
  (deps: LaunchModelDependencies) =>
  (
    {
      runnerId,
      workspaceId,
      model,
    }: Pick<AgentTextGenerationInput, "runnerId" | "workspaceId" | "model">,
    readRepoPath: Effect.Effect<string, HostError>,
  ) =>
    Effect.gen(function* () {
      if (yield* runnerReadsChoices) return;
      yield* requireLaunchModel(
        deps,
        {
          runnerId,
          workspaceId,
          runtimeKind: model.runtimeKind,
          runtimeProfileId: model.runtimeProfileId,
          workingDirectory: yield* readRepoPath,
        },
        model,
      );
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
    const message = disabledSelectionMessage(models.catalog, selection);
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
    Effect.map((profile) => withModelAvailability(native, profile.disabledModels ?? [])),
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
        message: `Select a ${RUNTIME_DESCRIPTORS_BY_KIND[runtimeKind].label} model that is on. The selected provider is unavailable.`,
      }),
    );
  if (!selection || isModelDisabled(profile.disabledModels, selection))
    return Effect.fail(
      new HostValidationError({
        field: "model",
        message: selection
          ? disabledModelMessage(selection)
          : `Choose a model for “${profile.name}” that is on in Settings > Models.`,
      }),
    );
  return Effect.void;
}

/** What the server applies to a runner that cannot read its model choices. */
export type ServerModelChoices = {
  readonly readDisabledModels: ReadDisabledModels;
  readonly checkGeneration: ReturnType<typeof createServerGenerationCheck>;
};
