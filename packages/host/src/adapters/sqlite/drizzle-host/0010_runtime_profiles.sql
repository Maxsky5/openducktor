CREATE TABLE `runtime_profiles` (
	`id` text PRIMARY KEY NOT NULL,
	`runtime_kind` text NOT NULL,
	`name` text NOT NULL,
	`enabled` integer NOT NULL,
	`executable_path` text NOT NULL,
	`login_folder` text,
	`arguments_json` text DEFAULT '[]' NOT NULL,
	`environment_json` text DEFAULT '[]' NOT NULL,
	`created_at_ms` integer NOT NULL,
	`removed_at_ms` integer,
	CONSTRAINT "chk_runtime_profiles_enabled" CHECK("enabled" in (0, 1)),
	CONSTRAINT "chk_runtime_profiles_default_not_removed" CHECK("id" <> "runtime_kind" or "removed_at_ms" is null),
	CONSTRAINT "chk_runtime_profiles_removed_disabled" CHECK("removed_at_ms" is null or "enabled" = 0),
	CONSTRAINT "chk_runtime_profiles_arguments_json" CHECK(json_valid("arguments_json") and json_type("arguments_json") = 'array'),
	CONSTRAINT "chk_runtime_profiles_environment_json" CHECK(json_valid("environment_json") and json_type("environment_json") = 'array')
);--> statement-breakpoint
CREATE UNIQUE INDEX `idx_runtime_profiles_kind_id` ON `runtime_profiles` (`runtime_kind`,`id`);--> statement-breakpoint
CREATE UNIQUE INDEX `idx_runtime_profiles_active_name` ON `runtime_profiles` (`runtime_kind`, "name" COLLATE NOCASE) WHERE "removed_at_ms" is null;--> statement-breakpoint
INSERT OR IGNORE INTO `runtime_profiles` (`id`, `runtime_kind`, `name`, `enabled`, `executable_path`, `login_folder`, `arguments_json`, `environment_json`, `created_at_ms`, `removed_at_ms`)
SELECT
	k.`kind`,
	k.`kind`,
	k.`label`,
	COALESCE(s.`enabled`, 0),
	COALESCE(s.`executable_path`, ''),
	NULL,
	'[]',
	'[]',
	0,
	NULL
