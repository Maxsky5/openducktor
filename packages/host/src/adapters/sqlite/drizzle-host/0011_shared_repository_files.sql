CREATE TABLE `task_branch_claims` (
	`workspace_id` text NOT NULL,
	`task_id` text NOT NULL,
	`branch_name` text NOT NULL,
	PRIMARY KEY(`workspace_id`, `task_id`, `branch_name`),
	FOREIGN KEY (`workspace_id`,`task_id`) REFERENCES `tasks`(`workspace_id`,`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `idx_task_branch_claims_branch` ON `task_branch_claims` (`workspace_id`,`branch_name`);--> statement-breakpoint
CREATE TABLE `workspace_shared_setting_overrides` (
	`workspace_id` text NOT NULL,
	`setting_key` text NOT NULL,
	PRIMARY KEY(`workspace_id`, `setting_key`),
	FOREIGN KEY (`workspace_id`) REFERENCES `workspaces`(`workspace_id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `repository_workflow_versions` (
	`workflow_id` text NOT NULL,
	`version` integer NOT NULL,
	`workspace_id` text NOT NULL,
	`content_digest` text NOT NULL,
	`published_at_ms` integer NOT NULL,
	`roles_json` text NOT NULL,
	`document_json` text NOT NULL,
	PRIMARY KEY(`workflow_id`, `version`),
	FOREIGN KEY (`workspace_id`) REFERENCES `workspaces`(`workspace_id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "chk_repository_workflow_versions_version" CHECK("version" >= 1)
);
--> statement-breakpoint
CREATE INDEX `idx_repository_workflow_versions_workspace` ON `repository_workflow_versions` (`workspace_id`);--> statement-breakpoint
ALTER TABLE `workspaces` ADD `shared_files_trusted_repo_path` text;--> statement-breakpoint
ALTER TABLE `workspaces` ADD `shared_files_trusted_commands_digest` text;