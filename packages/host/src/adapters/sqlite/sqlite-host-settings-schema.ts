import {
  runners,
  runnerReference,
  runnerRegistrationTokens,
  runnerCredentials,
  runnerJournalCursors,
} from "./sqlite-runner-registry-schema";
import {
  PROMPT_OWNER_KINDS,
  REPO_ACTION_ICON_VALUES,
  type AgentModelDefault,
  type NamingModel,
} from "@openducktor/contracts";
import { sql } from "drizzle-orm";
import {
  check,
  foreignKey,
  index,
  integer,
  primaryKey,
  sqliteTable,
  text,
  uniqueIndex,
} from "drizzle-orm/sqlite-core";

import { runtimeSettingsSchema } from "./sqlite-runtime-settings-schema";
import { globalPromptSchema } from "./sqlite-global-prompt-schema";
import { hostAutopilotAndRolesSchema } from "./sqlite-host-autopilot-schema";
import { booleanCheck, column, enumCheck } from "./sqlite-schema-sql";

export * from "./sqlite-runtime-settings-schema";
export * from "./sqlite-global-prompt-schema";
export * from "./sqlite-host-autopilot-schema";

export {
  runners,
  runnerRegistrationTokens,
  runnerCredentials,
  runnerJournalCursors,
} from "./sqlite-runner-registry-schema";

const workspaceReference = () =>
  text("workspace_id")
    .notNull()
    .references(() => workspaces.workspaceId, { onDelete: "cascade" });

export const workspaces = sqliteTable(
  "workspaces",
  {
    workspaceId: text("workspace_id").primaryKey().notNull(),
    workspaceName: text("workspace_name").notNull(),
    abbreviation: text("abbreviation"),
    tileColor: text("tile_color"),
    branchPrefix: text("branch_prefix").notNull(),
    defaultTargetRemote: text("default_target_remote"),
    defaultTargetBranch: text("default_target_branch").notNull(),
    /** The local default action. It can name a local action or an action of the settings file. */
    defaultActionId: text("default_action_id"),
    closed: integer("closed", { mode: "boolean" }).notNull(),
    branchAutoUpdate: integer("branch_auto_update", { mode: "boolean" }).notNull().default(false),
    branchAutoUpdateIntervalMinutes: integer("branch_auto_update_interval_minutes")
      .notNull()
      .default(5),
  },
  (table) => [
    check("chk_workspaces_closed", booleanCheck(table.closed)),
    check("chk_workspaces_branch_auto_update", booleanCheck(table.branchAutoUpdate)),
  ],
);

export const workspaceRunners = sqliteTable(
  "workspace_runners",
  {
    workspaceId: workspaceReference(),
    runnerId: runnerReference(),
  },
  (table) => [primaryKey({ columns: [table.workspaceId, table.runnerId] })],
);

export const workspaceEnvironment = sqliteTable(
  "workspace_environment",
  {
    workspaceId: workspaceReference(),
    name: text("name").notNull(),
    value: text("value").notNull(),
  },
  (table) => [primaryKey({ columns: [table.workspaceId, table.name] })],
);

export const workspaceDefaultModels = sqliteTable("workspace_default_models", {
  workspaceId: text("workspace_id")
    .primaryKey()
    .notNull()
    .references(() => workspaces.workspaceId, { onDelete: "cascade" }),
  runtimeKind: text("runtime_kind").$type<AgentModelDefault["runtimeKind"]>().notNull(),
  runtimeProfileId: text("runtime_profile_id").notNull(),
  providerId: text("provider_id").notNull(),
  modelId: text("model_id").notNull(),
  variant: text("variant"),
  profileId: text("profile_id"),
  speed: text("speed"),
});

/** The naming model of a workspace, which writes session titles and branch names. */
export const workspaceNamingModels = sqliteTable("workspace_naming_models", {
  workspaceId: text("workspace_id")
    .primaryKey()
    .notNull()
    .references(() => workspaces.workspaceId, { onDelete: "cascade" }),
  runtimeKind: text("runtime_kind").$type<NamingModel["runtimeKind"]>().notNull(),
  runtimeProfileId: text("runtime_profile_id").notNull(),
  providerId: text("provider_id").notNull(),
  modelId: text("model_id").notNull(),
  variant: text("variant"),
});

export const workspaceRoleDefaults = sqliteTable(
  "workspace_role_defaults",
  {
    workspaceId: workspaceReference(),
    roleId: text("role_id").notNull(),
    runtimeKind: text("runtime_kind").$type<AgentModelDefault["runtimeKind"]>().notNull(),
    runtimeProfileId: text("runtime_profile_id").notNull(),
    providerId: text("provider_id").notNull(),
    modelId: text("model_id").notNull(),
    variant: text("variant"),
    profileId: text("profile_id"),
    speed: text("speed"),
  },
  (table) => [primaryKey({ columns: [table.workspaceId, table.roleId] })],
);