FROM (
	SELECT 'opencode' AS `kind`, 'OpenCode' AS `label`
	UNION ALL SELECT 'codex', 'Codex'
	UNION ALL SELECT 'claude', 'Claude'
	UNION ALL SELECT 'antigravity', 'Antigravity'
) AS k
LEFT JOIN `agent_runtime_settings` AS s ON s.`runtime_kind` = k.`kind`;--> statement-breakpoint
INSERT OR IGNORE INTO `runtime_profiles` (`id`, `runtime_kind`, `name`, `enabled`, `executable_path`, `login_folder`, `arguments_json`, `environment_json`, `created_at_ms`, `removed_at_ms`)
SELECT `runtime_kind`, `runtime_kind`, `runtime_kind`, `enabled`, `executable_path`, NULL, '[]', '[]', 0, NULL
FROM `agent_runtime_settings`
WHERE `runtime_kind` NOT IN ('opencode', 'codex', 'claude', 'antigravity');--> statement-breakpoint
CREATE TABLE `__new_agent_runtime_settings` (
	`runtime_kind` text PRIMARY KEY NOT NULL,
	`policy_json` text,
	CONSTRAINT "chk_agent_runtime_settings_policy" CHECK("policy_json" is null or (json_valid("policy_json")
        and json_type("policy_json") is 'object'
        and json_type("policy_json", '$.defaults') is 'object'
        and json_type("policy_json", '$.roleOverrides') is 'object'))
);--> statement-breakpoint
INSERT INTO `__new_agent_runtime_settings` (`runtime_kind`, `policy_json`)
SELECT `runtime_kind`, `policy_json` FROM `agent_runtime_settings`;--> statement-breakpoint
DROP TABLE `agent_runtime_settings`;--> statement-breakpoint
ALTER TABLE `__new_agent_runtime_settings` RENAME TO `agent_runtime_settings`;--> statement-breakpoint
CREATE TABLE `__new_workspace_default_models` (
	`workspace_id` text PRIMARY KEY NOT NULL,
	`runtime_kind` text NOT NULL,
	`runtime_profile_id` text NOT NULL,
	`provider_id` text NOT NULL,
	`model_id` text NOT NULL,
	`variant` text,
	`profile_id` text,
	`speed` text,
	FOREIGN KEY (`workspace_id`) REFERENCES `workspaces`(`workspace_id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`runtime_kind`,`runtime_profile_id`) REFERENCES `runtime_profiles`(`runtime_kind`,`id`) ON UPDATE no action ON DELETE no action
);--> statement-breakpoint
INSERT INTO `__new_workspace_default_models` (`workspace_id`, `runtime_kind`, `runtime_profile_id`, `provider_id`, `model_id`, `variant`, `profile_id`, `speed`)
SELECT `workspace_id`, `runtime_kind`, `runtime_kind`, `provider_id`, `model_id`, `variant`, `profile_id`, `speed` FROM `workspace_default_models`;--> statement-breakpoint
DROP TABLE `workspace_default_models`;--> statement-breakpoint
ALTER TABLE `__new_workspace_default_models` RENAME TO `workspace_default_models`;--> statement-breakpoint
CREATE TABLE `__new_workspace_naming_models` (
	`workspace_id` text PRIMARY KEY NOT NULL,
	`runtime_kind` text NOT NULL,
	`runtime_profile_id` text NOT NULL,
	`provider_id` text NOT NULL,
	`model_id` text NOT NULL,
	`variant` text,
	FOREIGN KEY (`workspace_id`) REFERENCES `workspaces`(`workspace_id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`runtime_kind`,`runtime_profile_id`) REFERENCES `runtime_profiles`(`runtime_kind`,`id`) ON UPDATE no action ON DELETE no action
);--> statement-breakpoint
INSERT INTO `__new_workspace_naming_models` (`workspace_id`, `runtime_kind`, `runtime_profile_id`, `provider_id`, `model_id`, `variant`)
SELECT `workspace_id`, `runtime_kind`, `runtime_kind`, `provider_id`, `model_id`, `variant` FROM `workspace_naming_models`;--> statement-breakpoint
DROP TABLE `workspace_naming_models`;--> statement-breakpoint
ALTER TABLE `__new_workspace_naming_models` RENAME TO `workspace_naming_models`;--> statement-breakpoint
CREATE TABLE `__new_workspace_role_defaults` (
	`workspace_id` text NOT NULL,
	`role_id` text NOT NULL,
	`runtime_kind` text NOT NULL,
	`runtime_profile_id` text NOT NULL,
	`provider_id` text NOT NULL,
	`model_id` text NOT NULL,
	`variant` text,
	`profile_id` text,
	`speed` text,
	PRIMARY KEY(`workspace_id`, `role_id`),
	FOREIGN KEY (`workspace_id`) REFERENCES `workspaces`(`workspace_id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`runtime_kind`,`runtime_profile_id`) REFERENCES `runtime_profiles`(`runtime_kind`,`id`) ON UPDATE no action ON DELETE no action
);--> statement-breakpoint
INSERT INTO `__new_workspace_role_defaults` (`workspace_id`, `role_id`, `runtime_kind`, `runtime_profile_id`, `provider_id`, `model_id`, `variant`, `profile_id`, `speed`)
SELECT `workspace_id`, `role_id`, `runtime_kind`, `runtime_kind`, `provider_id`, `model_id`, `variant`, `profile_id`, `speed` FROM `workspace_role_defaults`;--> statement-breakpoint
DROP TABLE `workspace_role_defaults`;--> statement-breakpoint
ALTER TABLE `__new_workspace_role_defaults` RENAME TO `workspace_role_defaults`;--> statement-breakpoint
CREATE TABLE `__new_task_sessions` (
	`workspace_id` text NOT NULL,
	`task_id` text NOT NULL,
	`position` integer NOT NULL,
	`external_session_id` text NOT NULL,
	`role` text NOT NULL,
	`started_at_ms` integer NOT NULL,
	`last_activity_at_ms` integer,
	`runtime_kind` text NOT NULL,
	`runtime_profile_id` text NOT NULL,
	`working_directory` text NOT NULL,
	`model_runtime_kind` text,
	`model_provider_id` text,
	`model_id` text,
	`model_variant` text,
	`model_profile_id` text,
	`model_speed` text,
	PRIMARY KEY(`workspace_id`, `task_id`, `position`),
	FOREIGN KEY (`workspace_id`,`task_id`) REFERENCES `tasks`(`workspace_id`,`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`runtime_kind`,`runtime_profile_id`) REFERENCES `runtime_profiles`(`runtime_kind`,`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "chk_task_sessions_position" CHECK("position" >= 0),
	CONSTRAINT "chk_task_sessions_started_at" CHECK("started_at_ms" between -8640000000000000 and 8640000000000000),
	CONSTRAINT "chk_task_sessions_activity" CHECK("last_activity_at_ms" is null or "last_activity_at_ms" between 0 and 9007199254740991),
	CONSTRAINT "chk_task_sessions_model" CHECK(("model_runtime_kind" is null and "model_provider_id" is null and "model_id" is null and "model_variant" is null and "model_profile_id" is null and "model_speed" is null) or ("model_runtime_kind" is not null and "model_provider_id" is not null and "model_id" is not null))
);--> statement-breakpoint
INSERT INTO `__new_task_sessions` (`workspace_id`, `task_id`, `position`, `external_session_id`, `role`, `started_at_ms`, `last_activity_at_ms`, `runtime_kind`, `runtime_profile_id`, `working_directory`, `model_runtime_kind`, `model_provider_id`, `model_id`, `model_variant`, `model_profile_id`, `model_speed`)
SELECT `workspace_id`, `task_id`, `position`, `external_session_id`, `role`, `started_at_ms`, `last_activity_at_ms`, `runtime_kind`, `runtime_kind`, `working_directory`, `model_runtime_kind`, `model_provider_id`, `model_id`, `model_variant`, `model_profile_id`, `model_speed` FROM `task_sessions`;--> statement-breakpoint
DROP TABLE `task_sessions`;--> statement-breakpoint
ALTER TABLE `__new_task_sessions` RENAME TO `task_sessions`;--> statement-breakpoint
CREATE INDEX `idx_task_sessions_runtime_identity` ON `task_sessions` (`workspace_id`,`runtime_kind`,`external_session_id`);--> statement-breakpoint
CREATE TABLE `__new_workspace_sessions` (
	`workspace_id` text NOT NULL,
	`id` text NOT NULL,
	`runtime_kind` text NOT NULL,
	`runtime_profile_id` text NOT NULL,
	`external_session_id` text,
	`execution_kind` text NOT NULL,
	`working_directory` text NOT NULL,
	`branch_name` text,
	`worktree_state` text,
	`role_snapshot_id` text,
	`role_snapshot_name` text,
	`role_snapshot_system_prompt` text,
	`model_runtime_kind` text,
	`model_provider_id` text,
	`model_id` text,
	`model_variant` text,
	`model_profile_id` text,
	`model_speed` text,
	`generated_title` text,
	`manual_title` text,
	`target_branch` text,
	`target_remote` text,
	`created_at_ms` integer NOT NULL,
	`last_activity_at_ms` integer,
	`updated_at_ms` integer NOT NULL,
	`archived_at_ms` integer,
	PRIMARY KEY(`workspace_id`, `id`),
	FOREIGN KEY (`workspace_id`) REFERENCES `workspaces`(`workspace_id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`runtime_kind`,`runtime_profile_id`) REFERENCES `runtime_profiles`(`runtime_kind`,`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "chk_workspace_sessions_execution" CHECK(("execution_kind" = 'local_repo_root' and "branch_name" is null and "worktree_state" is null) or ("execution_kind" = 'local_worktree' and "worktree_state" in ('present', 'removed'))),
	CONSTRAINT "chk_workspace_sessions_role" CHECK(("role_snapshot_id" is null and "role_snapshot_name" is null and "role_snapshot_system_prompt" is null) or ("role_snapshot_id" is not null and "role_snapshot_name" is not null and "role_snapshot_system_prompt" is not null)),
	CONSTRAINT "chk_workspace_sessions_model" CHECK(("model_runtime_kind" is null and "model_provider_id" is null and "model_id" is null and "model_variant" is null and "model_profile_id" is null and "model_speed" is null) or ("model_runtime_kind" = "runtime_kind" and "model_provider_id" is not null and "model_id" is not null))
);--> statement-breakpoint
INSERT INTO `__new_workspace_sessions` (`workspace_id`, `id`, `runtime_kind`, `runtime_profile_id`, `external_session_id`, `execution_kind`, `working_directory`, `branch_name`, `worktree_state`, `role_snapshot_id`, `role_snapshot_name`, `role_snapshot_system_prompt`, `model_runtime_kind`, `model_provider_id`, `model_id`, `model_variant`, `model_profile_id`, `model_speed`, `generated_title`, `manual_title`, `target_branch`, `target_remote`, `created_at_ms`, `last_activity_at_ms`, `updated_at_ms`, `archived_at_ms`)
SELECT `workspace_id`, `id`, `runtime_kind`, `runtime_kind`, `external_session_id`, `execution_kind`, `working_directory`, `branch_name`, `worktree_state`, `role_snapshot_id`, `role_snapshot_name`, `role_snapshot_system_prompt`, `model_runtime_kind`, `model_provider_id`, `model_id`, `model_variant`, `model_profile_id`, `model_speed`, `generated_title`, `manual_title`, `target_branch`, `target_remote`, `created_at_ms`, `last_activity_at_ms`, `updated_at_ms`, `archived_at_ms` FROM `workspace_sessions`;--> statement-breakpoint
DROP TABLE `workspace_sessions`;--> statement-breakpoint
ALTER TABLE `__new_workspace_sessions` RENAME TO `workspace_sessions`;--> statement-breakpoint
CREATE UNIQUE INDEX `idx_workspace_sessions_runtime_identity` ON `workspace_sessions` (`workspace_id`,`runtime_kind`,`external_session_id`);--> statement-breakpoint
CREATE INDEX `idx_workspace_sessions_active_updated` ON `workspace_sessions` (`workspace_id`,`archived_at_ms`,`updated_at_ms`);--> statement-breakpoint
CREATE TABLE `__new_runtime_handoffs` (
	`workspace_id` text NOT NULL,
	`workspace_session_id` text,
	`task_id` text,
	`task_role` text,
	`first_runtime` text,
	`first_session_id` text,
	`working_directory` text NOT NULL,
	`ordinal` integer NOT NULL,
	`source_runtime` text NOT NULL,
	`source_runtime_profile_id` text NOT NULL,
	`source_session_id` text NOT NULL,
	`target_runtime` text NOT NULL,
	`target_runtime_profile_id` text NOT NULL,
	`target_session_id` text NOT NULL,
	`first_message_id` text NOT NULL,
	`partial_history` integer NOT NULL,
	`context_prefix` text,
	PRIMARY KEY(`workspace_id`, `target_runtime`, `target_session_id`),
	FOREIGN KEY (`workspace_id`,`workspace_session_id`) REFERENCES `workspace_sessions`(`workspace_id`,`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`workspace_id`,`task_id`) REFERENCES `tasks`(`workspace_id`,`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`source_runtime`,`source_runtime_profile_id`) REFERENCES `runtime_profiles`(`runtime_kind`,`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`target_runtime`,`target_runtime_profile_id`) REFERENCES `runtime_profiles`(`runtime_kind`,`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "chk_runtime_handoffs_owner" CHECK(("workspace_session_id" is not null and "task_id" is null and "task_role" is null and "first_runtime" is null and "first_session_id" is null) or ("workspace_session_id" is null and "task_id" is not null and "task_role" is not null and "first_runtime" is not null and "first_session_id" is not null)),
	CONSTRAINT "chk_runtime_handoffs_ordinal" CHECK("ordinal" >= 0),
	CONSTRAINT "chk_runtime_handoffs_runtime" CHECK("source_runtime_profile_id" <> "target_runtime_profile_id"),
	CONSTRAINT "chk_runtime_handoffs_partial" CHECK("partial_history" in (0, 1))
);--> statement-breakpoint
INSERT INTO `__new_runtime_handoffs` (`workspace_id`, `workspace_session_id`, `task_id`, `task_role`, `first_runtime`, `first_session_id`, `working_directory`, `ordinal`, `source_runtime`, `source_runtime_profile_id`, `source_session_id`, `target_runtime`, `target_runtime_profile_id`, `target_session_id`, `first_message_id`, `partial_history`, `context_prefix`)
SELECT `workspace_id`, `workspace_session_id`, `task_id`, `task_role`, `first_runtime`, `first_session_id`, `working_directory`, `ordinal`, `source_runtime`, `source_runtime`, `source_session_id`, `target_runtime`, `target_runtime`, `target_session_id`, `first_message_id`, `partial_history`, `context_prefix` FROM `runtime_handoffs`;--> statement-breakpoint
DROP TABLE `runtime_handoffs`;--> statement-breakpoint
ALTER TABLE `__new_runtime_handoffs` RENAME TO `runtime_handoffs`;--> statement-breakpoint
CREATE UNIQUE INDEX `idx_runtime_handoffs_workspace_chat` ON `runtime_handoffs` (`workspace_id`,`workspace_session_id`,`ordinal`);--> statement-breakpoint
CREATE UNIQUE INDEX `idx_runtime_handoffs_task_chat` ON `runtime_handoffs` (`workspace_id`,`task_id`,`task_role`,`first_runtime`,`first_session_id`,`working_directory`,`ordinal`);--> statement-breakpoint
CREATE INDEX `idx_runtime_handoffs_source` ON `runtime_handoffs` (`workspace_id`,`source_runtime`,`source_session_id`);
