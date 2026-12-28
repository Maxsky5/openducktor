import {
  workspaceEnvironmentSchema,
  type AgentModelDefault,
  type RepoAction,
  type RepoConfig,
} from "./config-schemas";
import {
  parsePromptOverrideKey,
  PROMPT_OWNER_KINDS,
  promptOverrideKey,
  type AgentPromptAppend,
  type AgentPromptOverride,
  type PromptOverrideTarget,
  type PromptOwnerKind,
} from "./prompt-schemas";
import {
  parseRepositoryRoleId,
  parseRepositoryWorkflowId,
  repositoryRoleId,
  repositoryWorkflowId,
} from "./repository-workflow-ids";
import { withListAction, withLocalAction } from "./shared-repo-actions";
import {
  SHARED_MAP_SETTING_NAMES,
  type SharedMapSettingName,
  type SharedSettingName,
  type SharedSettingTarget,
} from "./shared-setting-key-schemas";
import {
  SHARED_SETTING_FIELDS,
  type SharedRepoSettingsFile,
  type SharedSettingField,
  type SharedWorkflowSettings,
} from "./shared-repo-settings-schemas";

/**
 * The value of each shared setting, or of one entry of a keyed setting. The settings file and the
 * repository config hold the same value. Only the place of a keyed entry differs: the file keeps
 * the entries of a repository workflow under `workflowSettings` with authored IDs, a prompt entry
 * under its owner kind, owner ID, and prompt ID, and an action is one item of a list in both. The
 * file leaves out the `enabled` of a prompt entry when it is true.
 */
export type SharedSettingValues = {
  readonly defaultTargetBranch: RepoConfig["defaultTargetBranch"];
  readonly branchPrefix: string;
  readonly defaultModel: AgentModelDefault;
  readonly namingModel: NonNullable<RepoConfig["namingModel"]>;
  readonly actions: RepoAction;
  readonly environment: string;
  readonly beforeWorktreeRemoval: string[];
  readonly worktreeCopyPaths: string[];
  readonly agentDefaults: AgentModelDefault;
  readonly promptOverrides: AgentPromptOverride;
  readonly promptAppends: AgentPromptAppend;
};
export type SharedSettingValue = SharedSettingValues[SharedSettingName];

/** Where a keyed entry lives in the file: at the top level, or in the settings of a workflow. */
type FileLocation = { readonly workflowId: string | null; readonly key: string };

/** A prompt key of a repository workflow of `workspaceId`, with the authored owner ID. */
const authoredPromptLocation = (workspaceId: string, entry: string): FileLocation | null => {
  const prompt = parsePromptOverrideKey(entry);
  if (prompt?.ownerKind === "workflow") {
    const owner = parseRepositoryWorkflowId(prompt.ownerId);
    if (owner?.workspaceId === workspaceId)
      return {
        workflowId: owner.authoredWorkflowId,
        key: promptOverrideKey({ ...prompt, ownerId: owner.authoredWorkflowId }),
      };
  }
  if (prompt?.ownerKind === "role") {
    const owner = parseRepositoryRoleId(prompt.ownerId);
    if (owner?.workspaceId === workspaceId)
      return {
        workflowId: owner.authoredWorkflowId,
        key: promptOverrideKey({ ...prompt, ownerId: owner.authoredRoleId }),
      };
  }
  return null;
};

/** The file place of the keyed entry `entry`, a host key. */
const fileLocationOf = (
  workspaceId: string,
  name: SharedMapSettingName,
  entry: string,
): FileLocation => {
  if (name !== "agentDefaults")
    return authoredPromptLocation(workspaceId, entry) ?? { workflowId: null, key: entry };
  const role = parseRepositoryRoleId(entry);
  return role && role.workspaceId === workspaceId
    ? { workflowId: role.authoredWorkflowId, key: role.authoredRoleId }
    : { workflowId: null, key: entry };
};

/**
 * The host key of an entry in the settings of the repository workflow `authoredWorkflowId`, or
 * null when a prompt key names no prompt of the workflow or its bundled roles.
 */
const hostKeyOf = (
  workspaceId: string,
  authoredWorkflowId: string,
  name: SharedMapSettingName,
  key: string,
): { readonly entry: string; readonly authoredRoleId: string | null } | null => {
  if (name === "agentDefaults")
    return { entry: repositoryRoleId(workspaceId, authoredWorkflowId, key), authoredRoleId: key };
  const prompt = parsePromptOverrideKey(key);
  if (prompt?.ownerKind === "workflow" && prompt.ownerId === authoredWorkflowId)
    return {
      entry: promptOverrideKey({
        ...prompt,
        ownerId: repositoryWorkflowId(workspaceId, authoredWorkflowId),
      }),
      authoredRoleId: null,
    };
  if (prompt?.ownerKind === "role")
    return {
      entry: promptOverrideKey({
        ...prompt,
        ownerId: repositoryRoleId(workspaceId, authoredWorkflowId, prompt.ownerId),
      }),
      authoredRoleId: prompt.ownerId,
    };
  return null;
};