export const workspaceBeforeWorktreeRemovalCommands = sqliteTable(
  "workspace_before_worktree_removal_commands",
  {
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.workspaceId, { onDelete: "cascade" }),
    position: integer("position").notNull(),
    command: text("command").notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.workspaceId, table.position] }),
    check(
      "chk_workspace_before_worktree_removal_commands_position",
      sql`${column(table.position)} >= 0`,
    ),
  ],
);

export const workspaceActions = sqliteTable(
  "workspace_actions",
  {
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.workspaceId, { onDelete: "cascade" }),
    actionId: text("action_id").notNull(),
    position: integer("position").notNull(),
    icon: text("icon", { enum: REPO_ACTION_ICON_VALUES }).notNull(),
    name: text("name").notNull(),
    command: text("command").notNull(),
    runOnWorktreeCreate: integer("run_on_worktree_create", { mode: "boolean" }).notNull(),
    waitBeforeAgentStart: integer("wait_before_agent_start", { mode: "boolean" }).notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.workspaceId, table.actionId] }),
    uniqueIndex("idx_workspace_actions_position").on(table.workspaceId, table.position),
    check("chk_workspace_actions_position_nonnegative", sql`${column(table.position)} >= 0`),
    check("chk_workspace_actions_run_on_worktree_create", booleanCheck(table.runOnWorktreeCreate)),
    check(
      "chk_workspace_actions_wait_before_agent_start",
      booleanCheck(table.waitBeforeAgentStart),
    ),
    check(
      "chk_workspace_actions_wait_requires_run",
      sql`${column(table.waitBeforeAgentStart)} = 0 or ${column(table.runOnWorktreeCreate)} = 1`,
    ),
  ],
);

export const workspaceCopyPaths = sqliteTable(
  "workspace_copy_paths",
  {
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.workspaceId, { onDelete: "cascade" }),
    position: integer("position").notNull(),
    path: text("path").notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.workspaceId, table.position] }),
    check("chk_workspace_copy_paths_position", sql`${column(table.position)} >= 0`),
  ],
);

export const workspacePromptOverrides = sqliteTable(
  "workspace_prompt_overrides",
  {
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.workspaceId, { onDelete: "cascade" }),
    ownerKind: text("owner_kind", { enum: PROMPT_OWNER_KINDS }).notNull(),
    ownerId: text("owner_id").notNull(),
    promptId: text("prompt_id").notNull(),
    template: text("template").notNull(),
    baseVersion: integer("base_version").notNull(),
    enabled: integer("enabled", { mode: "boolean" }),
  },
  (table) => [
    primaryKey({
      columns: [table.workspaceId, table.ownerKind, table.ownerId, table.promptId],
    }),
    check("chk_workspace_prompt_overrides_base_version", sql`${column(table.baseVersion)} >= 1`),
    check("chk_workspace_prompt_overrides_enabled", booleanCheck(table.enabled)),
  ],
);

export const workspacePromptAppends = sqliteTable(
  "workspace_prompt_appends",
  {
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.workspaceId, { onDelete: "cascade" }),
    ownerKind: text("owner_kind", { enum: PROMPT_OWNER_KINDS }).notNull(),
    ownerId: text("owner_id").notNull(),
    promptId: text("prompt_id").notNull(),
    text: text("text").notNull(),
    enabled: integer("enabled", { mode: "boolean" }).notNull(),
  },
  (table) => [
    primaryKey({
      columns: [table.workspaceId, table.ownerKind, table.ownerId, table.promptId],
    }),
    check("chk_workspace_prompt_appends_enabled", booleanCheck(table.enabled)),
  ],
);

export const workspaceRemovals = sqliteTable(
  "workspace_removals",
  {
    workspaceId: text("workspace_id")
      .primaryKey()
      .notNull()
      .references(() => workspaces.workspaceId, { onDelete: "cascade" }),
    removeTaskWorktrees: integer("remove_task_worktrees", { mode: "boolean" }).notNull(),
    phase: text("phase", { enum: ["worktrees", "attachments", "task_store"] }).notNull(),
  },
  (table) => [
    check("chk_workspace_removals_remove_task_worktrees", booleanCheck(table.removeTaskWorktrees)),
    check(
      "chk_workspace_removals_phase",
      enumCheck(table.phase, ["worktrees", "attachments", "task_store"]),
    ),
  ],
);

