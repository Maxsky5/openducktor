import {
  type GlobalConfig,
  globalConfigSchema,
  parsePromptOverrideKey,
  promptOverrideKey,
  ROLE_INSTRUCTIONS_PROMPT_ID,
  HOST_PREFERENCE_FIELDS,
  type PersistedGlobalConfigV2,
  persistedGlobalConfigV2Schema,
  type PersistedGlobalConfigV3,
  type PersistedGlobalConfigV4,
  persistedGlobalConfigV3Schema,
  persistedGlobalConfigV4Schema,
  repoActionCommandLines,
  workspaceAgentStudioStateSchema,
} from "@openducktor/contracts";
import { z, type JSONType } from "zod";
import { HostValidationError } from "../effect/host-errors";
import { configValidationError } from "./config-validation-message";
import { LEGACY_DEFAULT_TARGET_BRANCH, readLegacyTargetBranch } from "./legacy-target-branch";
import type { ServerConfig } from "../ports/settings-config-port";
import { serverConfigSchema } from "./server-settings";

type PersistedConfigObject = Record<string, JSONType>;
const persistedConfigObjectSchema = z.record(z.string(), z.json());
const isPersistedConfigObject = (value: JSONType | undefined): value is PersistedConfigObject =>
  persistedConfigObjectSchema.safeParse(value).success;

/** The workflow of legacy settings: Spec, Plan, Build. Legacy prompt overrides and Autopilot rules move to it. */
const LEGACY_SETTINGS_WORKFLOW_ID = "openducktor-spec-plan-build";
const LEGACY_ROLE_PROMPT_ID = /^system\.role\.(.+)\.base$/;

/** The workflow prompt IDs of the legacy global prompt IDs. */
const LEGACY_WORKFLOW_PROMPT_IDS = new Map([
  ["system.shared.workflow_guards", "workflow.rules"],
  ["system.shared.tool_protocol", "workflow.tool_rules"],
  ["system.shared.task_context", "workflow.task_context"],
  ["permission.read_only.reject", "workflow.read_only_rejection"],
  ["kickoff.spec_initial", "messages.spec_start"],
  ["kickoff.planner_initial", "messages.plan_start"],
  ["kickoff.build_implementation_start", "messages.build_start"],
  ["kickoff.build_after_qa_rejected", "messages.build_after_qa_rejection"],
  ["kickoff.build_after_human_request_changes", "messages.build_requested_changes"],
  ["kickoff.build_pull_request_generation", "messages.pull_request"],
  ["message.build_rebase_conflict_resolution", "messages.build_git_conflict"],
  ["kickoff.qa_review", "messages.qa_review"],
]);

/** The owner key of an override that legacy settings keyed by a global prompt ID. */
const migratePromptOverrideKey = (key: string): string => {
  if (parsePromptOverrideKey(key) !== null) return key;
  const role = LEGACY_ROLE_PROMPT_ID.exec(key)?.[1];
  if (role !== undefined)
    return promptOverrideKey({
      ownerKind: "role",
      ownerId: role,
      promptId: ROLE_INSTRUCTIONS_PROMPT_ID,
    });
  return promptOverrideKey({
    ownerKind: "workflow",
    ownerId: LEGACY_SETTINGS_WORKFLOW_ID,
    promptId: LEGACY_WORKFLOW_PROMPT_IDS.get(key) ?? key,
  });
};

const migratePromptOverrides = (overrides: JSONType): JSONType =>
  isPersistedConfigObject(overrides)
    ? Object.fromEntries(
        Object.entries(overrides).map(([key, override]) => [
          migratePromptOverrideKey(key),
          override,
        ]),
      )
    : overrides;

export type LoadedGlobalConfig = GlobalConfig;
/**
 * The settings of a legacy `config.json` that startup imports. Its workspaces keep their folders,
 * which the import moves to the checkouts of the runner store.
 */
export type LegacyGlobalConfig = PersistedGlobalConfigV4;

export const createDefaultGlobalConfig = (): LoadedGlobalConfig =>
  globalConfigSchema.parse({ version: 4 });

const migrateReusablePrompts = (payload: PersistedConfigObject) => {
  const chat = payload.chat;
  if (!isPersistedConfigObject(chat) || !Array.isArray(chat.customPrompts)) {
    return payload;
  }

  const { customPrompts, ...currentChat } = chat;
  return {
    ...payload,
    chat: currentChat,
    ...(payload.reusablePrompts === undefined && { reusablePrompts: customPrompts }),
  };
};

const legacyAzureSettingsKeys = ["remoteMappings", "httpConsentCollectionUrl", "areaPath"] as const;

