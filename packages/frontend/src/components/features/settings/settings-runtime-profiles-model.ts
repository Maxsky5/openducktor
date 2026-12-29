import {
  defaultRuntimeProfileFromSetting,
  defaultRuntimeProfileId,
  isDefaultRuntimeProfileId,
  knownRuntimeKindValues,
  RUNTIME_DESCRIPTORS_BY_KIND,
  resolveRuntimeProfileId,
  type AgentModelCatalog,
  type AgentRuntimes,
  type RuntimeKind,
  type RuntimeProfileId,
  type RuntimeProfileSettings,
  type RuntimeProfileVariable,
  type DisabledProviderModels,
  type SettingsSnapshot,
  type WorkspaceRecord,
} from "@openducktor/contracts";
import {
  isModelDisabled,
  sessionModelDescriptor,
  validateRuntimeProfileArgumentsIssues,
  validateRuntimeProfileEnvironmentIssues,
} from "@openducktor/core";

/**
 * Newly typed or replaced secret values held only in component memory.
 * Keyed by runtimeProfileId -> variableName -> plaintext value.
 */
export type PendingRuntimeProfileSecrets = Record<RuntimeProfileId, Record<string, string>>;

/** The typed value of a secret row, with the name that the row shows. */
export type SecretDraft = { readonly name: string; readonly value: string };

/** Drafts follow the environment row order, including ordinary variable slots. */
export type RuntimeProfileSecretValues = ReadonlyMap<
  RuntimeProfileId,
  readonly (SecretDraft | undefined)[]
>;

/**
 * The typed value of a row. A settings read from the host can move the rows, so the draft of another
 * name does not belong to the row.
 */
export const secretDraftValue = (
  drafts: readonly (SecretDraft | undefined)[] | undefined,
  index: number,
  name: string,
): string => {
  const draft = drafts?.[index];
  return draft?.name === name ? draft.value : "";
};

export type RuntimeProfileEnvironmentInvalidField = "name" | "value";

export type RuntimeProfileValidation = {
  readonly nameError: string | null;
  readonly environmentRowErrorsByIndex: Readonly<Record<number, string>>;
  readonly environmentRowInvalidFieldByIndex: Readonly<
    Record<number, RuntimeProfileEnvironmentInvalidField>
  >;
  readonly argumentRowErrorsByIndex: Readonly<Record<number, string>>;
  readonly errors: readonly string[];
};

export const EMPTY_RUNTIME_PROFILE_VALIDATION: RuntimeProfileValidation = Object.freeze({
  nameError: null,
  environmentRowErrorsByIndex: Object.freeze({}),
  environmentRowInvalidFieldByIndex: Object.freeze({}),
  argumentRowErrorsByIndex: Object.freeze({}),
  errors: Object.freeze([]),
});

export type RuntimeProfileValidationResult = {
  readonly byProfileId: Readonly<Record<RuntimeProfileId, RuntimeProfileValidation>>;
  readonly errors: readonly string[];
  readonly totalErrorCount: number;
  readonly firstInvalidKind: RuntimeKind | null;
};

export const EMPTY_RUNTIME_PROFILE_VALIDATION_RESULT: RuntimeProfileValidationResult =
  Object.freeze({
    byProfileId: Object.freeze({}),
    errors: Object.freeze([]),
    totalErrorCount: 0,
    firstInvalidKind: null,
  });

export type ActiveRuntimeProfileEnvironmentRow = {
  readonly profileId: RuntimeProfileId;
  readonly index: number;
};

export type RuntimeProfileAffectedDefault = {
  workspaceId: string;
  workspaceName: string;
  scope: string;
};

/**
 * Returns the runtime profiles of a snapshot, filling missing default profiles from `agentRuntimes`.
 */
