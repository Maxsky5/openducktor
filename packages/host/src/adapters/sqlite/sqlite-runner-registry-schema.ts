import { sql } from "drizzle-orm";
import { check, integer, sqliteTable, text } from "drizzle-orm/sqlite-core";
import { column, enumCheck } from "./sqlite-schema-sql";

export const runners = sqliteTable(
  "runners",
  {
    runnerId: text("runner_id").primaryKey().notNull(),
    kind: text("kind", { enum: ["embedded", "remote"] }).notNull(),
    displayName: text("display_name").notNull(),
    platform: text("platform"),
    appVersion: text("app_version"),
    revokedAtMs: integer("revoked_at_ms"),
  },
  (table) => [
    check("chk_runner_kind", enumCheck(table.kind, ["embedded", "remote"])),
    check("chk_runner_name", sql`length(trim(${column(table.displayName)})) > 0`),
    check(
      "chk_runner_revoke",
      sql`${column(table.revokedAtMs)} is null or (${column(table.kind)} = 'remote' and ${column(table.revokedAtMs)} >= 0)`,
    ),
  ],
);

export const runnerReference = () =>
  text("runner_id")
    .notNull()
    .references(() => runners.runnerId);

export const runnerRegistrationTokens = sqliteTable(
  "runner_registration_tokens",
  {
    tokenId: text("token_id").primaryKey().notNull(),
    tokenHash: text("token_hash").notNull().unique(),
    targetRunnerId: text("target_runner_id").references(() => runners.runnerId),
    createdAtMs: integer("created_at_ms").notNull(),
    expiresAtMs: integer("expires_at_ms").notNull(),
  },
  (table) => [
    check(
      "chk_registration_expiry",
      sql`${column(table.createdAtMs)} >= 0 and ${column(table.expiresAtMs)} = ${column(table.createdAtMs)} + 900000`,
    ),
  ],
);

export const runnerCredentials = sqliteTable(
  "runner_credentials",
  {
    runnerId: runnerReference().primaryKey(),
    credentialHash: text("credential_hash").notNull().unique(),
    issuedAtMs: integer("issued_at_ms").notNull(),
  },
  (table) => [check("chk_credential_issue", sql`${column(table.issuedAtMs)} >= 0`)],
);

export const runnerJournalCursors = sqliteTable(
  "runner_journal_cursors",
  {
    runnerId: runnerReference().primaryKey(),
    appliedCursor: integer("applied_cursor").notNull().default(0),
  },
  (table) => [
    check("chk_applied_cursor", sql`${column(table.appliedCursor)} between 0 and 9007199254740991`),
  ],
);

export const runnerRegistryTables = {
  runners,
  runnerCredentials,
  runnerJournalCursors,
  runnerRegistrationTokens,
};