export const workspaceGitConfig = sqliteTable(
  "workspace_git_config",
  {
    workspaceId: text("workspace_id")
      .primaryKey()
      .notNull()
      .references(() => workspaces.workspaceId, { onDelete: "cascade" }),
    providerId: text("provider_id").notNull(),
    enabled: integer("enabled", { mode: "boolean" }).notNull(),
    autoDetected: integer("auto_detected", { mode: "boolean" }).notNull(),
  },
  (table) => [
    uniqueIndex("idx_workspace_git_config_provider").on(table.workspaceId, table.providerId),
    check(
      "chk_workspace_git_config_provider_id",
      sql`length(trim(${column(table.providerId)})) > 0`,
    ),
    check("chk_workspace_git_config_enabled", booleanCheck(table.enabled)),
    check("chk_workspace_git_config_auto_detected", booleanCheck(table.autoDetected)),
  ],
);

export const workspaceRepositoryIdentity = sqliteTable(
  "workspace_repository_identity",
  {
    workspaceId: text("workspace_id").primaryKey().notNull(),
    providerId: text("provider_id").notNull(),
    host: text("host").notNull(),
    owner: text("owner").notNull(),
    name: text("name").notNull(),
  },
  (table) => [
    check(
      "chk_workspace_repository_identity_provider",
      sql`${column(table.providerId)} <> 'azure_devops'`,
    ),
    foreignKey({
      columns: [table.workspaceId, table.providerId],
      foreignColumns: [workspaceGitConfig.workspaceId, workspaceGitConfig.providerId],
    }).onDelete("cascade"),
  ],
);

export type StoredAzureRemoteMappings = Array<{
  remoteName: string;
  fetchUrl: string;
  pushUrls: [string, ...string[]];
}>;

export const workspaceAzureConfig = sqliteTable(
  "workspace_azure_config",
  {
    workspaceId: text("workspace_id").primaryKey().notNull(),
    providerId: text("provider_id", { enum: ["azure_devops"] }).notNull(),
    deployment: text("deployment", { enum: ["services", "server"] }),
    serviceUrl: text("service_url"),
    organization: text("organization"),
    project: text("project"),
    repositoryName: text("repository_name"),
    httpConsentCollectionUrl: text("http_consent_collection_url"),
    areaPath: text("area_path"),
    remoteMappingsJson: text("remote_mappings_json").notNull().default("[]"),
  },
  (table) => [
    check("chk_workspace_azure_config_provider", sql`${column(table.providerId)} = 'azure_devops'`),
    check(
      "chk_workspace_azure_config_deployment",
      enumCheck(table.deployment, ["services", "server"]),
    ),
    check(
      "chk_workspace_azure_config_remote_mappings",
      sql`json_valid(${column(table.remoteMappingsJson)}) and json_type(${column(table.remoteMappingsJson)}) = 'array'`,
    ),
    check(
      "chk_workspace_azure_config_identity",
      sql`(${column(table.deployment)} is null and ${column(table.serviceUrl)} is null and ${column(table.organization)} is null
        and ${column(table.project)} is null and ${column(table.repositoryName)} is null)
        or (${column(table.deployment)} is not null and ${column(table.serviceUrl)} is not null
          and ${column(table.organization)} is not null and ${column(table.project)} is not null
          and ${column(table.repositoryName)} is not null)`,
    ),
    check(
      "chk_workspace_azure_config_nonempty",
      sql`${column(table.repositoryName)} is not null or ${column(table.httpConsentCollectionUrl)} is not null
        or ${column(table.areaPath)} is not null`,
    ),
    check(
      "chk_workspace_azure_config_mappings_require_identity",
      sql`${column(table.repositoryName)} is not null or json_array_length(${column(table.remoteMappingsJson)}) = 0`,
    ),
    foreignKey({
      columns: [table.workspaceId, table.providerId],
      foreignColumns: [workspaceGitConfig.workspaceId, workspaceGitConfig.providerId],
    }).onDelete("cascade"),
  ],
);

/** A saved GitLab account. Its secret is in the OS secure store, keyed by the account ID. */
export const gitlabAccounts = sqliteTable(
  "gitlab_accounts",
  {
    accountId: text("account_id").primaryKey().notNull(),
    instanceUrl: text("instance_url").notNull(),
    userId: integer("user_id").notNull(),
    username: text("username").notNull(),
    displayName: text("display_name").notNull(),
    authKind: text("auth_kind", { enum: ["oauth", "token"] }).notNull(),
    tokenExpiresAt: integer("token_expires_at"),
    createdAt: integer("created_at").notNull(),
    updatedAt: integer("updated_at").notNull(),
  },
  (table) => [
    uniqueIndex("idx_gitlab_accounts_instance_user").on(table.instanceUrl, table.userId),
    check("chk_gitlab_accounts_auth_kind", enumCheck(table.authKind, ["oauth", "token"])),
  ],
);