export const ensureRuntimeProfiles = (snapshot: SettingsSnapshot): RuntimeProfileSettings[] => {
  const existing = snapshot.runtimeProfiles ?? [];
  const byId = new Map(existing.map((profile) => [profile.id, profile]));
  const result = [...existing];
  for (const kind of knownRuntimeKindValues) {
    const defaultId = defaultRuntimeProfileId(kind);
    if (!byId.has(defaultId)) {
      result.push(defaultRuntimeProfileFromSetting(kind, snapshot.agentRuntimes[kind]));
    }
  }
  return result;
};

/** Keeps `agentRuntimes[kind]` enabled & executablePath synced with each default profile. */
export const syncAgentRuntimesWithProfiles = (
  agentRuntimes: AgentRuntimes,
  profiles: readonly RuntimeProfileSettings[],
): AgentRuntimes => {
  let next = agentRuntimes;
  for (const kind of knownRuntimeKindValues) {
    const defaultProfile = profiles.find((profile) => isDefaultRuntimeProfileId(kind, profile.id));
    if (!defaultProfile) continue;
    const current = next[kind];
    if (
      current.enabled === defaultProfile.enabled &&
      current.executablePath === defaultProfile.executablePath
    ) {
      continue;
    }
    next = {
      ...next,
      [kind]: {
        ...current,
        enabled: defaultProfile.enabled,
        executablePath: defaultProfile.executablePath,
      },
    };
  }
  return next;
};

/** Keeps default profiles synced when `agentRuntimes` changes (for example via executable discovery). */
export const syncProfilesWithAgentRuntimes = (
  profiles: readonly RuntimeProfileSettings[],
  agentRuntimes: AgentRuntimes,
): RuntimeProfileSettings[] =>
  profiles.map((profile) => {
    if (!isDefaultRuntimeProfileId(profile.runtimeKind, profile.id)) return profile;
    const runtime = agentRuntimes[profile.runtimeKind];
    if (profile.enabled === runtime.enabled && profile.executablePath === runtime.executablePath) {
      return profile;
    }
    return {
      ...profile,
      enabled: runtime.enabled,
      executablePath: runtime.executablePath,
    };
  });

let nextDraftProfileSequence = 1;

const nextUniqueProfileName = (
  kind: RuntimeKind,
  existingProfiles: readonly RuntimeProfileSettings[],
): string => {
  const baseLabel = RUNTIME_DESCRIPTORS_BY_KIND[kind].label;
  const used = new Set(
    existingProfiles
      .filter((profile) => profile.runtimeKind === kind)
      .map((profile) => profile.name.trim().toLowerCase()),
  );
  for (let index = 2; index < 1000; index += 1) {
    const candidate = `${baseLabel} ${index}`;
    if (!used.has(candidate.toLowerCase())) return candidate;
  }
  return `${baseLabel} ${Date.now()}`;
};

/** Creates a new draft runtime profile copying the default profile's executable path. */
export const createDraftRuntimeProfile = (
  kind: RuntimeKind,
  existingProfiles: readonly RuntimeProfileSettings[],
  agentRuntimes: AgentRuntimes,
): RuntimeProfileSettings => {
  const defaultProfile = existingProfiles.find((profile) =>
    isDefaultRuntimeProfileId(kind, profile.id),
  );
  const executablePath = defaultProfile?.executablePath ?? agentRuntimes[kind].executablePath;
  const sequence = nextDraftProfileSequence;
  nextDraftProfileSequence += 1;
  return {
    id: `draft-${kind}-${sequence}`,
    runtimeKind: kind,
    name: nextUniqueProfileName(kind, existingProfiles),
    enabled: false,
    executablePath,
    loginFolder: null,
    arguments: [],
    environment: [],
  };
};

export const isSavedSecretVariable = (
  baselineProfiles: readonly RuntimeProfileSettings[] | undefined,
  profileId: RuntimeProfileId,
  variableName: string,
): boolean => {
  const baseline = baselineProfiles?.find((profile) => profile.id === profileId);
  if (!baseline) return false;
  return baseline.environment.some((entry) => entry.name === variableName && entry.secret);
};

