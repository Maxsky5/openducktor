PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_workspaces` (
	`workspace_id` text PRIMARY KEY NOT NULL,
	`workspace_name` text NOT NULL,
	`abbreviation` text,
	`tile_color` text,
	`repo_path` text NOT NULL,
	`worktree_base_path` text,
	`branch_prefix` text NOT NULL,
	`default_target_remote` text,
	`default_target_branch` text NOT NULL,
	`default_action_id` text,
	`closed` integer NOT NULL,
	`shared_files_trusted_repo_path` text,
	`shared_files_trusted_commands_digest` text,
	CONSTRAINT "chk_workspaces_closed" CHECK("closed" in (0, 1))
);
--> statement-breakpoint
INSERT INTO `__new_workspaces`("workspace_id", "workspace_name", "abbreviation", "tile_color", "repo_path", "worktree_base_path", "branch_prefix", "default_target_remote", "default_target_branch", "default_action_id", "closed", "shared_files_trusted_repo_path", "shared_files_trusted_commands_digest") SELECT "workspace_id", "workspace_name", "abbreviation", "tile_color", "repo_path", "worktree_base_path", "branch_prefix", "default_target_remote", "default_target_branch", "default_action_id", "closed", "shared_files_trusted_repo_path", "shared_files_trusted_commands_digest" FROM `workspaces`;--> statement-breakpoint
DROP TABLE `workspaces`;--> statement-breakpoint
ALTER TABLE `__new_workspaces` RENAME TO `workspaces`;--> statement-breakpoint
PRAGMA foreign_keys=ON;--> statement-breakpoint
CREATE INDEX `idx_workspaces_repo_path` ON `workspaces` (`repo_path`);