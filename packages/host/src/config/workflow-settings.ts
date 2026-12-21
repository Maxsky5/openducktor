import {
  AGENT_NOTIFICATION_KIND_VALUES,
  DEFAULT_SNOOZE_ENDED_NOTIFICATION_SETTING,
  DEFAULT_SESSION_AUTO_ARCHIVED_NOTIFICATION_SETTING,
  DEFAULT_SESSION_AUTO_ARCHIVE_BLOCKED_NOTIFICATION_SETTING,
  DEFAULT_TASK_NOTIFICATION_KIND_SETTINGS,
  ROLE_INSTRUCTIONS_PROMPT_ID,
  TASK_NOTIFICATION_KIND_VALUES,
  autopilotRuleKey,
  isRepositoryScopedId,
  isRepositoryScopedIdOf,
  parsePromptOverrideKey,
  type AgentRoleDefinition,
  type AutopilotRule,
  type NotificationKindSetting,
  type NotificationSettings,
  type SharedMapSettingName,
} from "@openducktor/contracts";
import {
  BUILTIN_WORKFLOW_ID,
  NAMING_PROMPT_KEYS,
  namingPromptLayerProblem,
  type PromptSettingsLayers,
  type TaskWorkflow,
} from "@openducktor/workflows";
import { HostValidationError } from "../effect/host-errors";
import type { GlobalSettings, ServerConfig, ServerRepoConfig } from "../ports/settings-config-port";
import { settingEntryText } from "./setting-entry-text";

/**
 * The owners of workflow settings: the latest version of each workflow, the built-in workflow
 * first, and the host role catalog. A save checks keys against them. A read accepts a key when its
 * owner exists, because prompt, Autopilot, and notification settings apply by ID to every version.
 */
export type WorkflowSettingsSource = {
  readonly latest: readonly TaskWorkflow[];
  readonly roles: readonly AgentRoleDefinition[];
};

/** The workflow-keyed settings that the saved settings already hold. */
export type SavedWorkflowSettingKeys = {
  readonly prompts: ReadonlySet<string>;
  /** The saved role defaults, as JSON arrays of the workspace ID and the role ID. */
  readonly roleDefaults: ReadonlySet<string>;
  readonly notificationKinds: ReadonlySet<string>;
  /** The roles that the saved settings already give a read-only Codex sandbox. */
  readonly codexReadOnlyRoles: ReadonlySet<string>;
  /** The saved action IDs of each saved rule, by rule key. */
  readonly autopilotRules: ReadonlyMap<string, ReadonlySet<string>>;
};

/**
 * A read accepts every key of an existing owner. A save checks new keys against the latest version
 * and keeps the keys that the saved settings already hold, because a key of an older version or of
 * a deleted workflow stays in the saved settings and the user cannot remove it.
 */
export type WorkflowSettingsMode = "read" | { readonly saved: SavedWorkflowSettingKeys };

/** The workflow-keyed settings of saved settings, so that a save keeps the keys of older versions. */
export const savedWorkflowSettingKeys = (config: ServerConfig): SavedWorkflowSettingKeys => ({
  prompts: new Set([
    ...Object.keys(config.globalPromptOverrides),
    ...Object.keys(config.globalPromptAppends),
    ...Object.values(config.workspaces).flatMap((workspace) => [
      ...Object.keys(workspace.promptOverrides),
      ...Object.keys(workspace.promptAppends),
    ]),
  ]),
  roleDefaults: new Set(
    Object.values(config.workspaces).flatMap((workspace) =>
      Object.keys(workspace.agentDefaults).map((role) =>
        JSON.stringify([workspace.workspaceId, role]),
      ),
    ),
  ),
  notificationKinds: new Set(Object.keys(config.notifications.kinds)),
  codexReadOnlyRoles: new Set(
    Object.entries(config.agentRuntimes.codex.roleOverrides).flatMap(([role, override]) =>
      override?.sandboxMode === "read-only" ? [role] : [],
    ),
  ),
  autopilotRules: new Map(
    config.autopilot.rules.map((rule) => [
      autopilotRuleKey(rule.workflowId, rule.eventId),
      new Set(rule.actionIds),
    ]),
  ),
});

const invalid = (field: string, message: string): never => {
  throw new HostValidationError({ field, message });
};

