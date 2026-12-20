import {
  RUNTIME_DESCRIPTORS_BY_KIND,
  defaultRuntimeProfileId,
  isDefaultRuntimeProfileId,
  jsonValuesEqual,
  knownRuntimeKindValues,
  type AgentRuntimesPatch,
  type RuntimeKind,
  type RuntimeProfileId,
  type RuntimeProfileSettings,
  type RuntimeProfileUpdateInput,
  type RuntimeProfileVariable,
  type RuntimeProfileVariableInput,
  type RuntimeProfilesPatch,
} from "@openducktor/contracts";
import { RUNTIME_PROFILE_RULES } from "@openducktor/core";
import { Effect } from "effect";
import { HostOperationError, HostValidationError, type ErrorOf } from "../../effect/host-errors";
import type {
  RuntimeProfileSecretMap,
  RuntimeProfileSecretStorePort,
} from "../../ports/runtime-profile-secret-store-port";
import {
  stripStoredRuntimeProfile,
  type RuntimeProfileDbWritePlan,
  type RuntimeProfileStorePort,
} from "../../ports/runtime-profile-store-port";
import {
  isAbsoluteDirectoryPath,
  normalizeLoginFolder,
  validateRuntimeProfileLaunchFields,
} from "../../domain/runtimes/runtime-profile-launch-fields";
import type { DirectoryCheck } from "../../ports/runtime-profile-launch-port";

/** The next secrets of a profile: the saved values that it keeps, and the new values. */
type SecretChangeAction =
  | {
      readonly kind: "save";
      readonly keptSecrets: RuntimeProfileSecretMap;
      readonly setSecrets: RuntimeProfileSecretMap;
    }
  | { readonly kind: "delete" };

export type PreparedRuntimeProfilePlan = {
  readonly currentProfiles: readonly RuntimeProfileSettings[];
  readonly nextProfiles: readonly RuntimeProfileSettings[];
  readonly dbPlan: RuntimeProfileDbWritePlan;
  readonly secretChangedProfileIds: ReadonlySet<RuntimeProfileId>;
  readonly removedProfiles: readonly RuntimeProfileSettings[];
  readonly loginFolderChangedProfiles: readonly RuntimeProfileSettings[];
  readonly defaultProfileMirrors: Partial<
    Record<RuntimeKind, { readonly enabled: boolean; readonly executablePath: string }>
  >;
};

export type PlannedRuntimeProfilePatch = {
  readonly plan: PreparedRuntimeProfilePlan;
  readonly secretChanges: ReadonlyMap<RuntimeProfileId, SecretChangeAction>;
};

export type { DirectoryCheck };

export const RUNTIME_PROFILE_SERVICE_ERRORS = [HostOperationError, HostValidationError] as const;
export type RuntimeProfileServiceError = ErrorOf<typeof RUNTIME_PROFILE_SERVICE_ERRORS>;

const toStoredVariableList = (
  entries: readonly RuntimeProfileVariableInput[],
): RuntimeProfileVariable[] =>
  entries.map((entry) =>
    entry.secret
      ? { name: entry.name, secret: true }
      : { name: entry.name, secret: false, value: entry.value },
  );

const validationError = (message: string, field = "runtimeProfiles") =>
  new HostValidationError({ field, message });

