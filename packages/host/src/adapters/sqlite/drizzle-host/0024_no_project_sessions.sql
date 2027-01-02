PRAGMA foreign_keys=OFF;--> statement-breakpoint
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
	`worktree_origin` text,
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
	`pull_request` text,
	`pull_request_merge_action` text,
	PRIMARY KEY(`workspace_id`, `id`),
	FOREIGN KEY (`workspace_id`) REFERENCES `workspaces`(`workspace_id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`runner_id`) REFERENCES `runners`(`runner_id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "chk_worktree_origin" CHECK("worktree_origin" is null or ("execution_kind" = 'local_worktree' and "worktree_state" is 'present' and "worktree_origin" in ('created_for_session','reused'))),
	CONSTRAINT "chk_workspace_sessions_execution" CHECK(("execution_kind" = 'local_repo_root' and "branch_name" is null and "worktree_state" is null) or ("execution_kind" = 'local_worktree' and "worktree_state" in ('present', 'removed')) or ("execution_kind" = 'session_folder' and "branch_name" is null and "worktree_state" in ('present', 'removed'))),
	CONSTRAINT "chk_workspace_sessions_role" CHECK(("role_snapshot_id" is null and "role_snapshot_name" is null and "role_snapshot_system_prompt" is null) or ("role_snapshot_id" is not null and "role_snapshot_name" is not null and "role_snapshot_system_prompt" is not null)),
	CONSTRAINT "chk_workspace_sessions_pull_request" CHECK("pull_request" is null or json_valid("pull_request")),
	CONSTRAINT "chk_workspace_sessions_pull_request_merge_action" CHECK("pull_request_merge_action" is null or "pull_request_merge_action" in ('keep', 'archive', 'archive_and_remove_worktree')),
	CONSTRAINT "chk_workspace_sessions_model" CHECK(("model_runtime_kind" is null and "model_provider_id" is null and "model_id" is null and "model_variant" is null and "model_profile_id" is null and "model_speed" is null) or ("model_runtime_kind" = "runtime_kind" and "model_provider_id" is not null and "model_id" is not null))
);
--> statement-breakpoint
INSERT INTO `__new_workspace_sessions`("workspace_id", "id", "runtime_kind", "runtime_profile_id", "runner_id", "external_session_id", "execution_kind", "working_directory", "branch_name", "worktree_origin", "worktree_state", "role_snapshot_id", "role_snapshot_name", "role_snapshot_system_prompt", "model_runtime_kind", "model_provider_id", "model_id", "model_variant", "model_profile_id", "model_speed", "generated_title", "manual_title", "target_branch", "target_remote", "created_at_ms", "last_activity_at_ms", "updated_at_ms", "archived_at_ms", "mcp_server_overrides", "pull_request", "pull_request_merge_action") SELECT "workspace_id", "id", "runtime_kind", "runtime_profile_id", "runner_id", "external_session_id", "execution_kind", "working_directory", "branch_name", "worktree_origin", "worktree_state", "role_snapshot_id", "role_snapshot_name", "role_snapshot_system_prompt", "model_runtime_kind", "model_provider_id", "model_id", "model_variant", "model_profile_id", "model_speed", "generated_title", "manual_title", "target_branch", "target_remote", "created_at_ms", "last_activity_at_ms", "updated_at_ms", "archived_at_ms", "mcp_server_overrides", "pull_request", "pull_request_merge_action" FROM `workspace_sessions`;--> statement-breakpoint
DROP TABLE `workspace_sessions`;--> statement-breakpoint
ALTER TABLE `__new_workspace_sessions` RENAME TO `workspace_sessions`;--> statement-breakpoint
PRAGMA foreign_keys=ON;--> statement-breakpoint
CREATE UNIQUE INDEX `idx_workspace_sessions_runtime_identity` ON `workspace_sessions` (`runner_id`,`workspace_id`,`runtime_kind`,`external_session_id`);--> statement-breakpoint
CREATE INDEX `idx_workspace_sessions_active_updated` ON `workspace_sessions` (`workspace_id`,`archived_at_ms`,`updated_at_ms`);