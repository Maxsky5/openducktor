CREATE TABLE `session_snoozes` (
	`workspace_id` text NOT NULL,
	`chat_key` text NOT NULL,
	`workspace_session_id` text,
	`task_id` text,
	`snoozed_at_ms` integer NOT NULL,
	`wake_at_ms` integer,
	PRIMARY KEY(`workspace_id`, `chat_key`),
	FOREIGN KEY (`workspace_id`,`workspace_session_id`) REFERENCES `workspace_sessions`(`workspace_id`,`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`workspace_id`,`task_id`) REFERENCES `tasks`(`workspace_id`,`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "chk_session_snoozes_owner" CHECK(("workspace_session_id" is null) != ("task_id" is null))
);