const requireKnownKeys = (
  keys: Iterable<string>,
  known: ReadonlySet<string>,
  field: string,
  kind: string,
) => {
  for (const key of keys) {
    if (!known.has(key)) {
      invalid(
        `${field}.${key}`,
        `Unknown ${kind} "${key}" at ${field}. Use one of the task workflows or roles of this host.`,
      );
    }
  }
};

/** Rejects a naming prompt layer with a placeholder that the naming request cannot fill. */
const requireValidNamingPromptLayers = (
  layers: PromptSettingsLayers,
  scope: "global" | "repository",
  field: string,
) => {
  for (const key of NAMING_PROMPT_KEYS) {
    const problem = namingPromptLayerProblem(key, layers, scope);
    if (problem !== undefined) invalid(`${field}.${key}`, problem);
  }
};

const ids = <Item extends { id: string }>(items: readonly Item[]) => items.map(({ id }) => id);

const hostOwners = (source: WorkflowSettingsSource, mode: WorkflowSettingsMode) => {
  const notificationDefaults: Record<string, NotificationKindSetting> = {};
  for (const workflow of source.latest) {
    for (const [kind, setting] of Object.entries(workflow.notificationDefaults())) {
      if (setting && !(kind in notificationDefaults)) notificationDefaults[kind] = setting;
    }
  }
  const workflows = new Map(source.latest.map((workflow) => [workflow.definition.id, workflow]));
  /** A custom workflow keeps the settings of the IDs that only its older versions declare. */
  const isCustom = (workflowId: string) =>
    workflowId !== BUILTIN_WORKFLOW_ID && workflows.has(workflowId);
  const acceptsAnyId = (workflowId: string) => mode === "read" && isCustom(workflowId);
  const roles = new Set(ids(source.roles));
  const promptKeys = new Set(
    source.latest.flatMap(({ prompts }) => prompts.templates.map(({ key }) => key)),
  );
  return {
    roles,
    writeRoles: new Set(
      ids(source.roles.filter(({ workspaceAccess }) => workspaceAccess === "write")),
    ),
    notificationDefaults,
    workflows,
    isCustom,
    acceptsAnyId,
    knowsPrompt: (key: string) => {
      if (NAMING_PROMPT_KEYS.has(key)) return true;
      const target = parsePromptOverrideKey(key);
      if (!target) return false;
      if (target.ownerKind === "role")
        return roles.has(target.ownerId) && target.promptId === ROLE_INSTRUCTIONS_PROMPT_ID;
      return (
        acceptsAnyId(target.ownerId) ||
        promptKeys.has(key) ||
        (mode !== "read" && workflows.has(target.ownerId) && mode.saved.prompts.has(key))
      );
    },
  };
};
type HostOwners = ReturnType<typeof hostOwners>;

/** The roles and prompt keys that settings can name on this host, as a settings read accepts them. */
export const settingOwnersOf = (source: WorkflowSettingsSource) => {
  const owners = hostOwners(source, "read");
  return { roles: owners.roles, knowsPrompt: owners.knowsPrompt };
};

const requireKnownPrompts = (keys: Iterable<string>, host: HostOwners, field: string) => {
  for (const key of keys)
    if (!host.knowsPrompt(key))
      invalid(
        `${field}.${key}`,
        `Unknown prompt "${key}" at ${field}. Use a prompt of a task workflow or role of this host.`,
      );
};

/**
 * Checks the settings that task workflows and roles key, and adds the workflow defaults of the
 * latest versions. Settings cover every workflow of the host, because the tasks of one workspace
 * can follow different workflows. A key without an owner fails, so the user fixes the setting.
 */
/**
 * Adds the default of each rule that the saved notification settings lack: a task kind, a workflow
 * kind, and each rule with its own field. A config from before a rule has no setting for it.
 */
const withNotificationDefaults = (
  notifications: NotificationSettings,
  workflowDefaults: Record<string, NotificationKindSetting>,
): NotificationSettings => ({
  ...notifications,
  kinds: {
    ...DEFAULT_TASK_NOTIFICATION_KIND_SETTINGS,
    ...workflowDefaults,
    ...notifications.kinds,
  },
  snoozeEnded: notifications.snoozeEnded ?? { ...DEFAULT_SNOOZE_ENDED_NOTIFICATION_SETTING },
  sessionAutoArchived: notifications.sessionAutoArchived ?? {
    ...DEFAULT_SESSION_AUTO_ARCHIVED_NOTIFICATION_SETTING,
  },
  sessionAutoArchiveBlocked: notifications.sessionAutoArchiveBlocked ?? {
    ...DEFAULT_SESSION_AUTO_ARCHIVE_BLOCKED_NOTIFICATION_SETTING,
  },
});