type KeyedHolder = Pick<SharedRepoSettingsFile, SharedMapSettingName> | SharedWorkflowSettings;

type PromptFileValue = { readonly enabled?: boolean | undefined };
type PromptFileMap<Value extends PromptFileValue = PromptFileValue> = {
  readonly [Kind in PromptOwnerKind]?:
    | Readonly<Record<string, Readonly<Record<string, Value>>>>
    | undefined;
};

/**
 * The prompt entries of a file map, with their prompt keys and their paths, in the order of
 * `PROMPT_OWNER_KINDS`. A missing `enabled` is true.
 */
const promptEntriesOf = <Value extends PromptFileValue>(map: PromptFileMap<Value> | undefined) =>
  PROMPT_OWNER_KINDS.flatMap((ownerKind) =>
    Object.entries(map?.[ownerKind] ?? {}).flatMap(([ownerId, prompts]) =>
      Object.entries(prompts).map(([promptId, value]) => ({
        key: promptOverrideKey({ ownerKind, ownerId, promptId }),
        path: `${ownerKind}.${ownerId}.${promptId}`,
        value: { ...value, enabled: value.enabled ?? true },
      })),
    ),
  );

/** The entries of the map settings of a file or of the settings of a workflow. */
const typedEntriesOf = (holder: KeyedHolder | undefined) => [
  ...Object.entries(holder?.agentDefaults ?? {}).map(([key, value]) => ({
    name: "agentDefaults" as const,
    key,
    path: key,
    value,
  })),
  ...promptEntriesOf(holder?.promptOverrides).map((entry) => ({
    name: "promptOverrides" as const,
    ...entry,
  })),
  ...promptEntriesOf(holder?.promptAppends).map((entry) => ({
    name: "promptAppends" as const,
    ...entry,
  })),
];

const promptTargetOf = (name: SharedMapSettingName, key: string): PromptOverrideTarget => {
  const target = parsePromptOverrideKey(key);
  if (!target) throw new Error(`The ${name} key ${key} names no prompt.`);
  return target;
};

/** The prompt value in the form of the file: without `enabled` when it is true. */
const promptFileValueOf = (value: PromptFileValue): PromptFileValue => {
  const { enabled, ...rest } = value;
  return enabled === false ? value : rest;
};

/** The map of setting `name` with `value` at `key`, or without `key` when `value` is undefined. */
const withKeyedEntry = (
  holder: KeyedHolder | undefined,
  name: SharedMapSettingName,
  key: string,
  value: SharedSettingValue | undefined,
) => {
  if (name === "agentDefaults")
    // SAFETY: `value` is the value of an agentDefaults entry, the form that SharedSettingValues gives it.
    return withKey(holder?.agentDefaults, key, value as AgentModelDefault | undefined);
  const { ownerKind, ownerId, promptId } = promptTargetOf(name, key);
  const map: PromptFileMap | undefined = holder?.[name];
  // SAFETY: `value` is the value of a prompt entry, the form that SharedSettingValues gives it.
  const fileValue = value === undefined ? undefined : promptFileValueOf(value as PromptFileValue);
  const prompts = withKey(map?.[ownerKind]?.[ownerId], promptId, fileValue);
  const owners = withKey(map?.[ownerKind], ownerId, prompts);
  const { [ownerKind]: _current, ...rest } = map ?? {};
  const next = owners === undefined ? rest : { ...map, [ownerKind]: owners };
  return Object.keys(next).length === 0 ? undefined : next;
};

/** The value of a shared setting in a settings file, or undefined when the file does not set it. */
export const sharedSettingFileValue = (
  file: SharedRepoSettingsFile,
  workspaceId: string,
  target: SharedSettingTarget,
): SharedSettingValue | undefined => {
  if (!("entry" in target)) return file[target.name];
  if (target.name === "environment") return file.environment?.[target.entry];
  if (target.name === "actions") return file.actions?.find(({ id }) => id === target.entry);
  const { workflowId, key } = fileLocationOf(workspaceId, target.name, target.entry);
  const holder = workflowId === null ? file : file.workflowSettings?.[workflowId];
  return typedEntriesOf(holder).find((entry) => entry.name === target.name && entry.key === key)
    ?.value;
};

/**
 * The record with `value` at `key`, in the place of the old value, or without `key` when `value` is
 * undefined. Undefined when no key stays, so the file does not keep an empty map.
 */
