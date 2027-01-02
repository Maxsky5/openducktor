import {
  autopilotRuleKey,
  autopilotSettingsSchema,
  globalConfigSchema,
  repoConfigSchema,
  settingsSnapshotSaveInputSchema,
  settingsSnapshotSchema,
  type AutopilotSettings,
  type AutopilotSettingsPatch,
  type GlobalConfig,
  type GlobalSettingsPatch,
  type RepoConfig,
  type SettingsSnapshot,
  type SettingsSnapshotSaveInput,
  type WorkspaceSettingsPatch,
  HOST_PREFERENCE_FIELDS,
} from "./config-schemas";
import { jsonValuesEqual } from "./json-values-equal";
import {
  defaultRuntimeProfileId,
  type RuntimeProfileSettings,
  type RuntimeProfilesPatch,
  type RuntimeProfileVariable,
  type RuntimeProfileVariableInput,
} from "./runtime-profile-schemas";
import { runtimeKindSchema } from "./agent-runtime-schemas";

type PatchMode = "request" | "acknowledged";
type SettingsValue =
  | string
  | number
  | boolean
  | null
  | undefined
  | SettingsValue[]
  | SettingsObject;
type SettingsObject = { [key: string]: SettingsValue };
type Rule =
  | "replace"
  | { fields: Record<string, Rule>; rest: Rule | null }
  | { optional: Rule }
  | { keyed: Rule };

export type RuntimeProfileSecretDrafts = Readonly<Record<string, Readonly<Record<string, string>>>>;

/** Return the settings leaves that changed from the loaded baseline. */
export const diffSettingsSnapshot = (
  before: SettingsSnapshot,
  after: SettingsSnapshot,
  options?: {
    readonly pendingSecrets?: RuntimeProfileSecretDrafts | undefined;
  },
): SettingsSnapshotSaveInput => {
  const result: SettingsObject = {};
  const global = asObject(
    diff(globalRule, before, {
      ...after,
      agentRuntimes: Object.fromEntries(
        Object.entries(after.agentRuntimes).filter(
          ([kind]) => before.agentRuntimes[kind] !== undefined,
        ),
      ),
    }),
  );
  const runtimeProfiles = diffRuntimeProfiles(
    before.runtimeProfiles,
    after.runtimeProfiles,
    options?.pendingSecrets,
  );
  if (runtimeProfiles) global.runtimeProfiles = runtimeProfiles;
  if (Object.keys(global).length) result.global = global;
  const workspaces: SettingsObject = {};
  for (const [id, workspace] of Object.entries(after.workspaces)) {
    const previous = before.workspaces[id];
    if (!previous) continue;
    const { workspaceId: _workspaceId, checkouts, ...fields } = workspace;
    const edits = asObject(diff(workspaceRule, previous, fields));
    for (const { runnerId, checkout } of checkouts) {
      const prior = previous.checkouts.find((binding) => binding.runnerId === runnerId)?.checkout;
      if (!prior || !checkout) continue;
      const change = diff(checkoutRule, prior, checkout);
      if (!change) continue;
      if (edits.checkout) throw new Error("Save checkout changes for one runner at a time.");
      edits.checkout = { ...asObject(change), runnerId, expectedRepoPath: prior.repoPath };
    }
    if (Object.keys(edits).length) workspaces[id] = edits;
  }
  if (Object.keys(workspaces).length) result.workspaces = workspaces;
  const roles = asObject(
    diff(rolesRule, roleRecords(before.customAgentRoles), roleRecords(after.customAgentRoles)),
  );
  if (Object.keys(roles).length)
    result.customAgentRoles = {
      ...roles,
      create: roles.create ? Object.values(asObject(roles.create)) : undefined,
    };
  const previousRules = new Map(before.autopilot.rules.map((rule) => [ruleKey(rule), rule]));
  const rules = after.autopilot.rules.filter((rule) =>
    differs(previousRules.get(ruleKey(rule)), rule),
  );
  const autopilot: AutopilotSettingsPatch = {};
  if (before.autopilot.alwaysStartQaReviewsFresh !== after.autopilot.alwaysStartQaReviewsFresh)
    autopilot.alwaysStartQaReviewsFresh = after.autopilot.alwaysStartQaReviewsFresh;
  if (rules.length) autopilot.rules = rules;
  if (Object.keys(autopilot).length) result.autopilot = autopilot;
  return settingsSnapshotSaveInputSchema.parse(result);
};