const validateProfileFields = (
  profile: RuntimeProfileSettings,
  checkDirectory: DirectoryCheck,
): Effect.Effect<void, RuntimeProfileServiceError> =>
  Effect.gen(function* () {
    const rules = RUNTIME_PROFILE_RULES[profile.runtimeKind];
    const label = `Runtime profile "${profile.name}"`;

    const launchFieldError = validateRuntimeProfileLaunchFields({
      runtimeKind: profile.runtimeKind,
      environment: profile.environment,
      arguments: profile.arguments,
      label: profile.name,
    });
    if (launchFieldError) {
      return yield* validationError(launchFieldError.message, launchFieldError.field);
    }

    if (profile.loginFolder !== null && rules.loginFolderVariable === null) {
      return yield* validationError(
        `${label} does not support a login folder.`,
        "runtimeProfiles.loginFolder",
      );
    }

    if (profile.enabled && profile.executablePath.trim().length === 0) {
      return yield* validationError(
        `${label} requires an executable path when enabled.`,
        "runtimeProfiles.executablePath",
      );
    }

    if (profile.enabled && profile.loginFolder !== null) {
      if (!isAbsoluteDirectoryPath(profile.loginFolder)) {
        return yield* validationError(
          `${label} login folder must be an absolute path: ${profile.loginFolder}`,
          "runtimeProfiles.loginFolder",
        );
      }
      const status = yield* checkDirectory(profile.loginFolder);
      if (!status.exists || !status.isDirectory) {
        return yield* validationError(
          `${label} login folder does not exist on the host: ${profile.loginFolder}. Create the folder and sign in with the harness first.`,
          "runtimeProfiles.loginFolder",
        );
      }
    }
  });

const buildSecretsForInput = (
  secretStore: RuntimeProfileSecretStorePort,
  profileId: RuntimeProfileId,
  profileName: string,
  existingEnvironment: readonly RuntimeProfileVariable[],
  inputEnvironment: readonly RuntimeProfileVariableInput[],
): Effect.Effect<SecretChangeAction | null, RuntimeProfileServiceError> =>
  Effect.gen(function* () {
    const existingSecretNames = new Set(
      existingEnvironment.filter((entry) => entry.secret).map((entry) => entry.name),
    );
    const nextSecretInputs = inputEnvironment.filter((entry) => entry.secret);
    const hasExistingSecrets = existingSecretNames.size > 0;

    if (nextSecretInputs.length === 0) {
      return hasExistingSecrets ? { kind: "delete" as const } : null;
    }

    const needsExistingSecrets = nextSecretInputs.some((entry) => "keep" in entry && entry.keep);
    const existingSecrets = needsExistingSecrets
      ? ((yield* secretStore.read(profileId)) ?? {})
      : {};

    const keptSecrets: Record<string, string> = {};
    const setSecrets: Record<string, string> = {};
    let secretValuesChanged = false;
    const nextSecretNames = new Set<string>();

    for (const entry of nextSecretInputs) {
      nextSecretNames.add(entry.name);
      if ("keep" in entry && entry.keep) {
        if (!existingSecretNames.has(entry.name) || !Object.hasOwn(existingSecrets, entry.name)) {
          return yield* validationError(
            `Runtime profile "${profileName}" cannot keep secret variable "${entry.name}" because no saved value exists. Enter a new value.`,
            "runtimeProfiles.environment",
          );
        }
        keptSecrets[entry.name] = existingSecrets[entry.name]!;
      } else if ("value" in entry) {
        setSecrets[entry.name] = entry.value;
        secretValuesChanged = true;
      }
    }

    for (const oldName of existingSecretNames) {
      if (!nextSecretNames.has(oldName)) {
        secretValuesChanged = true;
      }
    }

    return secretValuesChanged ? { kind: "save" as const, keptSecrets, setSecrets } : null;
  });

const synthesizeLegacyProfileUpdates = (
  patch: RuntimeProfilesPatch | undefined,
  agentRuntimesPatch: AgentRuntimesPatch | undefined,
  currentById: ReadonlyMap<RuntimeProfileId, RuntimeProfileSettings>,
): RuntimeProfileUpdateInput[] => {
  const explicitUpdateIds = new Set((patch?.update ?? []).map((entry) => entry.id));
  const updatesToApply: RuntimeProfileUpdateInput[] = [...(patch?.update ?? [])];
  if (!agentRuntimesPatch) return updatesToApply;

  for (const runtimeKind of knownRuntimeKindValues) {
    const runtimePatch = agentRuntimesPatch[runtimeKind];
    if (!runtimePatch) continue;
    const hasLegacyFields =
      runtimePatch.enabled !== undefined || runtimePatch.executablePath !== undefined;
    if (!hasLegacyFields) continue;
    const defaultId = defaultRuntimeProfileId(runtimeKind);
    if (explicitUpdateIds.has(defaultId) || !currentById.has(defaultId)) continue;
    const update: RuntimeProfileUpdateInput = { id: defaultId };
    if (runtimePatch.enabled !== undefined) {
      update.enabled = runtimePatch.enabled;
    }
    if (runtimePatch.executablePath !== undefined) {
      update.executablePath = runtimePatch.executablePath;
    }
    updatesToApply.push(update);
  }
  return updatesToApply;
};