export const isSavedEmptyOrdinaryVariable = (
  baselineProfiles: readonly RuntimeProfileSettings[] | undefined,
  profileId: RuntimeProfileId,
  variableName: string,
): boolean => {
  const baseline = baselineProfiles?.find((profile) => profile.id === profileId);
  if (!baseline) return false;
  return baseline.environment.some(
    (entry) => !entry.secret && entry.name === variableName && entry.value.length === 0,
  );
};

export const collectPendingSecrets = (
  profiles: readonly RuntimeProfileSettings[],
  secretValues: RuntimeProfileSecretValues,
  validation: RuntimeProfileValidationResult,
): PendingRuntimeProfileSecrets => {
  const pending: PendingRuntimeProfileSecrets = Object.create(null);
  for (const { id, environment } of profiles) {
    const values = secretValues.get(id);
    if (!values) continue;
    const errors = validation.byProfileId[id]!.environmentRowErrorsByIndex;
    environment.forEach(({ name, secret }, index) => {
      const value = secretDraftValue(values, index, name);
      if (secret && value && name.trim() && !errors[index]) {
        (pending[id] ??= Object.create(null))[name] = value;
      }
    });
  }
  return pending;
};

/** Returns the parent directory of an executable path for the folder picker. */
export const executableDirectory = (executablePath: string): string | undefined => {
  const path = executablePath.trim();
  if (!path) return undefined;

  const separatorIndex = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"));
  if (separatorIndex < 0) return undefined;
  if (separatorIndex === 0) return path.slice(0, 1);
  if (separatorIndex === 2 && /^[A-Za-z]:[\\/]/.test(path)) return path.slice(0, 3);
  return path.slice(0, separatorIndex);
};

/** Blank draft rows added via "+ Add variable" / "+ Add secret" are ignored until filled. */
const isBlankEnvironmentVariable = (entry: RuntimeProfileVariable): boolean =>
  entry.secret
    ? entry.name.trim().length === 0
    : entry.name.trim().length === 0 && entry.value.length === 0;

/** Blank draft rows added via "+ Add argument" are ignored until filled. */
const isBlankLaunchArgument = (arg: string): boolean => arg.trim().length === 0;

/** Strips untouched blank variable and argument rows before saving. */
export const prepareRuntimeProfilesForSave = (
  profiles: readonly RuntimeProfileSettings[],
): RuntimeProfileSettings[] =>
  profiles.map((profile) => ({
    ...profile,
    environment: profile.environment.filter((entry) => !isBlankEnvironmentVariable(entry)),
    arguments: profile.arguments.filter((arg) => !isBlankLaunchArgument(arg)),
  }));

/** Validates one profile's name against the other profiles of the same harness. */
const validateRuntimeProfileName = (
  profile: RuntimeProfileSettings,
  allProfiles: readonly RuntimeProfileSettings[],
): string | null => {
  const trimmedName = profile.name.trim();
  if (trimmedName.length === 0) {
    return "Profile name is required.";
  }
  if (trimmedName.length > 64) {
    return "Profile name must be at most 64 characters.";
  }
  const normalized = trimmedName.toLowerCase();
  const hasDuplicate = allProfiles.some(
    (other) =>
      other.id !== profile.id &&
      other.runtimeKind === profile.runtimeKind &&
      other.name.trim().toLowerCase() === normalized,
  );
  if (hasDuplicate) {
    return `Another ${RUNTIME_DESCRIPTORS_BY_KIND[profile.runtimeKind].label} profile already uses "${trimmedName}".`;
  }
  return null;
};