const withKey = <Value>(
  record: Readonly<Record<string, Value>> | undefined,
  key: string,
  value: Value | undefined,
): Record<string, Value> | undefined => {
  const next: Record<string, Value> = {};
  for (const [current, currentValue] of Object.entries(record ?? {}))
    if (current !== key) next[current] = currentValue;
    else if (value !== undefined) next[current] = value;
  if (value !== undefined && !(key in next)) next[key] = value;
  return Object.keys(next).length === 0 ? undefined : next;
};

/** The file without the fields that hold undefined. */
const withoutUndefined = (file: SharedRepoSettingsFile): SharedRepoSettingsFile => {
  const next = { ...file };
  // SAFETY: Object.keys of a copy of the file lists only fields of the file.
  for (const field of Object.keys(next) as (keyof SharedRepoSettingsFile)[])
    if (next[field] === undefined) delete next[field];
  return next;
};

/** The optional text fields of a model that a settings form keeps as empty text. */
const OPTIONAL_MODEL_FIELDS = ["variant", "profileId", "speed"] as const;

const isModelSetting = (name: SharedSettingName) =>
  name === "defaultModel" || name === "namingModel" || name === "agentDefaults";

/**
 * The value in the form of the file. A settings form keeps an unset model variant, profile, or
 * speed as empty text, and the file leaves it out, as a local save does.
 */
const fileValueOf = (
  target: SharedSettingTarget,
  value: SharedSettingValue | undefined,
): SharedSettingValue | undefined => {
  if (value === undefined || !isModelSetting(target.name)) return value;
  // SAFETY: a model setting holds an AgentModelDefault or a NamingModel, both plain objects.
  const model = { ...(value as AgentModelDefault) };
  for (const field of OPTIONAL_MODEL_FIELDS) if (model[field] === "") delete model[field];
  return model;
};

/**
 * The file with `value` for a shared setting, or without the setting when `value` is undefined.
 * An entry of a repository workflow of `workspaceId` goes to its `workflowSettings`, and a map that
 * becomes empty leaves the file.
 */
export const withSharedSettingFileValue = (
  file: SharedRepoSettingsFile,
  workspaceId: string,
  target: SharedSettingTarget,
  rawValue: SharedSettingValue | undefined,
): SharedRepoSettingsFile => {
  const value = fileValueOf(target, rawValue);
  if (!("entry" in target))
    // SAFETY: `value` is the value of `target.name`, the form that SharedSettingValues gives it.
    return withoutUndefined({ ...file, [target.name]: value } as SharedRepoSettingsFile);
  if (target.name === "environment") {
    const variable =
      value === undefined ? undefined : workspaceEnvironmentSchema.valueType.parse(value);
    return withoutUndefined({
      ...file,
      environment: withKey(file.environment, target.entry, variable),
    });
  }
  if (target.name === "actions") {
    // SAFETY: `value` is the value of `target.name`, the form that SharedSettingValues gives it.
    const actions = withListAction(
      file.actions ?? [],
      target.entry,
      value as RepoAction | undefined,
    );
    return withoutUndefined({ ...file, actions: actions.length > 0 ? actions : undefined });
  }
  const { workflowId, key } = fileLocationOf(workspaceId, target.name, target.entry);
  if (workflowId === null)
    return withoutUndefined({
      ...file,
      [target.name]: withKeyedEntry(file, target.name, key, value),
    });
  const settings: SharedWorkflowSettings = {
    ...file.workflowSettings?.[workflowId],
    [target.name]: withKeyedEntry(file.workflowSettings?.[workflowId], target.name, key, value),
  };
  const hasSettings = SHARED_MAP_SETTING_NAMES.some((name) => settings[name] !== undefined);
  return withoutUndefined({
    ...file,
    workflowSettings: withKey(
      file.workflowSettings,
      workflowId,
      hasSettings ? withoutUndefinedSettings(settings) : undefined,
    ),
  });
};

const withoutUndefinedSettings = (settings: SharedWorkflowSettings): SharedWorkflowSettings =>
  Object.fromEntries(Object.entries(settings).filter(([, entries]) => entries !== undefined));

type SharedConfig = Pick<RepoConfig, SharedSettingField>;

/** The value of a shared setting in a repository config, or undefined when the config has none. */
export const sharedSettingConfigValue = (
  config: SharedConfig,
  target: SharedSettingTarget,
): SharedSettingValue | undefined => {
  if (target.name === "actions") return config.actions.items.find(({ id }) => id === target.entry);
  if ("entry" in target) return config[target.name][target.entry];
  if (target.name === "beforeWorktreeRemoval") return config.hooks.beforeWorktreeRemoval;
  return config[SHARED_SETTING_FIELDS[target.name]];
};

