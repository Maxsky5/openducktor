CREATE TABLE `session_message_queue_entries` (
	`submission_id` text PRIMARY KEY NOT NULL,
	`workspace_id` text NOT NULL,
	`runtime_kind` text NOT NULL,
	`working_directory` text NOT NULL,
	`external_session_id` text NOT NULL,
	`position` integer NOT NULL,
	`queued_at` text NOT NULL,
	`state` text NOT NULL,
	`parts_json` text NOT NULL,
	`error` text,
	`unknown_message_id` text,
	FOREIGN KEY (`workspace_id`,`runtime_kind`,`working_directory`,`external_session_id`) REFERENCES `session_message_queues`(`workspace_id`,`runtime_kind`,`working_directory`,`external_session_id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "chk_queue_entry_state" CHECK("state" in ('queued', 'sending', 'steering', 'acceptance_unknown'))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `idx_queue_entry_position` ON `session_message_queue_entries` (`workspace_id`,`runtime_kind`,`working_directory`,`external_session_id`,`position`);--> statement-breakpoint
CREATE TABLE `session_message_queues` (
	`workspace_id` text NOT NULL,
	`runtime_kind` text NOT NULL,
	`working_directory` text NOT NULL,
	`external_session_id` text NOT NULL,
	`owner_kind` text NOT NULL,
	`task_id` text,
	`task_role` text,
	`workspace_session_id` text,
	`pause_cause` text,
	`pause_detail` text,
	`pause_usage_limit_stop_id` text,
	`pause_usage_limit_turn_ended` integer,
	`updated_at_ms` integer NOT NULL,
	PRIMARY KEY(`workspace_id`, `runtime_kind`, `working_directory`, `external_session_id`),
	FOREIGN KEY (`workspace_id`) REFERENCES `workspaces`(`workspace_id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`workspace_id`,`task_id`) REFERENCES `tasks`(`workspace_id`,`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`workspace_id`,`workspace_session_id`) REFERENCES `workspace_sessions`(`workspace_id`,`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "chk_queue_owner" CHECK(
    ("owner_kind" = 'workflow' and "task_id" is not null
      and "task_role" is not null and "workspace_session_id" is null)
    or ("owner_kind" = 'repository' and "workspace_session_id" is not null
      and "task_id" is null and "task_role" is null)),
	CONSTRAINT "chk_queue_pause" CHECK(
    coalesce("pause_cause", '') in ('', 'stopped', 'turn_interrupted', 'turn_failed',
      'left_runtime', 'acceptance_unknown', 'acceptance_confirmed', 'acceptance_dismissed',
      'agent_error', 'delivery_failed', 'steer_failed', 'accepted_then_failed', 'usage_limit')
    and ("pause_cause" is null or "pause_cause" <> '')
    and ("pause_detail" is not null) =
      (coalesce("pause_cause", '') in ('agent_error', 'delivery_failed', 'steer_failed', 'accepted_then_failed', 'usage_limit'))
    and case when "pause_cause" = 'usage_limit'
      then "pause_usage_limit_turn_ended" is not null and "pause_usage_limit_turn_ended" in (0, 1)
      else "pause_usage_limit_turn_ended" is null and "pause_usage_limit_stop_id" is null end)
);
--> statement-breakpoint
CREATE INDEX `idx_session_message_queues_task` ON `session_message_queues` (`workspace_id`,`task_id`);--> statement-breakpoint
CREATE INDEX `idx_session_message_queues_workspace_session` ON `session_message_queues` (`workspace_id`,`workspace_session_id`);