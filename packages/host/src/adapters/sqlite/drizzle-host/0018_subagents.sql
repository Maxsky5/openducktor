ALTER TABLE "agent_session_turns" ADD COLUMN "delegation" text
  CONSTRAINT "chk_agent_session_turns_delegation" CHECK (
    "delegation" IS NULL OR (json_valid("delegation") AND json_type("delegation") = 'object')
  );
--> statement-breakpoint
ALTER TABLE "side_chats" ADD COLUMN "delegation" text
  CONSTRAINT "chk_side_chats_delegation" CHECK (
    "delegation" IS NULL OR (
      "copy" IS NULL AND json_valid("delegation") AND json_type("delegation") = 'object'
      AND json_type("delegation", '$.clientRequestId') IS 'text'
    )
  );
--> statement-breakpoint
CREATE UNIQUE INDEX "idx_side_chats_launch" ON "side_chats" (
  "workspace_id", "parent_key", json_extract("delegation", '$.clientRequestId')
) WHERE "delegation" IS NOT NULL;
