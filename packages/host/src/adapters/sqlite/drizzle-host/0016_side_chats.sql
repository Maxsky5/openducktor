CREATE TABLE `side_chats` (
	`workspace_id` text NOT NULL,
	`id` text NOT NULL,
	`parent_key` text NOT NULL,
	`child_key` text NOT NULL,
	`workspace_session_id` text,
	`task_id` text,
	`task_role` text,
	`task_title` text,
	`first_message_id` text,
	`copy` text,
	PRIMARY KEY(`workspace_id`, `id`),
	FOREIGN KEY (`workspace_id`,`workspace_session_id`) REFERENCES `workspace_sessions`(`workspace_id`,`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`workspace_id`,`task_id`) REFERENCES `tasks`(`workspace_id`,`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "chk_side_chats_owner" CHECK(
      ("workspace_session_id" is not null and "task_id" is null and "task_role" is null and "task_title" is null)
      or ("workspace_session_id" is null and "task_id" is not null and "task_role" is not null and "task_title" is not null)
    ),
	CONSTRAINT "chk_side_chats_distinct" CHECK("parent_key" != "child_key")
);
--> statement-breakpoint
CREATE UNIQUE INDEX `idx_side_chats_child` ON `side_chats` (`workspace_id`,`child_key`);--> statement-breakpoint
CREATE INDEX `idx_side_chats_parent` ON `side_chats` (`workspace_id`,`parent_key`);