CREATE TABLE `global_model_defaults` (
	`runner_id` text,
	`slot` text NOT NULL,
	`role_id` text NOT NULL,
	`runtime_kind` text NOT NULL,
	`runtime_profile_id` text NOT NULL,
	`provider_id` text NOT NULL,
	`model_id` text NOT NULL,
	`variant` text,
	`profile_id` text,
	`speed` text,
	FOREIGN KEY (`runner_id`) REFERENCES `runners`(`runner_id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "chk_global_model_defaults_slot" CHECK("slot" in ('default', 'naming', 'role')),
	CONSTRAINT "chk_global_model_defaults_role" CHECK(("slot" = 'role') = ("role_id" <> '')),
	CONSTRAINT "chk_global_model_defaults_profile" CHECK("runner_id" is not null or "runtime_profile_id" = "runtime_kind")
);
--> statement-breakpoint
CREATE UNIQUE INDEX `idx_global_model_defaults_shared` ON `global_model_defaults` (`slot`,`role_id`) WHERE "runner_id" is null;--> statement-breakpoint
CREATE UNIQUE INDEX `idx_global_model_defaults_runner` ON `global_model_defaults` (`runner_id`,`slot`,`role_id`) WHERE "runner_id" is not null;--> statement-breakpoint
CREATE TABLE `model_choices` (
	`runner_id` text,
	`runtime_kind` text NOT NULL,
	`provider_id` text NOT NULL,
	`model_id` text NOT NULL,
	`enabled` integer,
	`favorite` integer,
	FOREIGN KEY (`runner_id`) REFERENCES `runners`(`runner_id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "chk_model_choices_enabled" CHECK("enabled" in (0, 1)),
	CONSTRAINT "chk_model_choices_favorite" CHECK("favorite" in (0, 1)),
	CONSTRAINT "chk_model_choices_value" CHECK("enabled" is not null or "favorite" is not null)
);
--> statement-breakpoint
CREATE UNIQUE INDEX `idx_model_choices_shared` ON `model_choices` (`runtime_kind`,`provider_id`,`model_id`) WHERE "runner_id" is null;--> statement-breakpoint
CREATE UNIQUE INDEX `idx_model_choices_runner` ON `model_choices` (`runner_id`,`runtime_kind`,`provider_id`,`model_id`) WHERE "runner_id" is not null;--> statement-breakpoint
-- The data step of this migration lists the models that the embedded runner turns off.
INSERT INTO `model_choices` (`runtime_kind`, `provider_id`, `model_id`, `enabled`)
SELECT runtime_kind, provider_id, model_id, 0 FROM temp.embedded_disabled_models;