/** The saved notification settings with the default of each rule that they lack. */
export const applyNotificationDefaults = (
  notifications: NotificationSettings,
  source: WorkflowSettingsSource,
): NotificationSettings =>
  withNotificationDefaults(notifications, hostOwners(source, "read").notificationDefaults);

export const applyGlobalTaskWorkflowSettings = <Settings extends GlobalSettings>(
  config: Settings,
  source: WorkflowSettingsSource,
  mode: WorkflowSettingsMode,
): Settings => {
  const host = hostOwners(source, mode);
  for (const [kind, runtime] of Object.entries(config.agentRuntimes)) {
    if ("roleOverrides" in runtime && runtime.roleOverrides instanceof Object) {
      requireKnownKeys(
        Object.keys(runtime.roleOverrides),
        host.roles,
        `agentRuntimes.${kind}.roleOverrides`,
        "role",
      );
    }
  }
  // A save rejects a new read-only sandbox for a role whose latest version writes. A saved override
  // stays readable, because tasks on an older role version can use it. A session start checks the
  // role version of its task.
  for (const [role, override] of Object.entries(config.agentRuntimes.codex.roleOverrides)) {
    if (
      mode !== "read" &&
      !mode.saved.codexReadOnlyRoles.has(role) &&
      host.writeRoles.has(role) &&
      override?.sandboxMode === "read-only"
    ) {
      invalid(
        `agentRuntimes.codex.roleOverrides.${role}.sandboxMode`,
        `Codex ${role} role sandboxMode cannot be read-only; use workspace-write or danger-full-access.`,
      );
    }
  }
  requireKnownPrompts(Object.keys(config.globalPromptOverrides), host, "globalPromptOverrides");
  requireKnownPrompts(Object.keys(config.globalPromptAppends), host, "globalPromptAppends");
  requireValidNamingPromptLayers(
    { overrides: config.globalPromptOverrides, appends: config.globalPromptAppends },
    "global",
    "globalPromptOverrides",
  );

  if (mode !== "read")
    requireKnownKeys(
      Object.keys(config.notifications.kinds),
      new Set<string>([
        ...AGENT_NOTIFICATION_KIND_VALUES,
        ...TASK_NOTIFICATION_KIND_VALUES,
        ...Object.keys(host.notificationDefaults),
        ...mode.saved.notificationKinds,
      ]),
      "notifications.kinds",
      "notification",
    );

  const rulesByEvent = new Map(
    config.autopilot.rules.map((rule) => [autopilotRuleKey(rule.workflowId, rule.eventId), rule]),
  );
  config.autopilot.rules.forEach((rule, index) => {
    const workflow = host.workflows.get(rule.workflowId);
    if (!workflow)
      return invalid(
        `autopilot.rules.${index}.workflowId`,
        `Unknown Autopilot workflow "${rule.workflowId}". Use a published task workflow of this host.`,
      );
    if (host.acceptsAnyId(rule.workflowId)) return;
    const signal = workflow.definition.signals.find((value) => value.id === rule.eventId);
    // A saved rule and its saved actions may come from an older version; they still apply to its
    // tasks. Only new signals and actions must belong to the latest version.
    const savedActions =
      mode !== "read" && host.isCustom(rule.workflowId)
        ? mode.saved.autopilotRules.get(autopilotRuleKey(rule.workflowId, rule.eventId))
        : undefined;
    if (!signal && !savedActions) {
      invalid(
        `autopilot.rules.${index}.eventId`,
        `Unknown Autopilot event "${rule.eventId}". Use an event of the latest version of the task workflow.`,
      );
    }
    requireKnownKeys(
      rule.actionIds,
      new Set([...ids(workflow.definition.automations), ...(savedActions ?? [])]),
      `autopilot.rules.${index}.actionIds`,
      "Autopilot action",
    );
  });

  const latestRules = source.latest.flatMap((workflow) =>
    workflow.definition.signals.map(
      ({ id: eventId }): AutopilotRule =>
        rulesByEvent.get(autopilotRuleKey(workflow.definition.id, eventId)) ?? {
          workflowId: workflow.definition.id,
          eventId,
          actionIds: [],
        },
    ),
  );
  const latestRuleKeys = new Set(
    latestRules.map((rule) => autopilotRuleKey(rule.workflowId, rule.eventId)),
  );
  // Rules of signals that only older custom versions declare follow, so a save keeps them.
  const olderRules = config.autopilot.rules.filter(
    (rule) =>
      host.isCustom(rule.workflowId) &&
      !latestRuleKeys.has(autopilotRuleKey(rule.workflowId, rule.eventId)),
  );
  return {
    ...config,
    notifications: withNotificationDefaults(config.notifications, host.notificationDefaults),
    autopilot: {
      ...config.autopilot,
      rules: [...latestRules, ...olderRules],
    },
  };
};

