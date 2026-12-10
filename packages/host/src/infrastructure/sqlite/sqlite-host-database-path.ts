import path from "node:path";
import { assertConfigRootAdmitted } from "../../config/openducktor-config-dir";

/** Migrations run on this file, so it refuses a production config root that no entry point admitted. */
export const resolveSqliteHostDatabasePath = (configDir: string): string => {
  assertConfigRootAdmitted(configDir);
  return path.join(configDir, "database.sqlite");
};