export const planRuntimeProfilePatch = ({
  profileStore,
  secretStore,
  checkDirectory,
  now,
  createId,
  patch,
  agentRuntimesPatch,
}: {
  readonly profileStore: RuntimeProfileStorePort;
  readonly secretStore: RuntimeProfileSecretStorePort;
  readonly checkDirectory: DirectoryCheck;
  readonly now: () => number;
  readonly createId: (runtimeKind: RuntimeKind) => RuntimeProfileId;
  readonly patch?: RuntimeProfilesPatch | undefined;
  readonly agentRuntimesPatch?: AgentRuntimesPatch | undefined;
}): Effect.Effect<PlannedRuntimeProfilePatch, RuntimeProfileServiceError> =>
  Effect.gen(function* () {
    const storedProfiles = yield* profileStore.list({ includeRemoved: false });
    const currentProfiles: RuntimeProfileSettings[] = storedProfiles.map(stripStoredRuntimeProfile);
    const currentById = new Map(currentProfiles.map((profile) => [profile.id, profile]));

    const createdAt = now();
    const createList: (RuntimeProfileSettings & { readonly createdAt: number })[] = [];
    const updateList: RuntimeProfileSettings[] = [];
    const removeList: { readonly id: RuntimeProfileId; readonly removedAt: number }[] = [];
    const secretChanges = new Map<RuntimeProfileId, SecretChangeAction>();
    const removedProfiles: RuntimeProfileSettings[] = [];
    const loginFolderChangedProfiles: RuntimeProfileSettings[] = [];

    const touchedIds = new Set<RuntimeProfileId>();
    const touch = (id: RuntimeProfileId) =>
      touchedIds.has(id)
        ? Effect.fail(validationError(`Runtime profile "${id}" has more than one edit.`))
        : Effect.sync(() => {
            touchedIds.add(id);
          });

    const updatesToApply = synthesizeLegacyProfileUpdates(patch, agentRuntimesPatch, currentById);
    const nextById = new Map(currentProfiles.map((profile) => [profile.id, profile]));

    for (const removeId of patch?.remove ?? []) {
      yield* touch(removeId);
      const existing = currentById.get(removeId);
      if (!existing) {
        return yield* validationError(
          `Runtime profile "${removeId}" no longer exists. Reload settings and retry.`,
        );
      }
      if (isDefaultRuntimeProfileId(existing.runtimeKind, existing.id)) {
        return yield* validationError(
          `Default runtime profile "${existing.name}" cannot be removed.`,
        );
      }
      removeList.push({ id: existing.id, removedAt: createdAt });
      removedProfiles.push(existing);
      nextById.delete(existing.id);
      if (existing.environment.some((entry) => entry.secret)) {
        secretChanges.set(existing.id, { kind: "delete" });
      }
    }

    for (const edit of updatesToApply) {
      yield* touch(edit.id);
      const existing = currentById.get(edit.id);
      if (!existing) {
        return yield* validationError(
          `Runtime profile "${edit.id}" no longer exists. Reload settings and retry.`,
        );
      }

      const nextLoginFolder =
        edit.loginFolder !== undefined
          ? normalizeLoginFolder(edit.loginFolder)
          : existing.loginFolder;
      const nextEnvironment =
        edit.environment !== undefined
          ? toStoredVariableList(edit.environment)
          : existing.environment;
      const disabledModels = edit.disabledModels ?? existing.disabledModels;
      const nextProfile: RuntimeProfileSettings = {
        id: existing.id,
        ...(disabledModels?.length && { disabledModels }),
        runtimeKind: existing.runtimeKind,
        name: edit.name !== undefined ? edit.name.trim() : existing.name,
        enabled: edit.enabled !== undefined ? edit.enabled : existing.enabled,
        executablePath:
          edit.executablePath !== undefined ? edit.executablePath.trim() : existing.executablePath,
        loginFolder: nextLoginFolder,
        arguments: edit.arguments !== undefined ? [...edit.arguments] : [...existing.arguments],
        environment: nextEnvironment,
      };

      yield* validateProfileFields(nextProfile, checkDirectory);

      let secretsChanged = false;
      if (edit.environment !== undefined) {
        const secretAction = yield* buildSecretsForInput(
          secretStore,
          existing.id,
          nextProfile.name,
          existing.environment,
          edit.environment,
        );
        if (secretAction) {
          secretChanges.set(existing.id, secretAction);
          secretsChanged = true;
        }
      }

      if (existing.loginFolder !== nextProfile.loginFolder) {
        loginFolderChangedProfiles.push(nextProfile);
      }

      if (!jsonValuesEqual(existing, nextProfile) || secretsChanged) {
        updateList.push(nextProfile);
      }
      nextById.set(existing.id, nextProfile);
    }

    for (const createInput of patch?.create ?? []) {
      const id = createId(createInput.runtimeKind);
      const nextProfile: RuntimeProfileSettings = {
        id,
        runtimeKind: createInput.runtimeKind,
        name: createInput.name.trim(),
        enabled: createInput.enabled,
        executablePath: createInput.executablePath.trim(),
        loginFolder: normalizeLoginFolder(createInput.loginFolder),
        arguments: [...createInput.arguments],
        environment: toStoredVariableList(createInput.environment),
        ...(createInput.disabledModels?.length && { disabledModels: createInput.disabledModels }),
      };
      yield* validateProfileFields(nextProfile, checkDirectory);

      const secretAction = yield* buildSecretsForInput(
        secretStore,
        id,
        nextProfile.name,
        [],
        createInput.environment,
      );
      if (secretAction) {
        secretChanges.set(id, secretAction);
      }

      createList.push({ ...nextProfile, createdAt });
      nextById.set(id, nextProfile);
    }

    // Check case-insensitive name uniqueness per harness across all active profiles.
    const seenNamesByKind = new Map<RuntimeKind, Set<string>>();
    for (const profile of nextById.values()) {
      let names = seenNamesByKind.get(profile.runtimeKind);
      if (!names) {
        names = new Set<string>();
        seenNamesByKind.set(profile.runtimeKind, names);
      }
      const lowered = profile.name.toLowerCase();
      if (names.has(lowered)) {
        const harnessLabel = RUNTIME_DESCRIPTORS_BY_KIND[profile.runtimeKind].label;
        return yield* validationError(
          `Runtime profile name "${profile.name}" is already used in ${harnessLabel}. Choose a unique name.`,
          "runtimeProfiles.name",
        );
      }
      names.add(lowered);
    }

    const defaultProfileMirrors: Partial<
      Record<RuntimeKind, { readonly enabled: boolean; readonly executablePath: string }>
    > = {};
    for (const profile of nextById.values()) {
      if (profile.id === defaultRuntimeProfileId(profile.runtimeKind)) {
        defaultProfileMirrors[profile.runtimeKind] = {
          enabled: profile.enabled,
          executablePath: profile.executablePath,
        };
      }
    }

    return {
      plan: {
        currentProfiles,
        nextProfiles: [...nextById.values()],
        dbPlan: {
          create: createList,
          update: updateList,
          remove: removeList,
        },
        secretChangedProfileIds: new Set(secretChanges.keys()),
        removedProfiles,
        loginFolderChangedProfiles,
        defaultProfileMirrors,
      },
      secretChanges,
    };
  });