const validateProfileEnvironment = ({
  profile,
  trimmedName,
  baselineProfiles,
  profileSecrets,
  deferRowIndex,
}: {
  profile: RuntimeProfileSettings;
  trimmedName: string;
  baselineProfiles: readonly RuntimeProfileSettings[] | undefined;
  profileSecrets: readonly (SecretDraft | undefined)[] | undefined;
  deferRowIndex: number | null;
}) => {
  const environmentRowErrorsByIndex: Record<number, string> = {};
  const environmentRowInvalidFieldByIndex: Record<number, RuntimeProfileEnvironmentInvalidField> =
    {};
  const errors: string[] = [];

  const indexedNonBlank = profile.environment
    .map((entry, index) => ({ entry, index }))
    .filter(({ entry }) => !isBlankEnvironmentVariable(entry));

  for (const { entry, index } of indexedNonBlank) {
    if (!entry.secret && entry.name.trim().length === 0 && entry.value.length > 0) {
      if (deferRowIndex !== index) {
        environmentRowErrorsByIndex[index] = "Enter a variable name.";
        environmentRowInvalidFieldByIndex[index] = "name";
        errors.push("Enter a variable name.");
      }
    }
  }

  const namedRows = indexedNonBlank.filter(({ entry }) => entry.name.trim().length > 0);
  const envIssues = validateRuntimeProfileEnvironmentIssues(
    profile.runtimeKind,
    namedRows.map(({ entry }) => entry),
    trimmedName || undefined,
  );
  const issueByNamedIndex = new Map(envIssues.map((issue) => [issue.index, issue]));
  const firstOriginalIndexByCanonicalName = new Map<string, number>();

  for (let namedIndex = 0; namedIndex < namedRows.length; namedIndex += 1) {
    const row = namedRows[namedIndex]!;
    const issue = issueByNamedIndex.get(namedIndex);
    if (!issue) {
      firstOriginalIndexByCanonicalName.set(row.entry.name.toUpperCase(), row.index);
      continue;
    }
    environmentRowErrorsByIndex[row.index] = issue.inlineMessage;
    environmentRowInvalidFieldByIndex[row.index] = "name";
    errors.push(issue.summaryMessage);

    const firstOriginalIndex = firstOriginalIndexByCanonicalName.get(issue.name.toUpperCase());
    if (
      firstOriginalIndex !== undefined &&
      environmentRowErrorsByIndex[firstOriginalIndex] === undefined
    ) {
      environmentRowErrorsByIndex[firstOriginalIndex] = issue.inlineMessage;
      environmentRowInvalidFieldByIndex[firstOriginalIndex] = "name";
    }
  }

  const profileLabel = trimmedName || profile.id;
  for (const { entry: variable, index } of namedRows) {
    if (environmentRowErrorsByIndex[index] !== undefined || deferRowIndex === index) {
      continue;
    }
    if (!variable.secret) {
      if (variable.value.length === 0) {
        environmentRowErrorsByIndex[index] = "Enter a value.";
        environmentRowInvalidFieldByIndex[index] = "value";
        errors.push(
          `Enter a value for environment variable "${variable.name}" on "${profileLabel}".`,
        );
      }
      continue;
    }
    const saved = isSavedSecretVariable(baselineProfiles, profile.id, variable.name);
    if (!saved && !secretDraftValue(profileSecrets, index, variable.name)) {
      environmentRowErrorsByIndex[index] = "Enter a secret value.";
      environmentRowInvalidFieldByIndex[index] = "value";
      errors.push(`Enter a value for secret variable "${variable.name}" on "${profileLabel}".`);
    }
  }

  return { environmentRowErrorsByIndex, environmentRowInvalidFieldByIndex, errors };
};

const validateProfileArguments = (profile: RuntimeProfileSettings, trimmedName: string) => {
  const argumentRowErrorsByIndex: Record<number, string> = {};
  const errors: string[] = [];
  const indexedNonBlank = profile.arguments
    .map((arg, index) => ({ arg, index }))
    .filter(({ arg }) => !isBlankLaunchArgument(arg));
  const issues = validateRuntimeProfileArgumentsIssues(
    profile.runtimeKind,
    indexedNonBlank.map(({ arg }) => arg),
    trimmedName || undefined,
  );
  for (const issue of issues) {
    const originalIndex = indexedNonBlank[issue.index]?.index;
    if (originalIndex !== undefined && argumentRowErrorsByIndex[originalIndex] === undefined) {
      argumentRowErrorsByIndex[originalIndex] = issue.inlineMessage;
    }
    errors.push(issue.summaryMessage);
  }
  return { argumentRowErrorsByIndex, errors };
};

