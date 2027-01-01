ALTER TABLE `workspaces` ADD `branch_auto_update` integer DEFAULT 0 NOT NULL CONSTRAINT "chk_workspaces_branch_auto_update" CHECK("branch_auto_update" in (0, 1));--> statement-breakpoint
ALTER TABLE `workspaces` ADD `branch_auto_update_interval_minutes` integer DEFAULT 5 NOT NULL;
