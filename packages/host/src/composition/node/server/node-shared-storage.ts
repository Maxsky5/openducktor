import { openGitProviderSecrets } from "../../../adapters/git-providers/headless-secrets";
import { createSqliteSessionFactCommit } from "../../../adapters/sqlite/sqlite-session-fact-commit";
import { createSqliteRunnerRegistrations } from "../../../adapters/sqlite/sqlite-runner-registrations";
import {
  createRunnerOwnerLookup,
  pendingTasksForRunner,
} from "../../../adapters/sqlite/sqlite-runner-routing";
import path from "node:path";
import { existsInRoot, checkServerDirectory } from "../shared/service-directories";
import { openHostDatabaseConnection } from "../../../adapters/sqlite/sqlite-host-database-connection";
import { persistedGlobalConfigV4Schema } from "@openducktor/contracts";
import { randomUUID } from "node:crypto";
import type { LegacyGlobalConfig } from "../../../config/global-config";
import { Effect } from "effect";
import { SettingsFileError, toHostOperationError } from "../../../effect/host-errors";
import type { SettingsConfigError } from "../../../ports/settings-config-port";
import {
  loadLegacySettingsConfig,
  migrateSettingsConfig,
  readSavedFavorites,
} from "../../../adapters/settings/settings-config-file";
import { createSettingsConfigAdapter } from "../../../adapters/settings/settings-config-adapter";
import { runHostDatabaseImportWorker } from "../../../adapters/sqlite/host-database-import-worker-client";
import {
  hasLegacyTaskStores,
  importHostDatabase,
  isHostDatabaseImportPending,
} from "../../../adapters/sqlite/sqlite-host-database-import";
import { resolveSqliteHostDatabasePath } from "../../../infrastructure/sqlite/sqlite-host-database-path";
import { createSqliteSharedSettingsDatabase } from "../../../adapters/sqlite/sqlite-shared-settings-database";
import { createSqliteHostDatabaseManager } from "../../../adapters/sqlite/sqlite-task-repository-context";
import { gitlabAccounts } from "../../../adapters/sqlite/sqlite-host-settings-schema";
import {
  createSqliteModelSettingsStore,
  importSharedFavorites,
} from "../../../adapters/sqlite/sqlite-model-settings-store";
import { createRuntimeConfigInitializer } from "../../../application/runtimes/runtime-config-initializer";
import type { TaskWorkflowVersionCache } from "../../../ports/task-workflow-port";
import { createSqliteWorkflowLibraryStore } from "../../../adapters/sqlite/sqlite-workflow-library-store";
import { createSqliteWorkspaceWorkflows } from "../../../adapters/sqlite/sqlite-workspace-workflows";
import type { createNodeCommandTools, NodeHostEnvironment } from "../shared/node-host-environment";
import { toHostStorageStartupError } from "../shared/host-startup-storage-error";
import { guardRuntimeConfigInitializer } from "../shared/user-path-guards";

/** The environment of the server and its own command runner and tool discovery. */
type NodeServerEnvironment = NodeHostEnvironment & ReturnType<typeof createNodeCommandTools>;

type StoragePorts = Pick<NodeServerEnvironment, "configDir" | "toolDiscovery" | "userEnvironment">;

/**
 * Loads the legacy settings to import. Another host can commit the import and write
 * preferences-only settings after this host saw a pending import. Then nothing is left to import,
 * and this returns null.
 */
export const loadConfigToImport = <E>(
  loadLegacyConfig: Effect.Effect<LegacyGlobalConfig, SettingsConfigError>,
  readImportPending: Effect.Effect<boolean, E>,
): Effect.Effect<LegacyGlobalConfig | null, SettingsConfigError | E> =>
  loadLegacyConfig.pipe(
    Effect.catchIf(
      (error): error is SettingsFileError =>
        error instanceof SettingsFileError && error.reason === "databaseMissing",
      (error) =>
        readImportPending.pipe(
          Effect.flatMap((pending) => (pending ? Effect.fail(error) : Effect.succeed(null))),
        ),
    ),
  );

