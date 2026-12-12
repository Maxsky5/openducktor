CREATE TABLE `checkouts` (
	`workspace_id` text PRIMARY KEY NOT NULL,
	`repo_path` text NOT NULL,
	`worktree_base_path` text,
	`trusted_repo_path` text,
	`trusted_commands_digest` text,
	`pending_removal_worktree_path` text
);
--> statement-breakpoint
CREATE INDEX `idx_checkouts_repo_path` ON `checkouts` (`repo_path`);--> statement-breakpoint
CREATE TABLE `runner_identity` (
	`singleton_id` integer PRIMARY KEY NOT NULL,
	`runner_id` text NOT NULL,
	CONSTRAINT "chk_runner_identity_singleton" CHECK("singleton_id" = 1)
);
--> statement-breakpoint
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
);
--> statement-breakpoint
CREATE UNIQUE INDEX `idx_runtime_profiles_kind_id` ON `runtime_profiles` (`runtime_kind`,`id`);--> statement-breakpoint
CREATE UNIQUE INDEX `idx_runtime_profiles_active_name` ON `runtime_profiles` (`runtime_kind`,"name" COLLATE NOCASE) WHERE "removed_at_ms" is null;--> statement-breakpoint
CREATE TABLE `task_branch_claims` (
	`workspace_id` text NOT NULL,
	`task_id` text NOT NULL,
	`branch_name` text NOT NULL,
	PRIMARY KEY(`workspace_id`, `task_id`, `branch_name`),
	FOREIGN KEY (`workspace_id`) REFERENCES `checkouts`(`workspace_id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `idx_task_branch_claims_branch` ON `task_branch_claims` (`workspace_id`,`branch_name`);