CREATE TABLE `routine_runs` (
	`id` text PRIMARY KEY NOT NULL,
	`routine_id` text NOT NULL,
	`trigger` text NOT NULL,
	`due_at_ms` integer,
	`result` text NOT NULL,
	`reason` text,
	`session_id` text,
	`started_at_ms` integer,
	`cleaned_up_at_ms` integer,
	`created_at_ms` integer NOT NULL,
	FOREIGN KEY (`routine_id`) REFERENCES `routines`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "chk_routine_runs_trigger" CHECK("trigger" in ('schedule', 'manual')),
	CONSTRAINT "chk_routine_runs_result" CHECK("result" in ('starting', 'started', 'skipped', 'missed', 'failed')),
	CONSTRAINT "chk_routine_runs_due" CHECK(("trigger" = 'manual') = ("due_at_ms" is null)),
	CONSTRAINT "chk_routine_runs_reason" CHECK(("result" in ('starting', 'started')) = ("reason" is null) and ("reason" is null or json_valid("reason")))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `idx_routine_runs_due` ON `routine_runs` (`routine_id`,`due_at_ms`);--> statement-breakpoint
CREATE INDEX `idx_routine_runs_created` ON `routine_runs` (`routine_id`,`created_at_ms`);--> statement-breakpoint
CREATE TABLE `routines` (
	`id` text PRIMARY KEY NOT NULL,
	`workspace_id` text NOT NULL,
	`name` text NOT NULL,
	`state` text NOT NULL,
	`schedule` text NOT NULL,
	`next_run_at_ms` integer,
	`runner_id` text,
	`model` text NOT NULL,
	`work_location` text NOT NULL,
	`target_branch` text NOT NULL,
	`target_remote` text,
	`custom_agent_role_id` text,
	`sessions_to_keep` integer,
	`cleanup_failure` text,
	`created_at_ms` integer NOT NULL,
	`updated_at_ms` integer NOT NULL,
	`prompt` text NOT NULL,
	FOREIGN KEY (`workspace_id`) REFERENCES `workspaces`(`workspace_id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`runner_id`) REFERENCES `runners`(`runner_id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "chk_routines_state" CHECK("state" in ('active', 'paused', 'completed')),
	CONSTRAINT "chk_routines_work_location" CHECK("work_location" in ('new_worktree', 'current_checkout')),
	CONSTRAINT "chk_routines_next_run" CHECK("next_run_at_ms" is null or "state" = 'active'),
	CONSTRAINT "chk_routines_active_runner" CHECK("runner_id" is not null or "state" != 'active'),
	CONSTRAINT "chk_routines_sessions_to_keep" CHECK("sessions_to_keep" is null or "sessions_to_keep" > 0),
	CONSTRAINT "chk_routines_json" CHECK(json_valid("schedule") and json_valid("model"))
);
--> statement-breakpoint
CREATE INDEX `idx_routines_workspace` ON `routines` (`workspace_id`);