/** The config with `value` for a shared setting, or without it when `value` is undefined. */
export const withSharedSettingConfigValue = <Config extends SharedConfig>(
  config: Config,
  target: SharedSettingTarget,
  value: SharedSettingValue | undefined,
): Config => {
  if (target.name === "actions")
    // SAFETY: `value` is the value of `target.name`, the form that SharedSettingValues gives it.
    return {
      ...config,
      actions: withLocalAction(config.actions, target.entry, value as RepoAction | undefined),
    };
  if ("entry" in target) {
    const { [target.entry]: _removed, ...rest } = config[target.name];
    return {
      ...config,
      [target.name]: value === undefined ? rest : { ...rest, [target.entry]: value },
    };
  }
  if (target.name === "beforeWorktreeRemoval")
    return { ...config, hooks: { ...config.hooks, beforeWorktreeRemoval: value ?? [] } };
  const next = { ...config, [target.name]: value };
  if (value === undefined) delete next[target.name];
  return next;
};

/** One entry of a map setting of a settings file, with its host key and its value. */
export type SharedFileEntry = {
  [Name in SharedMapSettingName]: {
    readonly name: Name;
    /** The host key, as the repository config keys the entry. */
    readonly entry: string;
    readonly value: SharedSettingValues[Name];
    /** The path of the entry in the file, such as `workflowSettings.review.agentDefaults.qa`. */
    readonly field: string;
    /** The repository workflow that holds the entry, and the bundled role that it names. */
    readonly workflow: {
      readonly authoredWorkflowId: string;
      readonly authoredRoleId: string | null;
    } | null;
  };
}[SharedMapSettingName];

/** A file entry that names no host key. It stays in the file and has no effect. */
export type UnmappedSharedFileEntry = { readonly field: string; readonly message: string };

/**
 * A top-level entry that names a repository workflow or role of another workspace. Workspace IDs
 * belong to one host, so the file of this checkout cannot hold it: a read ignores it, and a write
 * refuses it.
 */
export type ForeignSharedFileEntry = {
  readonly name: SharedMapSettingName;
  readonly entry: string;
  readonly field: string;
};

/** The map entries of a settings file, and the entries that name no host key. */
export type SharedFileEntries = {
  readonly entries: SharedFileEntry[];
  readonly unmapped: UnmappedSharedFileEntry[];
  readonly foreign: ForeignSharedFileEntry[];
};

/** The workspace of the repository workflow or role that a host key names, or null for another key. */
const repositoryWorkspaceOf = (name: SharedMapSettingName, entry: string): string | null => {
  const ownerId = name === "agentDefaults" ? entry : parsePromptOverrideKey(entry)?.ownerId;
  if (ownerId === undefined) return null;
  return (
    (parseRepositoryRoleId(ownerId) ?? parseRepositoryWorkflowId(ownerId))?.workspaceId ?? null
  );
};

/**
 * The entries of the map settings of a settings file with their host keys: the top-level entries,
 * then the entries of each repository workflow in file order. A top-level entry of a repository
 * workflow or role of another workspace is foreign, not an entry. The actions are not map entries.
 */
export const sharedFileEntries = (
  workspaceId: string,
  file: SharedRepoSettingsFile,
): SharedFileEntries => {
  const entries: SharedFileEntry[] = [];
  const foreign: ForeignSharedFileEntry[] = [];
  for (const { key, path, ...entry } of typedEntriesOf(file)) {
    const field = `${entry.name}.${path}`;
    const owner = repositoryWorkspaceOf(entry.name, key);
    if (owner !== null && owner !== workspaceId)
      foreign.push({ name: entry.name, entry: key, field });
    else entries.push({ ...entry, entry: key, field, workflow: null });
  }
  const unmapped: UnmappedSharedFileEntry[] = [];
  for (const [authoredWorkflowId, settings] of Object.entries(file.workflowSettings ?? {}))
    for (const { key, path, ...entry } of typedEntriesOf(settings)) {
      const field = `workflowSettings.${authoredWorkflowId}.${entry.name}.${path}`;
      const host = hostKeyOf(workspaceId, authoredWorkflowId, entry.name, key);
      if (!host) {
        unmapped.push({
          field,
          message: `The key names no prompt of repository workflow "${authoredWorkflowId}" or its bundled roles. Move it to the top-level settings.`,
        });
        continue;
      }
      entries.push({
        ...entry,
        entry: host.entry,
        field,
        workflow: { authoredWorkflowId, authoredRoleId: host.authoredRoleId },
      });
    }
  return { entries, unmapped, foreign };
};