export const validateRuntimeProfilesDraft = (
  profiles: readonly RuntimeProfileSettings[],
  baselineProfiles: readonly RuntimeProfileSettings[] | undefined,
  secretValues: RuntimeProfileSecretValues = new Map(),
  options?: {
    readonly deferIncompleteRow?: ActiveRuntimeProfileEnvironmentRow | null | undefined;
  },
): RuntimeProfileValidationResult => {
  const byProfileId: Record<RuntimeProfileId, RuntimeProfileValidation> = {};
  const errors: string[] = [];
  let firstInvalidKind: RuntimeKind | null = null;
  const deferRow = options?.deferIncompleteRow ?? null;

  for (const profile of profiles) {
    const trimmedName = profile.name.trim();
    const profileErrors: string[] = [];
    const nameError = validateRuntimeProfileName(profile, profiles);
    if (nameError) {
      profileErrors.push(nameError);
    }

    const deferRowIndex = deferRow?.profileId === profile.id ? deferRow.index : null;
    const envValidation = validateProfileEnvironment({
      profile,
      trimmedName,
      baselineProfiles,
      profileSecrets: secretValues.get(profile.id),
      deferRowIndex,
    });
    profileErrors.push(...envValidation.errors);

    const argsValidation = validateProfileArguments(profile, trimmedName);
    profileErrors.push(...argsValidation.errors);

    byProfileId[profile.id] = {
      nameError,
      environmentRowErrorsByIndex: envValidation.environmentRowErrorsByIndex,
      environmentRowInvalidFieldByIndex: envValidation.environmentRowInvalidFieldByIndex,
      argumentRowErrorsByIndex: argsValidation.argumentRowErrorsByIndex,
      errors: profileErrors,
    };

    if (profileErrors.length > 0) {
      errors.push(...profileErrors);
      if (firstInvalidKind === null) {
        firstInvalidKind = profile.runtimeKind;
      }
    }
  }

  return {
    byProfileId,
    errors,
    totalErrorCount: errors.length,
    firstInvalidKind,
  };
};

/** Lists workspace defaults (Default model, Naming model, role defaults) referencing a profile. */
export const findDefaultsUsingProfile = (
  snapshot: Pick<SettingsSnapshot, "workspaces">,
  workspaces: readonly WorkspaceRecord[],
  profileId: RuntimeProfileId,
  disabled?: readonly DisabledProviderModels[],
  catalog?: AgentModelCatalog | null,
): RuntimeProfileAffectedDefault[] => {
  const workspaceNameById = new Map(
    workspaces.map((workspace) => [workspace.workspaceId, workspace.workspaceName]),
  );
  const affected: RuntimeProfileAffectedDefault[] = [];
  const matchesProfile = (
    model:
      | {
          runtimeKind: RuntimeKind;
          runtimeProfileId?: RuntimeProfileId | undefined;
          providerId: string;
          modelId: string;
        }
      | null
      | undefined,
  ): boolean =>
    model != null &&
    resolveRuntimeProfileId(model.runtimeKind, model.runtimeProfileId) === profileId &&
    (!disabled || isModelDisabled(disabled, sessionModelDescriptor(catalog, model) ?? model));

  for (const [workspaceId, repoConfig] of Object.entries(snapshot.workspaces)) {
    const workspaceName = workspaceNameById.get(workspaceId) ?? workspaceId;
    if (matchesProfile(repoConfig.defaultModel)) {
      affected.push({ workspaceId, workspaceName, scope: "Default model" });
    }
    if (matchesProfile(repoConfig.namingModel)) {
      affected.push({ workspaceId, workspaceName, scope: "Naming model" });
    }
    for (const [role, roleDefault] of Object.entries(repoConfig.agentDefaults)) {
      if (matchesProfile(roleDefault)) {
        affected.push({ workspaceId, workspaceName, scope: `${role} role default` });
      }
    }
  }
  return affected;
};
