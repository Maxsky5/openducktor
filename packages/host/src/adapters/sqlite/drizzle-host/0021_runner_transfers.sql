CREATE TABLE `runner_transfers` (
	`move_id` text PRIMARY KEY NOT NULL,
	`workspace_id` text NOT NULL,
	`owner_kind` text NOT NULL,
	`owner_id` text NOT NULL,
	`source_runner_id` text NOT NULL,
	`target_runner_id` text NOT NULL,
	`phase` text NOT NULL,
	`decision` text,
	`source_cleanup` text,
	`target_cleanup` text,
	`failure` text,
	CONSTRAINT "chk_transfer_owner" CHECK("owner_kind" in ('task','workspace_session')),
	CONSTRAINT "chk_transfer_target" CHECK("target_runner_id" <> "source_runner_id"),
	CONSTRAINT "chk_transfer_phase" CHECK("phase" in ('waiting','preparing','moving')),
	CONSTRAINT "chk_transfer_decision" CHECK("decision" in ('committed','failed','cancelled')),
	CONSTRAINT "chk_transfer_source_cleanup" CHECK("source_cleanup" is null or json_valid("source_cleanup")),
	CONSTRAINT "chk_transfer_target_cleanup" CHECK("target_cleanup" is null or json_valid("target_cleanup")),
	CONSTRAINT "chk_transfer_failure" CHECK("failure" is null or json_valid("failure"))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `one_active_transfer` ON `runner_transfers` (`workspace_id`,`owner_kind`,`owner_id`) WHERE "decision" is null;--> statement-breakpoint
ALTER TABLE workspace_sessions ADD COLUMN worktree_origin TEXT
 CONSTRAINT chk_worktree_origin CHECK (worktree_origin IS NULL OR (
   execution_kind = 'local_worktree' AND worktree_state IS 'present'
   AND worktree_origin IN ('created_for_session','reused')
 ));
