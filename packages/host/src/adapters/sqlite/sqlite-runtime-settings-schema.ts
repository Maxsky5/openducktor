import { sql } from "drizzle-orm";
import { check, integer, sqliteTable, text, uniqueIndex } from "drizzle-orm/sqlite-core";
import { booleanCheck, column } from "./sqlite-schema-sql";

export const runtimeProfiles = sqliteTable(
  "runtime_profiles",
  {
    id: text("id").primaryKey().notNull(),
    runtimeKind: text("runtime_kind").notNull(),
    name: text("name").notNull(),
    enabled: integer("enabled", { mode: "boolean" }).notNull(),
    executablePath: text("executable_path").notNull(),
    loginFolder: text("login_folder"),
    argumentsJson: text("arguments_json").notNull().default("[]"),
    environmentJson: text("environment_json").notNull().default("[]"),
    createdAt: integer("created_at_ms").notNull(),
    removedAt: integer("removed_at_ms"),
  },
  (table) => [
    uniqueIndex("idx_runtime_profiles_kind_id").on(table.runtimeKind, table.id),
    uniqueIndex("idx_runtime_profiles_active_name")
      .on(table.runtimeKind, sql`${column(table.name)} COLLATE NOCASE`)
      .where(sql`${column(table.removedAt)} is null`),
    check("chk_runtime_profiles_enabled", booleanCheck(table.enabled)),
    check(
      "chk_runtime_profiles_default_not_removed",
      sql`${column(table.id)} <> ${column(table.runtimeKind)} or ${column(table.removedAt)} is null`,
    ),
    check(
      "chk_runtime_profiles_removed_disabled",
      sql`${column(table.removedAt)} is null or ${column(table.enabled)} = 0`,
    ),
    check(
      "chk_runtime_profiles_arguments_json",
      sql`json_valid(${column(table.argumentsJson)}) and json_type(${column(table.argumentsJson)}) = 'array'`,
    ),
    check(
      "chk_runtime_profiles_environment_json",
      sql`json_valid(${column(table.environmentJson)}) and json_type(${column(table.environmentJson)}) = 'array'`,
    ),
  ],
);

export type RuntimeProfileRow = typeof runtimeProfiles.$inferSelect;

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

export const runtimeSettingsSchema = { runtimeProfiles, agentRuntimeSettings };