/**
 * A new setting of a repository workflow or of its bundled role belongs to the workspace that
 * shares the workflow. Saved keys stay, as for older versions of host workflows.
 */
const requireOwnRepositoryKeys = (
  workspace: ServerRepoConfig,
  source: WorkflowSettingsSource,
  saved: SavedWorkflowSettingKeys,
  field: string,
) => {
  const foreign = (ownerId: string) =>
    isRepositoryScopedId(ownerId) && !isRepositoryScopedIdOf(ownerId, workspace.workspaceId);
  const refuse = (name: SharedMapSettingName, key: string) =>
    invalid(
      `${field}.${name}.${key}`,
      `${workspace.workspaceName} cannot use ${settingEntryText(name, key, source)}, because it belongs to a repository workflow of another workspace. Set it in the Repository settings of that workspace.`,
    );
  for (const role of Object.keys(workspace.agentDefaults))
    if (foreign(role) && !saved.roleDefaults.has(JSON.stringify([workspace.workspaceId, role])))
      refuse("agentDefaults", role);
  for (const name of ["promptOverrides", "promptAppends"] as const)
    for (const key of Object.keys(workspace[name])) {
      const target = parsePromptOverrideKey(key);
      if (target && foreign(target.ownerId) && !saved.prompts.has(key)) refuse(name, key);
    }
};

export const validateRepoTaskWorkflowSettings = <Repo extends ServerRepoConfig>(
  workspace: Repo,
  source: WorkflowSettingsSource,
  mode: WorkflowSettingsMode,
): Repo => {
  const host = hostOwners(source, mode);
  const field = `workspaces.${workspace.workspaceId}`;
  if (mode !== "read") requireOwnRepositoryKeys(workspace, source, mode.saved, field);
  requireKnownKeys(
    Object.keys(workspace.agentDefaults),
    host.roles,
    `${field}.agentDefaults`,
    "role",
  );
  requireKnownPrompts(Object.keys(workspace.promptOverrides), host, `${field}.promptOverrides`);
  requireKnownPrompts(Object.keys(workspace.promptAppends), host, `${field}.promptAppends`);
  requireValidNamingPromptLayers(
    { overrides: workspace.promptOverrides, appends: workspace.promptAppends },
    "repository",
    `${field}.promptOverrides`,
  );
  return workspace;
};

/**
 * The active task is selection state, as its task ID is: the settings keep a role that is gone, so
 * a deleted role never stops a read or a save. A preference write names only a known new role.
 */
export const requireKnownActiveRole = (
  current: ServerRepoConfig,
  next: ServerRepoConfig["agentStudioState"],
  source: WorkflowSettingsSource,
): void => {
  const role = next.activeTask?.role;
  if (role === undefined || role === current.agentStudioState.activeTask?.role) return;
  if (!source.roles.some(({ id }) => id === role))
    invalid(
      `workspaces.${current.workspaceId}.agentStudioState.activeTask.role`,
      `Unknown role "${role}". Pick a role of this host.`,
    );
};

export const applyTaskWorkflowSettings = <Config extends ServerConfig>(
  config: Config,
  source: WorkflowSettingsSource,
  mode: WorkflowSettingsMode,
): Config => {
  const global = applyGlobalTaskWorkflowSettings(config, source, mode);
  for (const workspace of Object.values(config.workspaces))
    validateRepoTaskWorkflowSettings(workspace, source, mode);
  return { ...global, workspaces: config.workspaces };
};
