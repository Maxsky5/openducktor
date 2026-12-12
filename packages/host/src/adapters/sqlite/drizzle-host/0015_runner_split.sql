CREATE TABLE `runners` (
	`runner_id` text PRIMARY KEY NOT NULL
);
--> statement-breakpoint
INSERT INTO `runners` (`runner_id`) SELECT `runner_id` FROM `runner`.`runner_identity`;--> statement-breakpoint
DELETE FROM `runner`.`task_branch_claims`;--> statement-breakpoint
DELETE FROM `runner`.`runtime_profiles`;--> statement-breakpoint
DELETE FROM `runner`.`checkouts`;--> statement-breakpoint
INSERT INTO `runner`.`checkouts` (`workspace_id`, `repo_path`, `worktree_base_path`, `trusted_repo_path`, `trusted_commands_digest`, `pending_removal_worktree_path`) SELECT `workspaces`.`workspace_id`, `workspaces`.`repo_path`, `workspaces`.`worktree_base_path`, `workspaces`.`shared_files_trusted_repo_path`, `workspaces`.`shared_files_trusted_commands_digest`, `workspace_removals`.`pending_worktree_path` FROM `workspaces` LEFT JOIN `workspace_removals` ON `workspace_removals`.`workspace_id` = `workspaces`.`workspace_id`;--> statement-breakpoint
INSERT INTO `runner`.`task_branch_claims` (`workspace_id`, `task_id`, `branch_name`) SELECT `workspace_id`, `task_id`, `branch_name` FROM `task_branch_claims`;--> statement-breakpoint
INSERT INTO `runner`.`runtime_profiles` (`id`, `runtime_kind`, `name`, `enabled`, `executable_path`, `login_folder`, `arguments_json`, `environment_json`, `created_at_ms`, `removed_at_ms`) SELECT `id`, `runtime_kind`, `name`, `enabled`, `executable_path`, `login_folder`, `arguments_json`, `environment_json`, `created_at_ms`, `removed_at_ms` FROM `runtime_profiles`;--> statement-breakpoint
ALTER TABLE `tasks` ADD `runner_id` text REFERENCES runners(runner_id);--> statement-breakpoint
UPDATE `tasks` SET `runner_id` = (SELECT `runner_id` FROM `runners`) WHERE EXISTS (SELECT 1 FROM `task_sessions` WHERE `task_sessions`.`workspace_id` = `tasks`.`workspace_id` AND `task_sessions`.`task_id` = `tasks`.`id`) OR EXISTS (SELECT 1 FROM `task_branch_claims` WHERE `task_branch_claims`.`workspace_id` = `tasks`.`workspace_id` AND `task_branch_claims`.`task_id` = `tasks`.`id`) OR EXISTS (SELECT 1 FROM `temp`.`runner_split_task_worktrees` WHERE `runner_split_task_worktrees`.`workspace_id` = `tasks`.`workspace_id` AND `runner_split_task_worktrees`.`task_id` = `tasks`.`id`);--> statement-breakpoint
DROP TABLE `task_branch_claims`;--> statement-breakpoint
DROP TABLE `runtime_profiles`;--> statement-breakpoint
PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_runtime_handoffs` (
	`workspace_id` text NOT NULL,
	`workspace_session_id` text,
	`task_id` text,
	`task_role` text,
	`runner_id` text NOT NULL,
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
	FOREIGN KEY (`runner_id`) REFERENCES `runners`(`runner_id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`workspace_id`,`workspace_session_id`) REFERENCES `workspace_sessions`(`workspace_id`,`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`workspace_id`,`task_id`) REFERENCES `tasks`(`workspace_id`,`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "chk_runtime_handoffs_owner" CHECK(("workspace_session_id" is not null and "task_id" is null and "task_role" is null and "first_runtime" is null and "first_session_id" is null) or ("workspace_session_id" is null and "task_id" is not null and "task_role" is not null and "first_runtime" is not null and "first_session_id" is not null)),
	CONSTRAINT "chk_runtime_handoffs_ordinal" CHECK("ordinal" >= 0),
	CONSTRAINT "chk_runtime_handoffs_runtime" CHECK("source_runtime_profile_id" <> "target_runtime_profile_id"),
	CONSTRAINT "chk_runtime_handoffs_partial" CHECK("partial_history" in (0, 1))
);
--> statement-breakpoint
INSERT INTO `__new_runtime_handoffs`("workspace_id", "workspace_session_id", "task_id", "task_role", "runner_id", "first_runtime", "first_session_id", "working_directory", "ordinal", "source_runtime", "source_runtime_profile_id", "source_session_id", "target_runtime", "target_runtime_profile_id", "target_session_id", "first_message_id", "partial_history", "context_prefix") SELECT "workspace_id", "workspace_session_id", "task_id", "task_role", (SELECT `runner_id` FROM `runners`), "first_runtime", "first_session_id", "working_directory", "ordinal", "source_runtime", "source_runtime_profile_id", "source_session_id", "target_runtime", "target_runtime_profile_id", "target_session_id", "first_message_id", "partial_history", "context_prefix" FROM `runtime_handoffs`;--> statement-breakpoint
DROP TABLE `runtime_handoffs`;--> statement-breakpoint
ALTER TABLE `__new_runtime_handoffs` RENAME TO `runtime_handoffs`;--> statement-breakpoint
PRAGMA foreign_keys=ON;--> statement-breakpoint
CREATE UNIQUE INDEX `idx_runtime_handoffs_workspace_chat` ON `runtime_handoffs` (`workspace_id`,`workspace_session_id`,`ordinal`);--> statement-breakpoint
CREATE UNIQUE INDEX `idx_runtime_handoffs_task_chat` ON `runtime_handoffs` (`workspace_id`,`task_id`,`task_role`,`first_runtime`,`first_session_id`,`working_directory`,`ordinal`);--> statement-breakpoint
CREATE INDEX `idx_runtime_handoffs_source` ON `runtime_handoffs` (`workspace_id`,`source_runtime`,`source_session_id`);--> statement-breakpoint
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
	`runner_id` text NOT NULL,
	`working_directory` text NOT NULL,
	`model_runtime_kind` text,
	`model_provider_id` text,
	`model_id` text,
	`model_variant` text,
	`model_profile_id` text,
	`model_speed` text,
	`mcp_server_overrides` text,
	PRIMARY KEY(`workspace_id`, `task_id`, `position`),
	FOREIGN KEY (`runner_id`) REFERENCES `runners`(`runner_id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`workspace_id`,`task_id`) REFERENCES `tasks`(`workspace_id`,`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "chk_task_sessions_position" CHECK("position" >= 0),
	CONSTRAINT "chk_task_sessions_started_at" CHECK("started_at_ms" between -8640000000000000 and 8640000000000000),
	CONSTRAINT "chk_task_sessions_activity" CHECK("last_activity_at_ms" is null or "last_activity_at_ms" between 0 and 9007199254740991),
	CONSTRAINT "chk_task_sessions_model" CHECK(("model_runtime_kind" is null and "model_provider_id" is null and "model_id" is null and "model_variant" is null and "model_profile_id" is null and "model_speed" is null) or ("model_runtime_kind" is not null and "model_provider_id" is not null and "model_id" is not null))
);
--> statement-breakpoint
INSERT INTO `__new_task_sessions`("workspace_id", "task_id", "position", "external_session_id", "role", "started_at_ms", "last_activity_at_ms", "runtime_kind", "runtime_profile_id", "runner_id", "working_directory", "model_runtime_kind", "model_provider_id", "model_id", "model_variant", "model_profile_id", "model_speed", "mcp_server_overrides") SELECT "workspace_id", "task_id", "position", "external_session_id", "role", "started_at_ms", "last_activity_at_ms", "runtime_kind", "runtime_profile_id", (SELECT `runner_id` FROM `runners`), "working_directory", "model_runtime_kind", "model_provider_id", "model_id", "model_variant", "model_profile_id", "model_speed", "mcp_server_overrides" FROM `task_sessions`;--> statement-breakpoint
DROP TABLE `task_sessions`;--> statement-breakpoint
ALTER TABLE `__new_task_sessions` RENAME TO `task_sessions`;--> statement-breakpoint
CREATE INDEX `idx_task_sessions_runtime_identity` ON `task_sessions` (`workspace_id`,`runtime_kind`,`external_session_id`);--> statement-breakpoint
CREATE TABLE `__new_workspace_sessions` (
	`workspace_id` text NOT NULL,
	`id` text NOT NULL,
	`runtime_kind` text NOT NULL,
	`runtime_profile_id` text NOT NULL,
	`runner_id` text NOT NULL,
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
	`mcp_server_overrides` text,
	PRIMARY KEY(`workspace_id`, `id`),
	FOREIGN KEY (`workspace_id`) REFERENCES `workspaces`(`workspace_id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`runner_id`) REFERENCES `runners`(`runner_id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "chk_workspace_sessions_execution" CHECK(("execution_kind" = 'local_repo_root' and "branch_name" is null and "worktree_state" is null) or ("execution_kind" = 'local_worktree' and "worktree_state" in ('present', 'removed'))),
	CONSTRAINT "chk_workspace_sessions_role" CHECK(("role_snapshot_id" is null and "role_snapshot_name" is null and "role_snapshot_system_prompt" is null) or ("role_snapshot_id" is not null and "role_snapshot_name" is not null and "role_snapshot_system_prompt" is not null)),
	CONSTRAINT "chk_workspace_sessions_model" CHECK(("model_runtime_kind" is null and "model_provider_id" is null and "model_id" is null and "model_variant" is null and "model_profile_id" is null and "model_speed" is null) or ("model_runtime_kind" = "runtime_kind" and "model_provider_id" is not null and "model_id" is not null))
);
--> statement-breakpoint
INSERT INTO `__new_workspace_sessions`("workspace_id", "id", "runtime_kind", "runtime_profile_id", "runner_id", "external_session_id", "execution_kind", "working_directory", "branch_name", "worktree_state", "role_snapshot_id", "role_snapshot_name", "role_snapshot_system_prompt", "model_runtime_kind", "model_provider_id", "model_id", "model_variant", "model_profile_id", "model_speed", "generated_title", "manual_title", "target_branch", "target_remote", "created_at_ms", "last_activity_at_ms", "updated_at_ms", "archived_at_ms", "mcp_server_overrides") SELECT "workspace_id", "id", "runtime_kind", "runtime_profile_id", (SELECT `runner_id` FROM `runners`), "external_session_id", "execution_kind", "working_directory", "branch_name", "worktree_state", "role_snapshot_id", "role_snapshot_name", "role_snapshot_system_prompt", "model_runtime_kind", "model_provider_id", "model_id", "model_variant", "model_profile_id", "model_speed", "generated_title", "manual_title", "target_branch", "target_remote", "created_at_ms", "last_activity_at_ms", "updated_at_ms", "archived_at_ms", "mcp_server_overrides" FROM `workspace_sessions`;--> statement-breakpoint
DROP TABLE `workspace_sessions`;--> statement-breakpoint
ALTER TABLE `__new_workspace_sessions` RENAME TO `workspace_sessions`;--> statement-breakpoint
CREATE UNIQUE INDEX `idx_workspace_sessions_runtime_identity` ON `workspace_sessions` (`workspace_id`,`runtime_kind`,`external_session_id`);--> statement-breakpoint
CREATE INDEX `idx_workspace_sessions_active_updated` ON `workspace_sessions` (`workspace_id`,`archived_at_ms`,`updated_at_ms`);--> statement-breakpoint
CREATE TABLE `__new_workspace_default_models` (
	`workspace_id` text PRIMARY KEY NOT NULL,
	`runtime_kind` text NOT NULL,
	`runtime_profile_id` text NOT NULL,
	`provider_id` text NOT NULL,
	`model_id` text NOT NULL,
	`variant` text,
	`profile_id` text,
	`speed` text,
	FOREIGN KEY (`workspace_id`) REFERENCES `workspaces`(`workspace_id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
INSERT INTO `__new_workspace_default_models`("workspace_id", "runtime_kind", "runtime_profile_id", "provider_id", "model_id", "variant", "profile_id", "speed") SELECT "workspace_id", "runtime_kind", "runtime_profile_id", "provider_id", "model_id", "variant", "profile_id", "speed" FROM `workspace_default_models`;--> statement-breakpoint
DROP TABLE `workspace_default_models`;--> statement-breakpoint
ALTER TABLE `__new_workspace_default_models` RENAME TO `workspace_default_models`;--> statement-breakpoint
CREATE TABLE `__new_workspace_naming_models` (
	`workspace_id` text PRIMARY KEY NOT NULL,
	`runtime_kind` text NOT NULL,
	`runtime_profile_id` text NOT NULL,
	`provider_id` text NOT NULL,
	`model_id` text NOT NULL,
	`variant` text,
	FOREIGN KEY (`workspace_id`) REFERENCES `workspaces`(`workspace_id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
INSERT INTO `__new_workspace_naming_models`("workspace_id", "runtime_kind", "runtime_profile_id", "provider_id", "model_id", "variant") SELECT "workspace_id", "runtime_kind", "runtime_profile_id", "provider_id", "model_id", "variant" FROM `workspace_naming_models`;--> statement-breakpoint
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
	FOREIGN KEY (`workspace_id`) REFERENCES `workspaces`(`workspace_id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
INSERT INTO `__new_workspace_role_defaults`("workspace_id", "role_id", "runtime_kind", "runtime_profile_id", "provider_id", "model_id", "variant", "profile_id", "speed") SELECT "workspace_id", "role_id", "runtime_kind", "runtime_profile_id", "provider_id", "model_id", "variant", "profile_id", "speed" FROM `workspace_role_defaults`;--> statement-breakpoint
DROP TABLE `workspace_role_defaults`;--> statement-breakpoint
ALTER TABLE `__new_workspace_role_defaults` RENAME TO `workspace_role_defaults`;--> statement-breakpoint
DROP INDEX `idx_workspaces_repo_path`;--> statement-breakpoint
ALTER TABLE `workspaces` DROP COLUMN `repo_path`;--> statement-breakpoint
ALTER TABLE `workspaces` DROP COLUMN `worktree_base_path`;--> statement-breakpoint
ALTER TABLE `workspaces` DROP COLUMN `shared_files_trusted_repo_path`;--> statement-breakpoint
ALTER TABLE `workspaces` DROP COLUMN `shared_files_trusted_commands_digest`;--> statement-breakpoint
ALTER TABLE `workspace_removals` DROP COLUMN `pending_worktree_path`;