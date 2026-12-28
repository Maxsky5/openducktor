import {
  DEFAULT_BRANCH_PREFIX,
  effectiveDefaultActionId,
  type LocalCheckoutValues,
  type MachineValues,
  SHARED_SETTINGS_FILE_PATH,
  isSharedCommandSetting,
  SHARED_WORKFLOWS_DIRECTORY,
  repositoryRoleId,
  repositoryWorkflowId,
  sharedFileEntries,
  sharedScalarSettingValue,
  sharedSettingKey,
  type RepoConfig,
  type SharedCommandsReview,
  type SharedFileEntry,
  type SharedFileProblem,
  type SharedFilesTrust,
  type SharedMapSettingName,
  type SharedRepoSettingsFile,
  type SharedScalarSettingName,
  type SharedScalarSettingValue,
  type SharedSettingName,
  type SharedSettingSource,
  type RepoAction,
  type SharedSettingSourceRow,
  type SharedSettingsFileState,
  type SharedWorkflowFileReview,
} from "@openducktor/contracts";
import { settingOwnersOf, type WorkflowSettingsSource } from "../../config/workflow-settings";

type MapValues = Pick<RepoConfig, SharedMapSettingName>;

/** Shared values in the host form: the list fields of the file and map entries with host IDs. */
type SharedValues = Omit<
  SharedRepoSettingsFile,
  "version" | "workflowSettings" | SharedMapSettingName
> &
  MapValues;

/** The settings file of a checkout and the commands that trust covers. See `sharedCommandsOf`. */
export type CheckoutSharedSettings = {
  readonly state: SharedSettingsFileState;
  readonly commands: SharedCommandsReview;
};

/** A file entry without an owner on this host. It stays in the file and has no effect. */
type InactiveSharedEntry = { readonly field: string; readonly message: string };

/** The host owners that the review checks the file entries against. */
export type SharedEntryOwners = {
  readonly source: WorkflowSettingsSource;
  readonly workflows: readonly SharedWorkflowFileReview[];
};

/**
 * The file values with host keys. `unmapped` lists the entries that name no host key, and
 * `unowned` the entries whose owner this host lacks. The mapping checks owners only when it has
 * them.
 */
type SharedValuesMapping = {
  readonly values: SharedValues;
  readonly unmapped: InactiveSharedEntry[];
  readonly unowned: InactiveSharedEntry[];
};

export type SharedSettingsResolution = {
  readonly config: RepoConfig;
  /** The keys of the explicit local overrides. */
  readonly overrides: ReadonlySet<string>;
  /** The source of each scalar setting and each keyed entry, in the order of the file fields. */
  readonly sources: readonly SharedSettingSourceRow[];
  readonly blocked: {
    readonly names: SharedSettingName[];
    readonly problem: SharedFileProblem;
  } | null;
  /** The file entries that have no effect on this host. Owner checks run only with `owners`. */
  readonly inactive: readonly InactiveSharedEntry[];
};

/** Why a file entry of a repository workflow or role of another workspace has no effect. */
const FOREIGN_ENTRY_MESSAGE =
  "It names a repository workflow of another workspace of this computer. Remove it from the file.";

/** The owner checks of the file entries, from the host owners. */
const entryChecksOf = (workspaceId: string, { source, workflows }: SharedEntryOwners) => {
  const owners = settingOwnersOf(source);
  const valid = new Map(
    workflows.flatMap((review) =>
      review.state === "valid" ? [[review.authoredWorkflowId, review] as const] : [],
    ),
  );
  // Tasks keep the stored version of a repository workflow, so a stored version owns its settings
  // as the current file does, also after the file leaves the checkout.
  const stored = new Set(source.latest.map(({ reference }) => reference.id));
  return {
    roles: owners.roles,
    knowsPrompt: owners.knowsPrompt,
    /** The role check of a repository workflow. Null when no valid file or task version has it. */
    bundledRoles: (authoredWorkflowId: string): ((role: string) => boolean) | null => {
      const workflow = valid.get(authoredWorkflowId);
      if (!workflow && !stored.has(repositoryWorkflowId(workspaceId, authoredWorkflowId)))
        return null;
      const fileRoles = new Set(workflow?.roles.map(({ id }) => id));
      return (role) =>
        fileRoles.has(role) ||
        owners.roles.has(repositoryRoleId(workspaceId, authoredWorkflowId, role));
    },
  };
};
type EntryChecks = ReturnType<typeof entryChecksOf>;