/** Keep original records for pending updates whose saved target was removed. */
export const retainSettingsSnapshotUpdateTargets = (
  baseline: SettingsSnapshot,
  draft: SettingsSnapshot,
  fresh: SettingsSnapshot,
): SettingsSnapshot => {
  const roles = retainUpdateTargets(
    rolesRule,
    roleRecords(baseline.customAgentRoles),
    roleRecords(draft.customAgentRoles),
    roleRecords(fresh.customAgentRoles),
  );
  const currentRoleIds = new Set(fresh.customAgentRoles.map((role) => role.id));
  const retainedRuntimeProfiles = retainRuntimeProfileUpdateTargets(
    baseline.runtimeProfiles,
    draft.runtimeProfiles,
    fresh.runtimeProfiles,
  );
  const retainedGlobal = {
    ...retainUpdateTargets(globalRule, baseline, draft, fresh),
    workspaces: retainUpdateTargets(
      keyed(workspaceRule),
      baseline.workspaces,
      draft.workspaces,
      fresh.workspaces,
    ),
    customAgentRoles: [
      ...fresh.customAgentRoles,
      ...baseline.customAgentRoles.filter(
        (role) => !currentRoleIds.has(role.id) && roles[role.id] !== undefined,
      ),
    ],
  };
  if (retainedRuntimeProfiles !== undefined) {
    retainedGlobal.runtimeProfiles = retainedRuntimeProfiles;
  }
  for (const [id, previous] of Object.entries(baseline.workspaces)) {
    const edits = draft.workspaces[id];
    const current = retainedGlobal.workspaces[id];
    if (!edits || !current || !differs(previous.checkouts, edits.checkouts)) continue;
    const rows = new Map(current.checkouts.map((row) => [row.runnerId, row]));
    for (const prior of previous.checkouts) {
      const row = edits.checkouts.find((item) => item.runnerId === prior.runnerId);
      if (!row || !differs(prior, row)) continue;
      if (rows.get(prior.runnerId)?.checkout?.repoPath !== prior.checkout?.repoPath)
        rows.set(prior.runnerId, prior);
    }
    retainedGlobal.workspaces[id] = { ...current, checkouts: [...rows.values()] };
  }
  return retainedGlobal;
};

/** Apply confirmed leaves after a full or partial save. */
export const applySettingsSnapshotPatch = (
  current: SettingsSnapshot,
  input: SettingsSnapshotSaveInput,
  acknowledged: { preferences: boolean },
): SettingsSnapshot => {
  const global: GlobalSettingsPatch | undefined = acknowledged.preferences
    ? input.global
    : Object.fromEntries(
        Object.entries(input.global ?? {}).filter(
          ([key]) => !Object.hasOwn(HOST_PREFERENCE_FIELDS, key),
        ),
      );
  const next = asObject(applyGlobal(current, global, "acknowledged"));
  const runtimeProfiles = applyRuntimeProfiles(current.runtimeProfiles, global?.runtimeProfiles);
  // A catalog event can remove a workspace before the Save receipt arrives.
  const workspaces = Object.fromEntries(
    Object.entries(current.workspaces).map(([id, workspace]) => {
      const patch = input.workspaces?.[id];
      return [id, patch ? applyWorkspace(workspace, patch, "acknowledged") : workspace];
    }),
  );
  if (runtimeProfiles !== undefined) {
    next.runtimeProfiles = runtimeProfiles;
  }
  return settingsSnapshotSchema.parse({
    ...next,
    workspaces,
    customAgentRoles: applyRoles(current.customAgentRoles, input.customAgentRoles, "acknowledged"),
    autopilot: applyAutopilot(current.autopilot, input.autopilot),
  });
};

export const applyGlobalSettingsPatch = (
  current: GlobalConfig,
  patch: GlobalSettingsPatch | undefined,
  mode: PatchMode,
): GlobalConfig => globalConfigSchema.parse(applyGlobal(current, patch, mode));

export const applyWorkspaceSettingsPatch = (
  current: RepoConfig,
  patch: WorkspaceSettingsPatch,
): RepoConfig => {
  return repoConfigSchema.parse(applyWorkspace(current, patch, "request"));
};