const migrateAzureProviderSettings = (workspaceId: string, provider: JSONType): JSONType => {
  if (!isPersistedConfigObject(provider) || provider.id !== "azure_devops") return provider;
  const legacyKeys = legacyAzureSettingsKeys.filter((key) => Object.hasOwn(provider, key));
  if (legacyKeys.length === 0) return provider;
  if (Object.hasOwn(provider, "settings")) {
    throw new HostValidationError({
      message: `Repository "${workspaceId}" contains both nested and legacy Azure DevOps settings.`,
    });
  }
  const migrated = { ...provider };
  const settings: PersistedConfigObject = {};
  for (const key of legacyKeys) {
    settings[key] = migrated[key]!;
    delete migrated[key];
  }
  return { ...migrated, settings };
};

const migrateRepositoryGitConfig = (workspaceId: string, workspace: JSONType): JSONType => {
  if (!isPersistedConfigObject(workspace) || !isPersistedConfigObject(workspace.git)) {
    return workspace;
  }

  let git = workspace.git;
  if (isPersistedConfigObject(git.providers)) {
    const { providers, ...withoutProviders } = git;
    const entries = Object.entries(providers);
    if (Object.hasOwn(withoutProviders, "provider")) {
      throw new HostValidationError({
        message: `Repository "${workspaceId}" contains both canonical and legacy Git provider configuration.`,
      });
    }
    if (entries.length > 1) {
      throw new HostValidationError({
        message: `Repository "${workspaceId}" has ${entries.length} legacy Git providers; only one provider can be configured.`,
      });
    }
    if (entries.length === 0) {
      git = withoutProviders;
    } else {
      const [providerId, config] = entries[0]!;
      git = {
        ...withoutProviders,
        provider: isPersistedConfigObject(config) ? { ...config, id: providerId } : config,
      };
    }
  }

  if (!Object.hasOwn(git, "provider")) {
    return git === workspace.git ? workspace : { ...workspace, git };
  }
  const provider = migrateAzureProviderSettings(workspaceId, git.provider!);
  return git === workspace.git && provider === git.provider
    ? workspace
    : { ...workspace, git: { ...git, provider } };
};

const migrateDefaultTargetBranch = (workspace: JSONType): JSONType => {
  if (!isPersistedConfigObject(workspace)) return workspace;
  const saved = workspace.defaultTargetBranch;
  return {
    ...workspace,
    defaultTargetBranch:
      saved === undefined ? LEGACY_DEFAULT_TARGET_BRANCH : readLegacyTargetBranch(saved),
  };
};

const migrateWorkspaces = (
  payload: PersistedConfigObject,
  migrate: (workspaceId: string, workspace: JSONType) => JSONType,
) => {
  if (!isPersistedConfigObject(payload.workspaces)) {
    return payload;
  }
  return {
    ...payload,
    workspaces: Object.fromEntries(
      Object.entries(payload.workspaces).map(([id, workspace]) => [id, migrate(id, workspace)]),
    ),
  };
};

const WORKTREE_SETUP_ACTION_ID = "worktree-setup";
const legacyPreStartSchema = z.array(z.string());
// The dev server schema trimmed each id, so a hand-edited id can have outer spaces.
const legacyDevServersSchema = z.array(z.looseObject({ id: z.string().trim() }));

const uniqueActionId = (baseId: string, takenIds: ReadonlySet<string>): string => {
  let id = baseId;
  for (let suffix = 1; takenIds.has(id); suffix += 1) id = `${baseId}-${suffix}`;
  return id;
};