/** Lists the file entries whose workflow, role, or prompt this host lacks. */
const checkOwners = (
  file: SharedRepoSettingsFile,
  entries: readonly SharedFileEntry[],
  checks: EntryChecks,
  unowned: InactiveSharedEntry[],
) => {
  for (const entry of entries) {
    if (entry.workflow) continue;
    if (entry.name === "agentDefaults" && !checks.roles.has(entry.entry))
      unowned.push({
        field: entry.field,
        message: `This host has no role "${entry.entry}". The model default applies when a host adds the role.`,
      });
    if (entry.name !== "agentDefaults" && !checks.knowsPrompt(entry.entry))
      unowned.push({
        field: entry.field,
        message: "No workflow or role of this host has this prompt.",
      });
  }
  for (const authoredWorkflowId of Object.keys(file.workflowSettings ?? {})) {
    const bundles = checks.bundledRoles(authoredWorkflowId);
    if (!bundles) {
      unowned.push({
        field: `workflowSettings.${authoredWorkflowId}`,
        message: `No valid file in ${SHARED_WORKFLOWS_DIRECTORY} and no task version has workflow ID "${authoredWorkflowId}".`,
      });
      continue;
    }
    for (const { name, field, workflow } of entries) {
      const role = workflow?.authoredWorkflowId === authoredWorkflowId && workflow.authoredRoleId;
      if (!role || bundles(role)) continue;
      const builtIn =
        name === "agentDefaults" ? " Put built-in roles in the top-level agentDefaults." : "";
      unowned.push({
        field,
        message: `Workflow "${authoredWorkflowId}" bundles no role "${role}".${builtIn}`,
      });
    }
  }
};

/**
 * The file values with host keys. Settings of repository workflows map to their host IDs. With
 * `checks`, the mapping also lists the entries whose owner this host lacks.
 */
const sharedValuesOf = (
  workspaceId: string,
  file: SharedRepoSettingsFile,
  checks: EntryChecks | undefined,
): SharedValuesMapping => {
  const mapped = sharedFileEntries(workspaceId, file);
  const { entries } = mapped;
  const unmapped = [
    ...mapped.unmapped,
    ...mapped.foreign.map(({ field }) => ({ field, message: FOREIGN_ENTRY_MESSAGE })),
  ];
  const unowned: InactiveSharedEntry[] = [];
  if (checks) checkOwners(file, entries, checks, unowned);
  const {
    version: _version,
    workflowSettings: _workflowSettings,
    agentDefaults: _agentDefaults,
    promptOverrides: _promptOverrides,
    promptAppends: _promptAppends,
    ...scalars
  } = file;
  const values: SharedValues = {
    ...scalars,
    agentDefaults: {},
    promptOverrides: {},
    promptAppends: {},
  };
  for (const entry of entries)
    if (entry.name === "agentDefaults") values.agentDefaults[entry.entry] = entry.value;
    else if (entry.name === "promptOverrides") values.promptOverrides[entry.entry] = entry.value;
    else values.promptAppends[entry.entry] = entry.value;
  return { values, unmapped, unowned };
};

type MachineSettings = {
  readonly local?: LocalCheckoutValues | undefined;
  readonly overrides?: MachineValues | undefined;
};

type ResolveContext = {
  readonly machine: MachineSettings;
  readonly overrides: Set<string>;
  readonly shared: SharedValuesMapping | null;
  readonly problem: SharedFileProblem | null;
  /** The problem of the command settings when the commands changed after the trust. */
  readonly commandsProblem: SharedFileProblem | null;
  readonly sources: SharedSettingSourceRow[];
  readonly blockedNames: SharedSettingName[];
};

/** How one scalar setting reads its shared value and writes its effective value. */
type ScalarSetting<Name extends SharedScalarSettingName> = {
  readonly shared: (values: SharedValues) => SharedScalarSettingValue<Name> | undefined;
  readonly write: (config: RepoConfig, value: SharedScalarSettingValue<Name>) => RepoConfig;
  readonly isDefault: (value: SharedScalarSettingValue<Name>) => boolean;
};

type SettingResolver = (config: RepoConfig, context: ResolveContext) => RepoConfig;

/** A scalar setting: an override keeps the local value, else a shared value replaces it. */
const scalar =
  <Name extends SharedScalarSettingName>(
    name: Name,
    setting: ScalarSetting<Name>,
  ): SettingResolver =>
  (config, context) => {
    const key = sharedSettingKey({ name });
    const localSource: SharedSettingSource = setting.isDefault(
      sharedScalarSettingValue(config, name),
    )
      ? "default"
      : "local";
    const problem =
      context.problem ?? (isSharedCommandSetting(name) ? context.commandsProblem : null);
    if (context.overrides.has(key) && (context.shared || problem)) {
      context.sources.push({ name, source: "local_override" });
      return config;
    }
    if (problem) context.blockedNames.push(name);
    const sharedValue =
      context.shared && !problem ? setting.shared(context.shared.values) : undefined;
    if (sharedValue === undefined) {
      context.sources.push({ name, source: localSource });
      return config;
    }
    context.sources.push({ name, source: "shared" });
    return setting.write(config, sharedValue);
  };