export const applyCustomAgentRoleEdits = (
  current: GlobalConfig["customAgentRoles"],
  edits: SettingsSnapshotSaveInput["customAgentRoles"],
  mode: PatchMode,
): GlobalConfig["customAgentRoles"] =>
  edits
    ? globalConfigSchema.shape.customAgentRoles.parse(applyRoles(current, edits, mode))
    : current;

export const applyAutopilotSettingsPatch = (
  current: AutopilotSettings,
  patch: AutopilotSettingsPatch | undefined,
): AutopilotSettings =>
  patch ? autopilotSettingsSchema.parse(applyAutopilot(current, patch)) : current;

const object = (fields: Record<string, Rule> = {}, rest: Rule | null = "replace"): Rule => ({
  fields,
  rest,
});
const optional = (value: Rule = "replace"): Rule => ({ optional: value });
const keyed = (value: Rule): Rule => ({ keyed: value });

const modelRule = object({
  runtimeProfileId: optional(),
  variant: optional(),
  profileId: optional(),
  speed: optional(),
});
const namingModelRule = object({ runtimeProfileId: optional(), variant: optional() });
const isModelRule = (rule: Rule): boolean => rule === modelRule || rule === namingModelRule;
const promptRule = object({ enabled: optional() });
const claudeRule = object(
  {
    permissions: optional(object({}, optional())),
    sandbox: optional(
      object(
        {
          filesystem: optional(object({}, optional())),
          network: optional(object({}, optional())),
        },
        optional(),
      ),
    ),
  },
  optional(),
);
const globalRule = object(
  {
    system: object({}, optional()),
    git: object(),
    general: object(),
    appearance: object(),
    chat: object(),
    kanban: object(),
    // A config from before one of these rules has no field for it.
    notifications: object({
      snoozeEnded: optional(),
      sessionAutoArchived: optional(),
      sessionAutoArchiveBlocked: optional(),
      runnerResourcesLow: optional(),
      routineProblem: optional(),
    }),
    reusablePrompts: "replace",
    agentRuntimes: object(
      {
        codex: object({ defaults: object(), roleOverrides: keyed(object({}, optional())) }),
        claude: object({ defaults: claudeRule, roleOverrides: keyed(claudeRule) }),
        opencode: object({ defaults: object(), roleOverrides: keyed(object()) }),
        antigravity: object({
          defaults: object(),
          roleOverrides: keyed(object({}, optional())),
        }),
      },
      object(),
    ),
    globalPromptOverrides: keyed(promptRule),
    globalPromptAppends: keyed(object()),
  },
  null,
);
const workspaceRule = object({
  abbreviation: optional(),
  tileColor: optional(),
  defaultModel: optional(modelRule),
  namingModel: optional(namingModelRule),
  environment: object({}, optional()),
  sharedSettingOverrides: optional(),
  defaultTargetBranch: object({ remote: optional() }),
  branchAutoUpdate: object(),
  git: object({
    provider: optional(
      object({
        repository: optional(),
        settings: optional(object({}, optional())),
      }),
    ),
  }),
  hooks: object(),
  actions: "replace",
  promptOverrides: keyed(promptRule),
  promptAppends: keyed(object()),
  agentDefaults: keyed(modelRule),
});
const rolesRule = keyed(object());

const checkoutRule = object({ worktreeBasePath: optional() });
const applyWorkspace = (
  workspace: SettingsSnapshot["workspaces"][string],
  patch: WorkspaceSettingsPatch,
  mode: PatchMode,
) => {
  const { checkout, defaultActionId, ...fields } = patch;
  const next = asObject(apply(workspaceRule, workspace, fields, mode));
  if (defaultActionId) next.actions = { ...asObject(next.actions), defaultActionId };
  if (!checkout) return next;
  const { runnerId, expectedRepoPath, overrides: _overrides, ...changes } = checkout;
  next.checkouts = workspace.checkouts.map((binding) => {
    if (binding.runnerId !== runnerId || binding.checkout?.repoPath !== expectedRepoPath)
      return binding;
    return { runnerId, checkout: apply(checkoutRule, binding.checkout, changes, mode) };
  });
  return next;
};

// SAFETY: The public settings schemas validate all values and patch object shapes.
const asObject = (value: SettingsValue): SettingsObject => (value ?? {}) as SettingsObject;
const differs = (before: SettingsValue, after: SettingsValue): boolean =>
  !jsonValuesEqual(before, after);