// Converts the worktree setup script and dev servers into repository actions.
const migrateRepositoryActions = (workspaceId: string, workspace: JSONType): JSONType => {
  if (!isPersistedConfigObject(workspace)) return workspace;
  const hooks = workspace.hooks;
  const hasPreStart = isPersistedConfigObject(hooks) && Object.hasOwn(hooks, "preStart");
  const hasDevServers = Object.hasOwn(workspace, "devServers");
  if (!hasPreStart && !hasDevServers) return workspace;
  if (Object.hasOwn(workspace, "actions")) {
    throw new HostValidationError({
      message: `Repository "${workspaceId}" contains both actions and legacy dev server or worktree setup settings.`,
    });
  }
  const { devServers = [], ...migrated } = workspace;
  const legacyDevServers = legacyDevServersSchema.safeParse(devServers);
  const preStart = legacyPreStartSchema.safeParse(hasPreStart ? hooks.preStart : []);
  if (!legacyDevServers.success || !preStart.success) {
    throw new HostValidationError({
      message: `Repository "${workspaceId}" has invalid legacy dev server or worktree setup settings.`,
    });
  }
  const devServerItems = legacyDevServers.data.map((devServer) => ({
    ...devServer,
    icon: "play",
    runOnWorktreeCreate: false,
    waitBeforeAgentStart: false,
  }));
  const items: JSONType[] = [...devServerItems];
  const setupLines = preStart.data.map((line) => line.trim()).filter(Boolean);
  let setupActionId: string | null = null;
  // A setup script with only comment lines ran nothing, so it becomes no action.
  if (repoActionCommandLines(setupLines.join("\n")).length > 0) {
    setupActionId = uniqueActionId(
      WORKTREE_SETUP_ACTION_ID,
      new Set(devServerItems.map((devServer) => devServer.id)),
    );
    items.unshift({
      id: setupActionId,
      icon: "configure",
      name: "Worktree setup",
      command: setupLines.join("\n"),
      runOnWorktreeCreate: true,
      waitBeforeAgentStart: true,
    });
  }
  const defaultActionId = devServerItems[0]?.id ?? setupActionId;
  if (hasPreStart) {
    const { preStart: _preStart, ...currentHooks } = hooks;
    migrated.hooks = currentHooks;
  }
  return { ...migrated, actions: { items, defaultActionId } };
};

// Renames the worktree cleanup script, which now runs before a worktree removal.
const migrateWorktreeRemovalHooks = (workspace: JSONType): JSONType => {
  if (!isPersistedConfigObject(workspace)) return workspace;
  const hooks = workspace.hooks;
  if (!isPersistedConfigObject(hooks) || hooks.postComplete === undefined) return workspace;
  const { postComplete, ...currentHooks } = hooks;
  return { ...workspace, hooks: { ...currentHooks, beforeWorktreeRemoval: postComplete } };
};

const migratePersistedConfig = (payload: PersistedConfigObject) => {
  const migrated = { ...payload };
  delete migrated.trustedHooks;
  delete migrated.trustedHooksFingerprint;
  if (migrated.globalPromptOverrides !== undefined)
    migrated.globalPromptOverrides = migratePromptOverrides(migrated.globalPromptOverrides);
  if (isPersistedConfigObject(migrated.workspaces)) {
    migrated.workspaces = Object.fromEntries(
      Object.entries(migrated.workspaces).map(([id, workspace]) => {
        if (!isPersistedConfigObject(workspace)) {
          return [id, workspace];
        }
        const currentWorkspace = { ...workspace };
        if (currentWorkspace.promptOverrides !== undefined)
          currentWorkspace.promptOverrides = migratePromptOverrides(
            currentWorkspace.promptOverrides,
          );
        delete currentWorkspace.defaultRuntimeKind;
        delete currentWorkspace.trustedHooks;
        delete currentWorkspace.trustedHooksFingerprint;
        return [id, currentWorkspace];
      }),
    );
  }
  if (isPersistedConfigObject(migrated.autopilot) && Array.isArray(migrated.autopilot.rules)) {
    migrated.autopilot = {
      ...migrated.autopilot,
      rules: migrated.autopilot.rules.map((rule) =>
        isPersistedConfigObject(rule) &&
        (rule.workflowId === undefined || rule.workflowId === "openducktor")
          ? { ...rule, workflowId: LEGACY_SETTINGS_WORKFLOW_ID }
          : rule,
      ),
    };
  }
  return migrateWorkspaces(migrateReusablePrompts(migrated), (workspaceId, workspace) =>
    migrateDefaultTargetBranch(
      migrateRepositoryActions(
        workspaceId,
        migrateRepositoryGitConfig(workspaceId, migrateWorktreeRemovalHooks(workspace)),
      ),
    ),
  );
};

const parseSupportedConfigObject = (
  payload: JSONType,
  expectedVersion: 2 | 3 | 4,
): PersistedConfigObject => {
  if (!isPersistedConfigObject(payload)) {
    throw new HostValidationError({ message: "Config file must contain a JSON object." });
  }

  const version = payload.version;
  if (version !== expectedVersion) {
    throw new HostValidationError({
      message: `Unsupported config version ${String(version)}. Expected ${expectedVersion}.`,
    });
  }
  return payload;
};

const parsePersistedConfig = <Output>(
  payload: JSONType,
  expectedVersion: 2 | 3 | 4,
  schema: z.ZodType<Output>,
): Output => {
  let migrated: PersistedConfigObject;
  try {
    migrated = migratePersistedConfig(parseSupportedConfigObject(payload, expectedVersion));
  } catch (cause) {
    throw configValidationError(cause);
  }

  const parsed = schema.safeParse(migrated);
  if (!parsed.success) {
    throw configValidationError(parsed.error, migrated);
  }

  return parsed.data;
};