const optionalModel = <Name extends "defaultModel" | "namingModel">(
  name: Name,
  shared: ScalarSetting<Name>["shared"],
) =>
  scalar(name, {
    shared,
    write: (config, value) => {
      const next = { ...config };
      if (value === undefined) delete next[name];
      else next[name] = value;
      return next;
    },
    isDefault: (value) => value === undefined,
  });

const resolveList = (
  name: "beforeWorktreeRemoval" | "worktreeCopyPaths",
  config: RepoConfig,
  context: ResolveContext,
) => {
  const key = sharedSettingKey({ name });
  const runner = context.machine.overrides?.[name];
  const saved =
    name === "beforeWorktreeRemoval"
      ? config.hooks.beforeWorktreeRemoval
      : config.worktreeCopyPaths;
  if (runner !== undefined) {
    context.overrides.add(key);
    context.sources.push({ name, source: "runner" });
    return runner;
  }
  if (context.overrides.has(key)) {
    context.sources.push({ name, source: "server" });
    return saved;
  }
  const shared = context.shared?.values[name];
  if (
    context.problem ||
    (context.commandsProblem && isSharedCommandSetting(name) && shared !== undefined)
  ) {
    context.blockedNames.push(name);
  } else if (shared !== undefined) {
    context.sources.push({ name, source: "shared" });
    return shared;
  }
  const local = context.machine.local?.[name] ?? saved;
  context.sources.push({ name, source: local.length ? "local" : "default" });
  return local;
};

const resolveEnvironment = (config: RepoConfig, context: ResolveContext) => {
  const server = config.environment;
  const runner = context.machine.overrides?.environment ?? {};
  const shared = context.shared?.values.environment ?? {};
  const overridden = { ...server, ...runner };
  for (const entry of Object.keys(overridden))
    context.overrides.add(sharedSettingKey({ name: "environment", entry }));
  const blocked =
    context.problem ||
    (context.commandsProblem && Object.keys(shared).some((key) => !Object.hasOwn(overridden, key)));
  if (blocked) context.blockedNames.push("environment");
  const environment = blocked ? overridden : { ...shared, ...overridden };
  for (const entry of Object.keys(environment))
    context.sources.push({
      name: "environment",
      entry,
      source: Object.hasOwn(runner, entry)
        ? "runner"
        : Object.hasOwn(server, entry)
          ? "server"
          : "shared",
    });
  return environment;
};

/** Reassemble the local list in its saved order. A replacement keeps the position of its ID. */
const resolveActions: SettingResolver = (config, context) => {
  const { local, overrides } = context.machine;
  const saved = [...config.actions.items];
  const savedIds = new Set(saved.map((action) => action.id));
  for (const { position, action } of local?.actions ?? []) {
    if (!savedIds.has(action.id)) saved.splice(position, 0, action);
  }
  const runner = overrides?.actions ?? [];
  const key = (entry: string) => sharedSettingKey({ name: "actions", entry });
  const repository = context.shared?.values.actions ?? [];
  const runnerIds = new Set(runner.map(({ id }) => id));
  const serverOverrides = (entry: string) =>
    savedIds.has(entry) && context.overrides.has(key(entry));
  const blocked =
    context.problem ||
    (context.commandsProblem &&
      repository.some(({ id }) => !runnerIds.has(id) && !serverOverrides(id)));
  if (blocked) context.blockedNames.push("actions");
  const entries = new Map<string, { action: RepoAction; source: SharedSettingSource }>(
    (blocked ? [] : repository).map((action) => [action.id, { action, source: "shared" }]),
  );
  for (const action of saved) {
    const explicit = serverOverrides(action.id);
    if (explicit || !entries.has(action.id))
      entries.set(action.id, { action, source: explicit ? "server" : "local" });
  }
  for (const action of runner) {
    context.overrides.add(key(action.id));
    entries.set(action.id, { action, source: "runner" });
  }
  const items = Array.from(entries.values(), ({ action, source }) => {
    context.sources.push({ name: "actions", entry: action.id, source });
    return action;
  });
  const chosen = config.actions.defaultActionId ?? local?.defaultActionId ?? null;
  return {
    ...config,
    actions: { items, defaultActionId: effectiveDefaultActionId(items, chosen) },
  };
};

