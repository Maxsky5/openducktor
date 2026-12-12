import { sql } from "drizzle-orm";
import { check, sqliteTable, text } from "drizzle-orm/sqlite-core";
import { column } from "./sqlite-schema-sql";

export const agentRuntimeSettings = sqliteTable(
  "agent_runtime_settings",
  {
    runtimeKind: text("runtime_kind").primaryKey().notNull(),
    policyJson: text("policy_json"),
  },
  (table) => [
    // The policy schemas decide which runtimes need a policy, so a new runtime needs no rebuild.
    check(
      "chk_agent_runtime_settings_policy",
      sql`${column(table.policyJson)} is null or (json_valid(${column(table.policyJson)})
        and json_type(${column(table.policyJson)}) is 'object'
        and json_type(${column(table.policyJson)}, '$.defaults') is 'object'
        and json_type(${column(table.policyJson)}, '$.roleOverrides') is 'object')`,
    ),
  ],
);

export const runtimeSettingsSchema = { agentRuntimeSettings };
