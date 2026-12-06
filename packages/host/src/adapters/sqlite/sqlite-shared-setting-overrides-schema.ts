import { primaryKey, sqliteTable, text } from "drizzle-orm/sqlite-core";
import { workspaces } from "./sqlite-host-settings-schema";

/** A shared setting key that uses the local value instead of the shared file of the checkout. */
export const workspaceSharedSettingOverrides = sqliteTable(
  "workspace_shared_setting_overrides",
  {
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.workspaceId, { onDelete: "cascade" }),
    settingKey: text("setting_key").notNull(),
  },
  (table) => [primaryKey({ columns: [table.workspaceId, table.settingKey] })],
);