const retainUpdateTargets = <Value extends SettingsValue>(
  rule: Rule,
  baseline: Value,
  draft: Value,
  fresh: Value,
): Value => {
  if (
    rule === "replace" ||
    !differs(baseline, draft) ||
    baseline === undefined ||
    draft === undefined ||
    fresh === undefined
  )
    return fresh;
  if ("optional" in rule) return retainUpdateTargets(rule.optional, baseline, draft, fresh);
  const prior = asObject(baseline);
  const edited = asObject(draft);
  const next = { ...asObject(fresh) };
  if ("keyed" in rule) {
    for (const [key, previous] of Object.entries(prior)) {
      if (edited[key] === undefined || !differs(previous, edited[key])) continue;
      next[key] =
        next[key] === undefined
          ? previous
          : retainUpdateTargets(rule.keyed, previous, edited[key], next[key]);
    }
  } else {
    for (const key of Object.keys(next)) {
      const child = Object.hasOwn(rule.fields, key) ? rule.fields[key] : rule.rest;
      if (child) next[key] = retainUpdateTargets(child, prior[key], edited[key], next[key]);
    }
  }
  // SAFETY: Each rule keeps the settings shape and restores only original record values.
  return next as Value;
};

const diff = (rule: Rule, before: SettingsValue, after: SettingsValue): SettingsValue => {
  if (!differs(before, after)) return undefined;
  if (rule === "replace") return after;
  if ("optional" in rule)
    return after === undefined
      ? { type: "clear" }
      : { type: "set", value: diff(rule.optional, before, after) ?? {} };
  const prior = asObject(before);
  const next = asObject(after);
  const edits: SettingsObject = {};
  if ("keyed" in rule) {
    const create: SettingsObject = {};
    const update: SettingsObject = {};
    const remove = Object.keys(prior).filter((key) => next[key] === undefined);
    for (const [key, value] of Object.entries(next)) {
      if (value === undefined) continue;
      if (prior[key] === undefined) create[key] = value;
      else if (differs(prior[key], value)) update[key] = diff(rule.keyed, prior[key], value) ?? {};
    }
    if (Object.keys(create).length) edits.create = create;
    if (Object.keys(update).length) edits.update = update;
    if (remove.length) edits.remove = remove;
  } else {
    const keys = rule.rest ? Object.keys({ ...prior, ...next }) : Object.keys(rule.fields);
    for (const key of keys) {
      const child = Object.hasOwn(rule.fields, key) ? rule.fields[key] : rule.rest;
      if (!child) continue;
      const edit = diff(child, prior[key], next[key]);
      if (edit !== undefined) edits[key] = edit;
    }
  }
  return Object.keys(edits).length ? edits : undefined;
};

const apply = (
  rule: Rule,
  current: SettingsValue,
  patch: SettingsValue,
  mode: PatchMode,
): SettingsValue => {
  if (patch === undefined) return current;
  if (rule === "replace") return patch;
  const edits = asObject(patch);
  if ("optional" in rule)
    return edits.type === "clear" ? undefined : apply(rule.optional, current, edits.value, mode);
  const next = { ...asObject(current) };
  if ("keyed" in rule) {
    const touched = new Set<string>();
    const touch = (key: string) => {
      if (touched.has(key)) throw new Error(`Settings record ${key} has more than one edit.`);
      touched.add(key);
    };
    for (const [key, value] of Object.entries(asObject(edits.create))) {
      touch(key);
      if (next[key] !== undefined) {
        if (mode === "acknowledged") continue;
        throw new Error(`Settings record ${key} already exists. Reload settings and retry.`);
      }
      next[key] = value;
    }
    for (const [key, edit] of Object.entries(asObject(edits.update))) {
      touch(key);
      if (next[key] === undefined) {
        if (mode === "acknowledged") continue;
        throw new Error(`Settings record ${key} no longer exists. Reload settings and retry.`);
      }
      next[key] = apply(rule.keyed, next[key], edit, mode);
    }
    // SAFETY: The keyed edit schema validates remove as a string array.
    for (const key of (edits.remove ?? []) as string[]) {
      touch(key);
      delete next[key];
    }
  } else {
    for (const [key, edit] of Object.entries(edits)) {
      const child = Object.hasOwn(rule.fields, key) ? rule.fields[key] : rule.rest;
      if (!child || edit === undefined) continue;
      const value = apply(child, next[key], edit, mode);
      if (value === undefined) delete next[key];
      else next[key] = value;
    }
    if (isModelRule(rule)) {
      const priorKind = asObject(current).runtimeKind;
      const nextKind = next.runtimeKind;
      const parsedNextKind = runtimeKindSchema.safeParse(nextKind);
      if (
        parsedNextKind.success &&
        edits.runtimeKind !== undefined &&
        edits.runtimeProfileId === undefined &&
        priorKind !== undefined &&
        priorKind !== parsedNextKind.data &&
        next.runtimeProfileId !== undefined
      ) {
        next.runtimeProfileId = defaultRuntimeProfileId(parsedNextKind.data);
      }
    }
  }
  return next;
};

