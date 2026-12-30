CREATE TABLE `transfer_cleanup_plans` (
	`move_id` text PRIMARY KEY NOT NULL,
	`workspace_id` text NOT NULL,
	`owner_kind` text NOT NULL,
	`owner_id` text NOT NULL,
	`side` text NOT NULL,
	`cleanup_plan` text NOT NULL,
	CONSTRAINT "chk_transfer_owner" CHECK("owner_kind" in ('task','workspace_session')),
	CONSTRAINT "chk_transfer_side" CHECK("side" in ('source','target')),
	CONSTRAINT "chk_cleanup_plan" CHECK(json_valid("cleanup_plan"))
);
