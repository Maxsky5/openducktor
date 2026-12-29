CREATE TABLE `runner_credentials` (
	`runner_id` text PRIMARY KEY NOT NULL,
	`credential_hash` text NOT NULL,
	`issued_at_ms` integer NOT NULL,
	FOREIGN KEY (`runner_id`) REFERENCES `runners`(`runner_id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "chk_credential_issue" CHECK("issued_at_ms" >= 0)
);
--> statement-breakpoint
CREATE UNIQUE INDEX `runner_credentials_credential_hash_unique` ON `runner_credentials` (`credential_hash`);--> statement-breakpoint
CREATE TABLE `runner_journal_cursors` (
	`runner_id` text PRIMARY KEY NOT NULL,
	`applied_cursor` integer DEFAULT 0 NOT NULL,
	FOREIGN KEY (`runner_id`) REFERENCES `runners`(`runner_id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "chk_applied_cursor" CHECK("applied_cursor" between 0 and 9007199254740991)
);
--> statement-breakpoint
CREATE TABLE `runner_registration_tokens` (
	`token_id` text PRIMARY KEY NOT NULL,
	`token_hash` text NOT NULL,
	`target_runner_id` text,
	`created_at_ms` integer NOT NULL,
	`expires_at_ms` integer NOT NULL,
	FOREIGN KEY (`target_runner_id`) REFERENCES `runners`(`runner_id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "chk_registration_expiry" CHECK("created_at_ms" >= 0 and "expires_at_ms" = "created_at_ms" + 900000)
);
--> statement-breakpoint
CREATE UNIQUE INDEX `runner_registration_tokens_token_hash_unique` ON `runner_registration_tokens` (`token_hash`);--> statement-breakpoint
CREATE TABLE `workspace_environment` (
	`workspace_id` text NOT NULL,
	`name` text NOT NULL,
	`value` text NOT NULL,
	PRIMARY KEY(`workspace_id`, `name`),
	FOREIGN KEY (`workspace_id`) REFERENCES `workspaces`(`workspace_id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `workspace_runners` (
	`workspace_id` text NOT NULL,
	`runner_id` text NOT NULL,
	PRIMARY KEY(`workspace_id`, `runner_id`),
	FOREIGN KEY (`workspace_id`) REFERENCES `workspaces`(`workspace_id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`runner_id`) REFERENCES `runners`(`runner_id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_session_message_queue_entries` (
	`submission_id` text PRIMARY KEY NOT NULL,
	`runner_id` text NOT NULL,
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
	FOREIGN KEY (`runner_id`) REFERENCES `runners`(`runner_id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`runner_id`,`workspace_id`,`runtime_kind`,`working_directory`,`external_session_id`) REFERENCES `session_message_queues`(`runner_id`,`workspace_id`,`runtime_kind`,`working_directory`,`external_session_id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "chk_queue_entry_state" CHECK("state" in ('queued', 'sending', 'steering', 'acceptance_unknown'))
);
--> statement-breakpoint
INSERT INTO `__new_session_message_queue_entries`("submission_id", "runner_id", "workspace_id", "runtime_kind", "working_directory", "external_session_id", "position", "queued_at", "state", "parts_json", "error", "unknown_message_id") SELECT "submission_id", (SELECT runner_id FROM runner.runner_identity), "workspace_id", "runtime_kind", "working_directory", "external_session_id", "position", "queued_at", "state", "parts_json", "error", "unknown_message_id" FROM `session_message_queue_entries`;--> statement-breakpoint
DROP TABLE `session_message_queue_entries`;--> statement-breakpoint
ALTER TABLE `__new_session_message_queue_entries` RENAME TO `session_message_queue_entries`;--> statement-breakpoint
PRAGMA foreign_keys=ON;--> statement-breakpoint
CREATE UNIQUE INDEX `idx_queue_entry_position` ON `session_message_queue_entries` (`runner_id`,`workspace_id`,`runtime_kind`,`working_directory`,`external_session_id`,`position`);--> statement-breakpoint
DROP INDEX `idx_workspace_sessions_runtime_identity`;--> statement-breakpoint
CREATE UNIQUE INDEX `idx_workspace_sessions_runtime_identity` ON `workspace_sessions` (`runner_id`,`workspace_id`,`runtime_kind`,`external_session_id`);--> statement-breakpoint
CREATE TABLE `__new_agent_session_turns` (
	`runner_id` text NOT NULL,
	`runtime_kind` text NOT NULL,
	`external_session_id` text NOT NULL,
	`user_message_id` text NOT NULL,
	`workspace_id` text NOT NULL,
	`user_message_hash` text NOT NULL,
	`started_at_ms` integer NOT NULL,
	`completed_at_ms` integer,
	`duration_ms` integer,
	`outcome` text,
	`final_message_id` text,
	`interruption_message_id` text,
	`interruption_message` text,
	`model_provider_id` text,
	`model_id` text,
	`model_variant` text,
	`model_profile_id` text,
	`model_speed` text,
	`delegation` text CONSTRAINT "chk_agent_session_turns_delegation" CHECK ("delegation" IS NULL OR (json_valid("delegation") AND json_type("delegation") = 'object')),
	PRIMARY KEY(`runner_id`, `runtime_kind`, `external_session_id`, `user_message_id`),
	FOREIGN KEY (`runner_id`) REFERENCES `runners`(`runner_id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`workspace_id`) REFERENCES `workspaces`(`workspace_id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "chk_agent_session_turns_outcome" CHECK("outcome" is null or "outcome" in ('completed', 'interrupted', 'failed')),
	CONSTRAINT "chk_agent_session_turns_end" CHECK(("completed_at_ms" is null and "outcome" is null and "duration_ms" is null and "final_message_id" is null and "interruption_message_id" is null) or ("completed_at_ms" is not null and "outcome" is not null)),
	CONSTRAINT "chk_agent_session_turns_interruption" CHECK(("interruption_message_id" is null) = ("interruption_message" is null)),
	CONSTRAINT "chk_agent_session_turns_duration" CHECK("duration_ms" is null or "duration_ms" >= 0),
	CONSTRAINT "chk_agent_session_turns_model" CHECK(("model_provider_id" is null and "model_id" is null and "model_variant" is null and "model_profile_id" is null and "model_speed" is null) or ("model_provider_id" is not null and "model_id" is not null))
);
--> statement-breakpoint
INSERT INTO `__new_agent_session_turns`("runner_id", "runtime_kind", "external_session_id", "user_message_id", "workspace_id", "user_message_hash", "started_at_ms", "completed_at_ms", "duration_ms", "outcome", "final_message_id", "interruption_message_id", "interruption_message", "model_provider_id", "model_id", "model_variant", "model_profile_id", "model_speed", "delegation") SELECT (SELECT runner_id FROM runner.runner_identity), "runtime_kind", "external_session_id", "user_message_id", "workspace_id", "user_message_hash", "started_at_ms", "completed_at_ms", "duration_ms", "outcome", "final_message_id", "interruption_message_id", "interruption_message", "model_provider_id", "model_id", "model_variant", "model_profile_id", "model_speed", "delegation" FROM `agent_session_turns`;--> statement-breakpoint
DROP TABLE `agent_session_turns`;--> statement-breakpoint
ALTER TABLE `__new_agent_session_turns` RENAME TO `agent_session_turns`;--> statement-breakpoint
CREATE INDEX `idx_agent_session_turns_workspace` ON `agent_session_turns` (`workspace_id`);--> statement-breakpoint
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
	PRIMARY KEY(`runner_id`, `workspace_id`, `target_runtime`, `target_session_id`),
	FOREIGN KEY (`runner_id`) REFERENCES `runners`(`runner_id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`workspace_id`,`workspace_session_id`) REFERENCES `workspace_sessions`(`workspace_id`,`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`workspace_id`,`task_id`) REFERENCES `tasks`(`workspace_id`,`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "chk_runtime_handoffs_owner" CHECK(("workspace_session_id" is not null and "task_id" is null and "task_role" is null and "first_runtime" is null and "first_session_id" is null) or ("workspace_session_id" is null and "task_id" is not null and "task_role" is not null and "first_runtime" is not null and "first_session_id" is not null)),
	CONSTRAINT "chk_runtime_handoffs_ordinal" CHECK("ordinal" >= 0),
	CONSTRAINT "chk_runtime_handoffs_runtime" CHECK("source_runtime_profile_id" <> "target_runtime_profile_id"),
	CONSTRAINT "chk_runtime_handoffs_partial" CHECK("partial_history" in (0, 1))
);
--> statement-breakpoint
INSERT INTO `__new_runtime_handoffs`("workspace_id", "workspace_session_id", "task_id", "task_role", "runner_id", "first_runtime", "first_session_id", "working_directory", "ordinal", "source_runtime", "source_runtime_profile_id", "source_session_id", "target_runtime", "target_runtime_profile_id", "target_session_id", "first_message_id", "partial_history", "context_prefix") SELECT "workspace_id", "workspace_session_id", "task_id", "task_role", "runner_id", "first_runtime", "first_session_id", "working_directory", "ordinal", "source_runtime", "source_runtime_profile_id", "source_session_id", "target_runtime", "target_runtime_profile_id", "target_session_id", "first_message_id", "partial_history", "context_prefix" FROM `runtime_handoffs`;--> statement-breakpoint
DROP TABLE `runtime_handoffs`;--> statement-breakpoint
ALTER TABLE `__new_runtime_handoffs` RENAME TO `runtime_handoffs`;--> statement-breakpoint
CREATE UNIQUE INDEX `idx_runtime_handoffs_workspace_chat` ON `runtime_handoffs` (`workspace_id`,`workspace_session_id`,`ordinal`);--> statement-breakpoint
CREATE UNIQUE INDEX `idx_runtime_handoffs_task_chat` ON `runtime_handoffs` (`workspace_id`,`task_id`,`task_role`,`first_runtime`,`first_session_id`,`working_directory`,`ordinal`);--> statement-breakpoint
CREATE INDEX `idx_runtime_handoffs_source` ON `runtime_handoffs` (`workspace_id`,`source_runtime`,`source_session_id`);--> statement-breakpoint
CREATE TABLE `__new_session_message_queues` (
	`runner_id` text NOT NULL,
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
	PRIMARY KEY(`runner_id`, `workspace_id`, `runtime_kind`, `working_directory`, `external_session_id`),
	FOREIGN KEY (`runner_id`) REFERENCES `runners`(`runner_id`) ON UPDATE no action ON DELETE no action,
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
INSERT INTO `__new_session_message_queues`("runner_id", "workspace_id", "runtime_kind", "working_directory", "external_session_id", "owner_kind", "task_id", "task_role", "workspace_session_id", "pause_cause", "pause_detail", "pause_usage_limit_stop_id", "pause_usage_limit_turn_ended", "updated_at_ms") SELECT (SELECT runner_id FROM runner.runner_identity), "workspace_id", "runtime_kind", "working_directory", "external_session_id", "owner_kind", "task_id", "task_role", "workspace_session_id", "pause_cause", "pause_detail", "pause_usage_limit_stop_id", "pause_usage_limit_turn_ended", "updated_at_ms" FROM `session_message_queues`;--> statement-breakpoint
DROP TABLE `session_message_queues`;--> statement-breakpoint
ALTER TABLE `__new_session_message_queues` RENAME TO `session_message_queues`;--> statement-breakpoint
CREATE INDEX `idx_session_message_queues_task` ON `session_message_queues` (`workspace_id`,`task_id`);--> statement-breakpoint
CREATE INDEX `idx_session_message_queues_workspace_session` ON `session_message_queues` (`workspace_id`,`workspace_session_id`);--> statement-breakpoint
CREATE TABLE `__new_tasks` (
	`workspace_id` text NOT NULL,
	`id` text NOT NULL,
	`title` text NOT NULL,
	`description` text,
	`status` text NOT NULL,
	`issue_type` text NOT NULL,
	`priority` integer NOT NULL,
	`target_branch` text,
	`target_remote` text,
	`remove_worktree_on_close` integer,
	`created_at_ms` integer NOT NULL,
	`updated_at_ms` integer NOT NULL,
	`workflow_id` text DEFAULT 'openducktor-spec-plan-build' NOT NULL,
	`workflow_version` integer,
	`runner_id` text,
	`pending_runner_id` text,
	PRIMARY KEY(`workspace_id`, `id`),
	FOREIGN KEY (`workspace_id`) REFERENCES `workspaces`(`workspace_id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`runner_id`) REFERENCES `runners`(`runner_id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`pending_runner_id`) REFERENCES `runners`(`runner_id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "chk_task_placement" CHECK("pending_runner_id" is null or "runner_id" is null),
	CONSTRAINT "chk_tasks_status" CHECK(length(trim("status")) > 0),
	CONSTRAINT "chk_tasks_issue_type" CHECK(length(trim("issue_type")) > 0),
	CONSTRAINT "chk_tasks_priority" CHECK("priority" between 0 and 4),
	CONSTRAINT "chk_tasks_remove_worktree" CHECK("remove_worktree_on_close" is null or "remove_worktree_on_close" in (0, 1))
);
--> statement-breakpoint
INSERT INTO `__new_tasks`("workspace_id", "id", "title", "description", "status", "issue_type", "priority", "target_branch", "target_remote", "remove_worktree_on_close", "created_at_ms", "updated_at_ms", "workflow_id", "workflow_version", "runner_id", "pending_runner_id") SELECT "workspace_id", "id", "title", "description", "status", "issue_type", "priority", "target_branch", "target_remote", "remove_worktree_on_close", "created_at_ms", "updated_at_ms", "workflow_id", "workflow_version", "runner_id", NULL FROM `tasks`;--> statement-breakpoint
DROP TABLE `tasks`;--> statement-breakpoint
ALTER TABLE `__new_tasks` RENAME TO `tasks`;--> statement-breakpoint
CREATE INDEX `idx_tasks_status_updated` ON `tasks` (`workspace_id`,`status`,`updated_at_ms`);--> statement-breakpoint
CREATE INDEX `idx_tasks_id` ON `tasks` (`id`);--> statement-breakpoint
CREATE INDEX `idx_tasks_workflow` ON `tasks` (`workflow_id`,`workflow_version`);--> statement-breakpoint
CREATE TABLE `__new_runners` (
	`runner_id` text PRIMARY KEY NOT NULL,
	`kind` text NOT NULL,
	`display_name` text NOT NULL,
	`platform` text,
	`app_version` text,
	`revoked_at_ms` integer,
	CONSTRAINT "chk_runner_kind" CHECK("kind" in ('embedded', 'remote')),
	CONSTRAINT "chk_runner_name" CHECK(length(trim("display_name")) > 0),
	CONSTRAINT "chk_runner_revoke" CHECK("revoked_at_ms" is null or ("kind" = 'remote' and "revoked_at_ms" >= 0))
);
--> statement-breakpoint
INSERT INTO `__new_runners`("runner_id", "kind", "display_name", "platform", "app_version", "revoked_at_ms") SELECT runner_id, 'embedded', 'Embedded runner', NULL, NULL, NULL FROM `runners`;--> statement-breakpoint
DROP TABLE `runners`;--> statement-breakpoint
ALTER TABLE `__new_runners` RENAME TO `runners`;--> statement-breakpoint
INSERT INTO workspace_runners (workspace_id, runner_id)
SELECT w.workspace_id, r.runner_id FROM workspaces w
JOIN runner.checkouts c ON c.workspace_id = w.workspace_id CROSS JOIN runners r;