const SETTING_RESOLVERS: readonly SettingResolver[] = [
  scalar("defaultTargetBranch", {
    shared: (values) => values.defaultTargetBranch,
    write: (config, defaultTargetBranch) => ({ ...config, defaultTargetBranch }),
    isDefault: () => false,
  }),
  scalar("branchPrefix", {
    shared: (values) => values.branchPrefix,
    write: (config, branchPrefix) => ({ ...config, branchPrefix }),
    isDefault: (value) => value === DEFAULT_BRANCH_PREFIX,
  }),
  optionalModel("defaultModel", (values) => values.defaultModel),
  optionalModel("namingModel", (values) => values.namingModel),
  resolveActions,
  (config, context) => ({
    ...config,
    hooks: {
      ...config.hooks,
      beforeWorktreeRemoval: resolveList("beforeWorktreeRemoval", config, context),
    },
    worktreeCopyPaths: resolveList("worktreeCopyPaths", config, context),
    environment: resolveEnvironment(config, context),
  }),
];

/** Each entry of a keyed setting resolves alone: an override, then the shared value, then local. */
const resolveKeyed = <Value>(
  name: SharedMapSettingName,
  localEntries: Readonly<Record<string, Value>>,
  sharedEntries: Readonly<Record<string, Value>>,
  context: ResolveContext,
) => {
  if (context.problem) context.blockedNames.push(name);
  const entries = new Map<string, Value>();
  for (const entry of new Set([...Object.keys(localEntries), ...Object.keys(sharedEntries)])) {
    const key = sharedSettingKey({ name, entry });
    const localValue = localEntries[entry];
    const sharedValue = sharedEntries[entry];
    if (sharedValue !== undefined && !context.overrides.has(key)) {
      context.sources.push({ name, entry, source: "shared" });
      entries.set(entry, sharedValue);
      continue;
    }
    context.sources.push({
      name,
      entry,
      source: context.overrides.has(key) ? "local_override" : "local",
    });
    if (localValue !== undefined) entries.set(entry, localValue);
  }
  return Object.fromEntries(entries);
};

const problemOf = (state: SharedSettingsFileState): SharedFileProblem | null =>
  state.state === "invalid" || state.state === "unreadable" ? state.problem : null;

/** The problem of the command settings when the commands changed after the trust. */
const COMMANDS_CHANGED_PROBLEM: SharedFileProblem = {
  path: SHARED_SETTINGS_FILE_PATH,
  message: "The shared commands changed since you trusted this file.",
  nextAction: "Open Runners, review the commands of this repository and trust them again.",
};

/**
 * The effective repository settings. A trusted valid file supplies each setting that it defines,
 * unless the user chose a local override. An invalid or unreadable trusted file blocks each setting
 * that has no override; the blocked settings keep their local values in the result. Commands that
 * changed after the trust block only the command settings.
 */
export const resolveSharedRepoSettings = (
  local: RepoConfig,
  file: CheckoutSharedSettings,
  trust: SharedFilesTrust,
  owners?: SharedEntryOwners,
  machine: MachineSettings = {},
): SharedSettingsResolution => {
  const trusted = trust === "trusted" || trust === "commands_changed";
  const problem = trusted ? problemOf(file.state) : null;
  const commandsProblem = trust === "commands_changed" ? COMMANDS_CHANGED_PROBLEM : null;
  const mapping =
    file.state.state === "valid"
      ? sharedValuesOf(
          local.workspaceId,
          file.state.values,
          owners && entryChecksOf(local.workspaceId, owners),
        )
      : null;
  const shared = trusted ? mapping : null;
  const context: ResolveContext = {
    machine,
    overrides: new Set(local.sharedSettingOverrides ?? []),
    shared,
    problem,
    commandsProblem,
    sources: [],
    blockedNames: [],
  };

  let config = local;
  for (const resolve of SETTING_RESOLVERS) config = resolve(config, context);
  const sharedKeyed = shared?.values;
  config = {
    ...config,
    agentDefaults: resolveKeyed(
      "agentDefaults",
      local.agentDefaults,
      sharedKeyed?.agentDefaults ?? {},
      context,
    ),
    promptOverrides: resolveKeyed(
      "promptOverrides",
      local.promptOverrides,
      sharedKeyed?.promptOverrides ?? {},
      context,
    ),
    promptAppends: resolveKeyed(
      "promptAppends",
      local.promptAppends,
      sharedKeyed?.promptAppends ?? {},
      context,
    ),
  };

  // A broken file blocks every setting, so its problem covers the command settings too.
  const blockProblem = problem ?? commandsProblem;
  return {
    config,
    overrides: context.overrides,
    sources: context.sources,
    blocked: blockProblem ? { names: context.blockedNames, problem: blockProblem } : null,
    // Only the values of a trusted file map to host keys, so only a trusted file lists unmapped keys.
    inactive: shared ? [...shared.unmapped, ...shared.unowned] : (mapping?.unowned ?? []),
  };
};