export const parsePersistedGlobalConfig = (payload: JSONType): LegacyGlobalConfig =>
  parsePersistedConfig(payload, 4, persistedGlobalConfigV4Schema);

export const parsePersistedGlobalConfigV3 = (payload: JSONType): PersistedGlobalConfigV3 =>
  parsePersistedConfig(payload, 3, persistedGlobalConfigV3Schema);

export const parsePersistedGlobalConfigV2 = (payload: JSONType): PersistedGlobalConfigV2 =>
  parsePersistedConfig(payload, 2, persistedGlobalConfigV2Schema);

export const readPersistedGlobalConfigVersion = (payload: JSONType): 2 | 3 | 4 => {
  if (!isPersistedConfigObject(payload)) {
    throw new HostValidationError({ message: "Config file must contain a JSON object." });
  }
  const version = payload.version;
  if (version === 2 || version === 3 || version === 4) {
    return version;
  }
  throw new HostValidationError({
    message: `Unsupported config version ${String(version)}. Expected 2, 3, or 4.`,
  });
};

export const upgradePersistedGlobalConfigV2 = (
  config: PersistedGlobalConfigV2,
  executablePaths: Record<string, string>,
): LegacyGlobalConfig => {
  const agentRuntimes = Object.fromEntries(
    Object.entries(config.agentRuntimes).map(([kind, runtime]) => [
      kind,
      {
        ...runtime,
        executablePath: executablePaths[kind] ?? "",
      },
    ]),
  );

  const payload = {
    ...config,
    version: 4,
    agentRuntimes,
  };
  const parsed = persistedGlobalConfigV4Schema.safeParse(payload);
  if (!parsed.success) {
    throw configValidationError(parsed.error, payload);
  }

  return parsed.data;
};

export const upgradePersistedGlobalConfigV3 = (
  config: PersistedGlobalConfigV3,
): LegacyGlobalConfig => {
  const payload = { ...config, version: 4 };
  const parsed = persistedGlobalConfigV4Schema.safeParse(payload);
  if (!parsed.success) {
    throw configValidationError(parsed.error, payload);
  }

  return parsed.data;
};

const preferenceFieldsSchema = globalConfigSchema.pick(HOST_PREFERENCE_FIELDS);

export const hostPreferencesSchema = preferenceFieldsSchema
  .extend({
    version: z.literal(5),
    workspaceUi: z
      .record(z.string(), z.strictObject({ agentStudioState: workspaceAgentStudioStateSchema }))
      .default({}),
  })
  .strict();
export type HostPreferences = z.infer<typeof hostPreferencesSchema>;

export const toHostPreferences = (config: ServerConfig): HostPreferences =>
  hostPreferencesSchema.parse({
    ...preferenceFieldsSchema.parse(config),
    version: 5,
    workspaceUi: Object.fromEntries(
      Object.entries(config.workspaces).map(([workspaceId, workspace]) => [
        workspaceId,
        { agentStudioState: workspace.agentStudioState },
      ]),
    ),
  });

export const parseHostPreferences = (payload: JSONType): HostPreferences => {
  if (!isPersistedConfigObject(payload))
    throw new HostValidationError({ message: "Config file must contain a JSON object." });
  if (payload.version === 5) return hostPreferencesSchema.parse(payload);
  readPersistedGlobalConfigVersion(payload);
  const legacy = migrateReusablePrompts(payload);
  const workspaceUi = isPersistedConfigObject(legacy.workspaces)
    ? Object.fromEntries(
        Object.entries(legacy.workspaces).flatMap(([workspaceId, workspace]) =>
          isPersistedConfigObject(workspace) && workspace.agentStudioState !== undefined
            ? [[workspaceId, { agentStudioState: workspace.agentStudioState }]]
            : [],
        ),
      )
    : {};
  return hostPreferencesSchema.parse({
    ...preferenceFieldsSchema.parse(legacy),
    version: 5,
    workspaceUi,
  });
};

/** The server settings with the preferences of this host. */
export const composeServerConfig = (shared: ServerConfig, preferences: HostPreferences) => {
  const { version: _version, workspaceUi, ...fields } = preferences;
  return serverConfigSchema.parse({
    ...shared,
    ...fields,
    workspaces: Object.fromEntries(
      Object.entries(shared.workspaces).map(([workspaceId, workspace]) => [
        workspaceId,
        { ...workspace, ...workspaceUi[workspaceId] },
      ]),
    ),
  });
};
