CREATE TABLE `runner_binding` (
	`singleton_id` integer PRIMARY KEY NOT NULL,
	`server_id` text NOT NULL,
	`server_url` text NOT NULL,
	`allow_http` integer NOT NULL,
	CONSTRAINT "chk_runner_binding_singleton" CHECK("singleton_id" = 1),
	CONSTRAINT "chk_runner_http" CHECK("allow_http" in (0, 1))
);
--> statement-breakpoint
CREATE TABLE `runner_journal_state` (
	`singleton_id` integer PRIMARY KEY NOT NULL,
	`last_cursor` integer DEFAULT 0 NOT NULL,
	CONSTRAINT "chk_runner_journal_singleton" CHECK("singleton_id" = 1),
	CONSTRAINT "chk_last_cursor" CHECK("last_cursor" between 0 and 9007199254740991)
);
--> statement-breakpoint
CREATE TABLE `runner_session_facts` (
	`cursor` integer PRIMARY KEY NOT NULL,
	`fact_json` text NOT NULL,
	CONSTRAINT "chk_fact_cursor" CHECK("cursor" between 1 and 9007199254740991)
);
--> statement-breakpoint
CREATE TABLE `runner_workspace_overrides` (
	`workspace_id` text PRIMARY KEY NOT NULL,
	`actions_json` text,
	`before_removal_json` text,
	`copy_paths_json` text,
	`environment_json` text,
	`local_actions_json` text,
	`local_default_action_id` text,
	`local_before_removal_json` text,
	`local_copy_paths_json` text,
	FOREIGN KEY (`workspace_id`) REFERENCES `checkouts`(`workspace_id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_checkouts` (
	`workspace_id` text PRIMARY KEY NOT NULL,
	`repo_path` text NOT NULL,
	`worktree_base_path` text,
	`trusted_repo_path` text,
	`trusted_commands_digest` text,
	`trust_declined` integer DEFAULT false NOT NULL,
	`pending_removal_worktree_path` text,
	CONSTRAINT "chk_trust_declined" CHECK("trust_declined" in (0, 1)),
	CONSTRAINT "chk_decline_without_grant" CHECK("trust_declined" = 0 or ("trusted_repo_path" is null and "trusted_commands_digest" is null))
);
--> statement-breakpoint
INSERT INTO `__new_checkouts`("workspace_id", "repo_path", "worktree_base_path", "trusted_repo_path", "trusted_commands_digest", "trust_declined", "pending_removal_worktree_path") SELECT "workspace_id", "repo_path", "worktree_base_path", "trusted_repo_path", "trusted_commands_digest", 0, "pending_removal_worktree_path" FROM `checkouts`;--> statement-breakpoint
DROP TABLE `checkouts`;--> statement-breakpoint
ALTER TABLE `__new_checkouts` RENAME TO `checkouts`;--> statement-breakpoint
PRAGMA foreign_keys=ON;--> statement-breakpoint
CREATE INDEX `idx_checkouts_repo_path` ON `checkouts` (`repo_path`);--> statement-breakpoint
INSERT INTO runner_journal_state (singleton_id, last_cursor) VALUES (1, 0);
