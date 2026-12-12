import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import type { GlobalConfig } from "@openducktor/contracts";
import { Effect } from "effect";
import { createSettingsConfigAdapter } from "../adapters/settings/settings-config-adapter";
import { importHostDatabase } from "../adapters/sqlite/sqlite-host-database-import";
import { createSqliteRunnerSettings } from "../adapters/sqlite/runner-store/sqlite-runner-settings";
import { createSqliteRunnerStoreManager } from "../adapters/sqlite/runner-store/sqlite-runner-store-manager";
import { createSqliteSharedSettingsDatabase } from "../adapters/sqlite/sqlite-shared-settings-database";
import { createSqliteHostDatabaseManager } from "../adapters/sqlite/sqlite-task-repository-context";
import {
  openHostDatabaseTestConnection,
  toLegacyGlobalConfig,
} from "../adapters/sqlite/sqlite-task-store-test-support";
import { createSqliteWorkspaceCheckouts } from "../adapters/sqlite/runner-store/sqlite-workspace-checkouts";
import { createDefaultGlobalConfig, toHostPreferences } from "../config/global-config";
import { builtinTaskWorkflows } from "./task-workflows";
import { createMachinePaths } from "../adapters/filesystem/machine-paths-adapter";
import { withReportedCheckouts } from "./worktree-bases";

/**
 * Creates the server database and the runner store of a test config root from `config`. The runner
 * store uses the fixed test runner ID.
 */
export const createSharedSettingsFixture = async ({
  configPath,
  config = createDefaultGlobalConfig(),
}: {
  configPath: string;
  config?: GlobalConfig;
}) => {
  const configDir = path.dirname(configPath);
  await mkdir(configDir, { recursive: true });
  await writeFile(configPath, JSON.stringify(toHostPreferences(config)));
  const manager = createSqliteHostDatabaseManager({
    configDir,
    taskWorkflows: builtinTaskWorkflows,
    openConnection: openHostDatabaseTestConnection,
  });
  const runnerStore = createSqliteRunnerStoreManager({ configRoot: configDir });
  const cleanup = async () => {
    try {
      await Effect.runPromise(manager.dispose());
    } finally {
      await Effect.runPromise(runnerStore.dispose());
    }
  };
  try {
    await Effect.runPromise(
      manager.withHostDatabase("test.initializeSettings", (session) =>
        importHostDatabase({
          session,
          configRoot: configDir,
          config: toLegacyGlobalConfig(config),
        }),
      ),
    );
  } catch (error) {
    await cleanup();
    throw error;
  }
  // The machine paths of the runner of the config root.
  const paths = createMachinePaths(configDir);
  const runnerSettings = withReportedCheckouts(createSqliteRunnerSettings(runnerStore), paths);
  const checkouts = createSqliteWorkspaceCheckouts(runnerStore);
  const database = createSqliteSharedSettingsDatabase(manager);
  return {
    manager,
    runnerStore,
    runnerSettings,
    paths,
    checkouts,
    database,
    settingsConfig: createSettingsConfigAdapter({
      configPath,
      sharedSettings: database,
    }),
    cleanup,
  };
};