export const createNodeSharedStorage = <Ports extends StoragePorts>(
  ports: Ports,
  taskWorkflows: TaskWorkflowVersionCache,
  onHostDatabaseImport: (phase: "started" | "finished") => Effect.Effect<void> = () => Effect.void,
  headless = false,
  secretKeyFile?: string,
) =>
  Effect.gen(function* () {
    const hostInstanceId = randomUUID();
    const configRoot = ports.configDir.root;
    const configPath = path.join(configRoot, "config.json");
    yield* checkServerDirectory(configRoot);
    const initializeHeadless = headless && !(yield* existsInRoot(configRoot, "config.json"));
    const taskDatabase = createSqliteHostDatabaseManager({
      openConnection: (databasePath) =>
        openHostDatabaseConnection(databasePath, initializeHeadless),
      configDir: configRoot,
      taskWorkflows,
    });
    const closeOnError = Effect.onError(() => taskDatabase.dispose().pipe(Effect.orDie));
    const initializeConfig = guardRuntimeConfigInitializer(
      createRuntimeConfigInitializer(ports.toolDiscovery),
      ports.userEnvironment,
    );
    const readImportPending = taskDatabase.withHostDatabase(
      "hostDatabase.readImportState",
      isHostDatabaseImportPending,
    );
    // Copying task stores can take minutes, so that import runs on a worker thread and the shell
    // shows progress. Settings alone import in milliseconds on this thread.
    const importLegacyData = (config: LegacyGlobalConfig) =>
      Effect.gen(function* () {
        if (!(yield* hasLegacyTaskStores(configRoot, config)))
          return yield* taskDatabase.withHostDatabase("hostDatabase.import", (session) =>
            importHostDatabase({ session, configRoot, config }),
          );
        yield* onHostDatabaseImport("started");
        yield* runHostDatabaseImportWorker({
          config,
          configRoot,
          databasePath: resolveSqliteHostDatabasePath(configRoot),
        }).pipe(Effect.ensuring(onHostDatabaseImport("finished")));
      });
    yield* Effect.gen(function* () {
      if (yield* readImportPending) {
        // Tool discovery for an old config starts processes, so it runs before the import lock.
        const config = yield* loadConfigToImport(
          loadLegacySettingsConfig(configPath, (legacy) =>
            initializeHeadless && legacy === null
              ? Effect.succeed(persistedGlobalConfigV4Schema.parse({ version: 4 }))
              : initializeConfig(legacy),
          ),
          readImportPending,
        );
        if (config !== null) yield* importLegacyData(config);
      }
      // The favorites commit before the file loses them. A stop in between repeats the merge.
      yield* taskDatabase.withHostDatabase("hostDatabase.importFavorites", (session) =>
        session.transaction("hostDatabase.importFavorites", (transaction) =>
          readSavedFavorites(configPath).pipe(
            Effect.flatMap((models) => importSharedFavorites(transaction, models)),
          ),
        ),
      );
      yield* taskDatabase.withHostDatabase("hostDatabase.migratePreferences", (session) =>
        session.transaction("hostDatabase.migratePreferences", () =>
          migrateSettingsConfig(configPath),
        ),
      );
    }).pipe(Effect.mapError(toHostStorageStartupError), closeOnError);
    const secrets = yield* openGitProviderSecrets(
      configRoot,
      secretKeyFile,
      taskDatabase.withHostDatabase("credentials.gitlab", (session) =>
        session.execute(
          (db) => db.select({ accountName: gitlabAccounts.accountId }).from(gitlabAccounts),
          "credentials.gitlab",
        ),
      ),
    ).pipe(closeOnError);
    /** The settings of the server. They hold only server values, so they never call the runner. */
    const settingsConfig = createSettingsConfigAdapter({
      configPath,
      sharedSettings: createSqliteSharedSettingsDatabase(taskDatabase),
    });
    const { hostId: serverId } = yield* settingsConfig.readGlobalConfig().pipe(closeOnError);
    if (!serverId) {
      yield* taskDatabase.dispose();
      return yield* toHostOperationError(
        new Error("Missing host identity. Restore the host database."),
        "host.identity",
      );
    }
    const databasePath = resolveSqliteHostDatabasePath(configRoot);
    // The server adds the workflow files of the checkouts, which it reads from the runner.
    const workspaceWorkflowStore = createSqliteWorkspaceWorkflows({
      withDatabase: taskDatabase.withDatabase,
      withHostDatabase: taskDatabase.withHostDatabase,
      databasePath,
      cache: taskWorkflows,
      hostInstanceId,
    });
    const workflowLibraryStore = createSqliteWorkflowLibraryStore({
      withHostDatabase: taskDatabase.withHostDatabase,
      databasePath,
      cache: taskWorkflows,
    });
    return {
      ...ports,
      secrets,
      settingsConfig,
      modelSettingsStore: createSqliteModelSettingsStore(taskDatabase.withHostDatabase),
      taskDatabase,
      registrations: createSqliteRunnerRegistrations(taskDatabase.withHostDatabase),
      journal: createSqliteSessionFactCommit(taskDatabase.withHostDatabase),
      pendingTasks: pendingTasksForRunner(taskDatabase.withHostDatabase),
      owner: createRunnerOwnerLookup(taskDatabase.withHostDatabase),
      hostInstanceId,
      serverId,
      taskWorkflows,
      workspaceWorkflowStore,
      workflowLibraryStore,
    };
  });

/** The storage of the server: the host database, the settings file, and the workflow stores. */
export type NodeServerStorage = Effect.Success<
  ReturnType<typeof createNodeSharedStorage<NodeServerEnvironment>>
>;