const applyGlobal = (
  current: GlobalConfig | SettingsSnapshot,
  patch: GlobalSettingsPatch | undefined,
  mode: PatchMode,
): SettingsValue => {
  for (const kind of Object.keys(patch?.agentRuntimes ?? {}))
    if (!current.agentRuntimes[kind])
      throw new Error(`Runtime ${kind} is no longer configured. Reload settings and retry.`);
  return apply(globalRule, current, patch, mode);
};

const roleRecords = (
  roles: GlobalConfig["customAgentRoles"],
): Record<string, GlobalConfig["customAgentRoles"][number]> =>
  Object.fromEntries(roles.map((role) => [role.id, role]));
const applyRoles = (
  current: GlobalConfig["customAgentRoles"],
  edits: SettingsSnapshotSaveInput["customAgentRoles"],
  mode: PatchMode,
): SettingsValue[] => {
  if (!edits) return current;
  if (new Set(edits.create?.map((role) => role.id)).size !== (edits.create?.length ?? 0))
    throw new Error("Custom Agent Role IDs must be unique.");
  return Object.values(
    asObject(
      apply(
        rolesRule,
        roleRecords(current),
        { ...edits, create: roleRecords(edits.create ?? []) },
        mode,
      ),
    ),
  );
};

const ruleKey = (rule: AutopilotSettings["rules"][number]): string =>
  autopilotRuleKey(rule.workflowId, rule.eventId);
const applyAutopilot = (
  current: AutopilotSettings,
  patch: AutopilotSettingsPatch | undefined,
): AutopilotSettings => {
  if (!patch) return current;
  const rules = new Map(current.rules.map((rule) => [ruleKey(rule), rule]));
  const touched = new Set<string>();
  for (const rule of patch.rules ?? []) {
    const key = ruleKey(rule);
    if (touched.has(key))
      throw new Error(`Autopilot rule ${rule.workflowId}/${rule.eventId} has more than one edit.`);
    touched.add(key);
    rules.set(key, rule);
  }
  return {
    alwaysStartQaReviewsFresh: patch.alwaysStartQaReviewsFresh ?? current.alwaysStartQaReviewsFresh,
    rules: [...rules.values()],
  };
};

const toVariableInput = (
  profileId: string,
  entry: RuntimeProfileVariable,
  pendingSecrets?: RuntimeProfileSecretDrafts,
): RuntimeProfileVariableInput => {
  if (!entry.secret) return entry;
  const profileSecrets = pendingSecrets?.[profileId];
  if (profileSecrets && Object.hasOwn(profileSecrets, entry.name)) {
    return { name: entry.name, secret: true, value: profileSecrets[entry.name] ?? "" };
  }
  return { name: entry.name, secret: true, keep: true };
};

const toStoredVariable = (entry: RuntimeProfileVariableInput): RuntimeProfileVariable =>
  entry.secret ? { name: entry.name, secret: true } : entry;