export const workspaceGitlabConfig = sqliteTable(
  "workspace_gitlab_config",
  {
    workspaceId: text("workspace_id").primaryKey().notNull(),
    providerId: text("provider_id", { enum: ["gitlab"] }).notNull(),
    instanceUrl: text("instance_url"),
    projectPath: text("project_path"),
    accountId: text("account_id").references(() => gitlabAccounts.accountId, {
      onDelete: "restrict",
    }),
    remoteName: text("remote_name"),
    httpConsentInstanceUrl: text("http_consent_instance_url"),
  },
  (table) => [
    check("chk_workspace_gitlab_config_provider", sql`${column(table.providerId)} = 'gitlab'`),
    check(
      "chk_workspace_gitlab_config_identity",
      sql`(${column(table.instanceUrl)} is null) = (${column(table.projectPath)} is null)`,
    ),
    index("idx_workspace_gitlab_config_account").on(table.accountId),
    foreignKey({
      columns: [table.workspaceId, table.providerId],
      foreignColumns: [workspaceGitConfig.workspaceId, workspaceGitConfig.providerId],
    }).onDelete("cascade"),
  ],
);

export const hostSettings = sqliteTable(
  "host_settings",
  {
    singletonId: integer("singleton_id").primaryKey().notNull(),
    hostId: text("host_id").notNull(),
    defaultMergeMethod: text("default_merge_method", {
      enum: ["merge_commit", "squash", "rebase"],
    }).notNull(),
    removeWorktreeOnClose: integer("remove_worktree_on_close", { mode: "boolean" }).notNull(),
    sessionPullRequestMergeAction: text("session_pull_request_merge_action", {
      enum: ["keep", "archive", "archive_and_remove_worktree"],
    })
      .notNull()
      .default("keep"),
    alwaysStartQaReviewsFresh: integer("always_start_qa_reviews_fresh", {
      mode: "boolean",
    }).notNull(),
    remoteAccessEnabled: integer("remote_access_enabled", { mode: "boolean" }).notNull(),
    /** The workflow of a new task. It is available to every workspace. */
    defaultWorkflowId: text("default_workflow_id").notNull().default("openducktor-spec-plan-build"),
  },
  (table) => [
    check("chk_host_settings_singleton", sql`${column(table.singletonId)} = 1`),
    check("chk_host_settings_remove_worktree_on_close", booleanCheck(table.removeWorktreeOnClose)),
    check(
      "chk_host_settings_session_pull_request_merge_action",
      sql`${column(table.sessionPullRequestMergeAction)} in ('keep', 'archive', 'archive_and_remove_worktree')`,
    ),
    check(
      "chk_host_settings_always_start_qa_reviews_fresh",
      booleanCheck(table.alwaysStartQaReviewsFresh),
    ),
    check("chk_host_settings_remote_access_enabled", booleanCheck(table.remoteAccessEnabled)),
  ],
);

export const remoteAccessListener = sqliteTable(
  "remote_access_listener",
  {
    singletonId: integer("singleton_id")
      .primaryKey()
      .notNull()
      .references(() => hostSettings.singletonId, { onDelete: "cascade" }),
    listenHost: text("listen_host").notNull(),
    listenPort: integer("listen_port").notNull(),
    publicEndpoint: text("public_endpoint"),
    webOriginsPresent: integer("web_origins_present", { mode: "boolean" }).notNull(),
  },
  (table) => [
    check("chk_remote_access_listener_port", sql`${column(table.listenPort)} between 1 and 65535`),
    check("chk_remote_access_listener_web_origins_present", booleanCheck(table.webOriginsPresent)),
  ],
);

export const remoteAccessWebOrigins = sqliteTable(
  "remote_access_web_origins",
  {
    singletonId: integer("singleton_id")
      .notNull()
      .references(() => remoteAccessListener.singletonId, { onDelete: "cascade" }),
    position: integer("position").notNull(),
    origin: text("origin").notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.singletonId, table.position] }),
    check(
      "chk_remote_access_web_origins_position",
      sql`${column(table.position)} between 0 and 31`,
    ),
  ],
);

export const hostSettingsSchema = {
  ...runtimeSettingsSchema,
  ...globalPromptSchema,
  ...hostAutopilotAndRolesSchema,
  runners,
  runnerCredentials,
  runnerJournalCursors,
  runnerRegistrationTokens,
  workspaceRunners,
  workspaceEnvironment,
  workspaces,
  workspaceDefaultModels,
  workspaceRoleDefaults,
  workspaceBeforeWorktreeRemovalCommands,
  workspaceActions,
  workspaceCopyPaths,
  workspacePromptOverrides,
  workspacePromptAppends,
  workspaceRemovals,
  workspaceGitConfig,
  workspaceRepositoryIdentity,
  workspaceAzureConfig,
  gitlabAccounts,
  workspaceGitlabConfig,
  hostSettings,
  remoteAccessListener,
  remoteAccessWebOrigins,
};
