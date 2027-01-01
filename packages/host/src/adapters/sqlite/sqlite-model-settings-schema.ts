import type { RuntimeKind } from "@openducktor/contracts";
import { sql } from "drizzle-orm";
import { check, integer, sqliteTable, text, uniqueIndex } from "drizzle-orm/sqlite-core";
import { runners } from "./sqlite-runner-registry-schema";
import { booleanCheck, column, enumCheck } from "./sqlite-schema-sql";

const MODEL_SLOTS = ["default", "naming", "role"] as const;

/** The runner of a saved value. NULL means all runners. */
const levelRunner = () => text("runner_id").references(() => runners.runnerId);

/** The on/off choice and the favorite of a model. NULL follows the next level. */
export const modelChoices = sqliteTable(
  "model_choices",
  {
    runnerId: levelRunner(),
    runtimeKind: text("runtime_kind").$type<RuntimeKind>().notNull(),
    providerId: text("provider_id").notNull(),
    modelId: text("model_id").notNull(),
    enabled: integer("enabled", { mode: "boolean" }),
    favorite: integer("favorite", { mode: "boolean" }),
  },
  (table) => [
    uniqueIndex("idx_model_choices_shared")
      .on(table.runtimeKind, table.providerId, table.modelId)
      .where(sql`${column(table.runnerId)} is null`),
    uniqueIndex("idx_model_choices_runner")
      .on(table.runnerId, table.runtimeKind, table.providerId, table.modelId)
      .where(sql`${column(table.runnerId)} is not null`),
    check("chk_model_choices_enabled", booleanCheck(table.enabled)),
    check("chk_model_choices_favorite", booleanCheck(table.favorite)),
    check(
      "chk_model_choices_value",
      sql`${column(table.enabled)} is not null or ${column(table.favorite)} is not null`,
    ),
  ],
);

/** The global default, naming and role models. A shared value uses the built-in profile. */
export const globalModelDefaults = sqliteTable(
  "global_model_defaults",
  {
    runnerId: levelRunner(),
    slot: text("slot", { enum: MODEL_SLOTS }).notNull(),
    /** Empty for the default and the naming model. */
    roleId: text("role_id").notNull(),
    runtimeKind: text("runtime_kind").$type<RuntimeKind>().notNull(),
    runtimeProfileId: text("runtime_profile_id").notNull(),
    providerId: text("provider_id").notNull(),
    modelId: text("model_id").notNull(),
    variant: text("variant"),
    profileId: text("profile_id"),
    speed: text("speed"),
  },
  (table) => [
    uniqueIndex("idx_global_model_defaults_shared")
      .on(table.slot, table.roleId)
      .where(sql`${column(table.runnerId)} is null`),
    uniqueIndex("idx_global_model_defaults_runner")
      .on(table.runnerId, table.slot, table.roleId)
      .where(sql`${column(table.runnerId)} is not null`),
    check("chk_global_model_defaults_slot", enumCheck(table.slot, [...MODEL_SLOTS])),
    check(
      "chk_global_model_defaults_role",
      sql`(${column(table.slot)} = 'role') = (${column(table.roleId)} <> '')`,
    ),
    check(
      "chk_global_model_defaults_profile",
      sql`${column(table.runnerId)} is not null or ${column(table.runtimeProfileId)} = ${column(table.runtimeKind)}`,
    ),
  ],
);

export const modelSettingsTables = { modelChoices, globalModelDefaults };