const diffRuntimeProfiles = (
  before: readonly RuntimeProfileSettings[] | undefined,
  after: readonly RuntimeProfileSettings[] | undefined,
  pendingSecrets?: RuntimeProfileSecretDrafts,
): RuntimeProfilesPatch | undefined => {
  if (!before || !after) return undefined;
  const beforeById = new Map(before.map((profile) => [profile.id, profile]));
  const afterIds = new Set(after.map((profile) => profile.id));
  const create: NonNullable<RuntimeProfilesPatch["create"]> = [];
  const update: NonNullable<RuntimeProfilesPatch["update"]> = [];
  const remove = before.filter((profile) => !afterIds.has(profile.id)).map((profile) => profile.id);

  for (const profile of after) {
    const previous = beforeById.get(profile.id);
    if (!previous) {
      create.push({
        runtimeKind: profile.runtimeKind,
        name: profile.name,
        enabled: profile.enabled,
        executablePath: profile.executablePath,
        loginFolder: profile.loginFolder,
        arguments: [...profile.arguments],
        ...(profile.disabledModels?.length && { disabledModels: profile.disabledModels }),
        environment: profile.environment.map((entry) =>
          toVariableInput(profile.id, entry, pendingSecrets),
        ),
      });
      continue;
    }
    const patch: NonNullable<RuntimeProfilesPatch["update"]>[number] = { id: profile.id };
    if (previous.name !== profile.name) patch.name = profile.name;
    if (previous.enabled !== profile.enabled) patch.enabled = profile.enabled;
    if (previous.executablePath !== profile.executablePath)
      patch.executablePath = profile.executablePath;
    if (previous.loginFolder !== profile.loginFolder) patch.loginFolder = profile.loginFolder;
    if (!jsonValuesEqual(previous.disabledModels ?? [], profile.disabledModels ?? []))
      patch.disabledModels = profile.disabledModels ?? [];
    if (!jsonValuesEqual(previous.arguments, profile.arguments))
      patch.arguments = [...profile.arguments];
    const hasPendingSecretUpdate = Object.keys(pendingSecrets?.[profile.id] ?? {}).length > 0;
    if (!jsonValuesEqual(previous.environment, profile.environment) || hasPendingSecretUpdate) {
      patch.environment = profile.environment.map((entry) =>
        toVariableInput(profile.id, entry, pendingSecrets),
      );
    }
    if (Object.keys(patch).length > 1) {
      update.push(patch);
    }
  }

  const edits: RuntimeProfilesPatch = {};
  if (create.length > 0) edits.create = create;
  if (update.length > 0) edits.update = update;
  if (remove.length > 0) edits.remove = remove;
  return Object.keys(edits).length > 0 ? edits : undefined;
};

const retainRuntimeProfileUpdateTargets = (
  baseline: readonly RuntimeProfileSettings[] | undefined,
  draft: readonly RuntimeProfileSettings[] | undefined,
  fresh: readonly RuntimeProfileSettings[] | undefined,
): RuntimeProfileSettings[] | undefined => {
  if (!fresh) return fresh;
  if (!baseline || !draft) return [...fresh];
  const draftById = new Map(draft.map((profile) => [profile.id, profile]));
  const freshIds = new Set(fresh.map((profile) => profile.id));
  const retained = baseline.filter((profile) => {
    if (freshIds.has(profile.id)) return false;
    const edited = draftById.get(profile.id);
    return edited !== undefined && !jsonValuesEqual(profile, edited);
  });
  return [...fresh, ...retained];
};

const applyRuntimeProfiles = (
  current: readonly RuntimeProfileSettings[] | undefined,
  patch: RuntimeProfilesPatch | undefined,
): RuntimeProfileSettings[] | undefined => {
  if (!current || !patch) return current ? [...current] : undefined;
  const byId = new Map(current.map((profile) => [profile.id, { ...profile }]));
  for (const edit of patch.update ?? []) {
    const existing = byId.get(edit.id);
    if (!existing) continue;
    const updated: RuntimeProfileSettings = { ...existing };
    if (edit.name !== undefined) updated.name = edit.name;
    if (edit.enabled !== undefined) updated.enabled = edit.enabled;
    if (edit.executablePath !== undefined) updated.executablePath = edit.executablePath;
    if (edit.loginFolder !== undefined) updated.loginFolder = edit.loginFolder;
    if (edit.arguments !== undefined) updated.arguments = [...edit.arguments];
    if (edit.disabledModels !== undefined) {
      if (edit.disabledModels.length) updated.disabledModels = edit.disabledModels;
      else delete updated.disabledModels;
    }
    if (edit.environment !== undefined) {
      updated.environment = edit.environment.map(toStoredVariable);
    }
    byId.set(edit.id, updated);
  }
  for (const id of patch.remove ?? []) byId.delete(id);
  for (const [index, created] of (patch.create ?? []).entries()) {
    const id = `acknowledged-create-${index}`;
    byId.set(id, {
      id,
      runtimeKind: created.runtimeKind,
      name: created.name,
      enabled: created.enabled,
      executablePath: created.executablePath,
      loginFolder: created.loginFolder,
      arguments: [...created.arguments],
      ...(created.disabledModels?.length && { disabledModels: created.disabledModels }),
      environment: created.environment.map(toStoredVariable),
    });
  }
  return [...byId.values()];
};
