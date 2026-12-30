import { createTransferCleanupStore } from "../../../adapters/sqlite/runner-store/sqlite-transfer-cleanup";
import { Effect } from "effect";
import { createRuntimeConfigInitializer } from "../../../application/runtimes/runtime-config-initializer";
import { guardRuntimeConfigInitializer } from "../shared/user-path-guards";
import type { NodeHostEnvironment } from "../shared/node-host-environment";
import type { NodeMachinePorts } from "./node-machine-ports";
import { runtimeProfiles } from "../../../adapters/sqlite/runner-store/sqlite-runner-store-schema";
import { defaultRuntimeProfileRow } from "../../../adapters/sqlite/runner-store/sqlite-runtime-profiles-store";
import { createSqliteRunnerSettings } from "../../../adapters/sqlite/runner-store/sqlite-runner-settings";
import { createSqliteRunnerStoreManager } from "../../../adapters/sqlite/runner-store/sqlite-runner-store-manager";
import { createSqliteTaskBranchClaims } from "../../../adapters/sqlite/runner-store/sqlite-task-branch-claims";
import { createSqliteWorkspaceCheckouts } from "../../../adapters/sqlite/runner-store/sqlite-workspace-checkouts";

/**
 * Each config root has its own machine data and runner ID. The server reads this store only
 * through runner operations.
 */
export const createNodeRunnerStore = (configRoot: string) => {
  const manager = createSqliteRunnerStoreManager({ configRoot });
  return {
    manager,
    ports: {
      transfers: createTransferCleanupStore(manager),
      runnerSettings: createSqliteRunnerSettings(manager),
      checkouts: createSqliteWorkspaceCheckouts(manager),
      taskBranchClaims: createSqliteTaskBranchClaims(manager),
    },
  };
};

/** A standalone runner and the first embedded start on a headless root discover their own tools. */
export const initializeRunnerProfiles = (
  store: ReturnType<typeof createNodeRunnerStore>,
  machine: NodeMachinePorts,
  environment: NodeHostEnvironment,
) =>
  Effect.gen(function* () {
    const { runtimes } = yield* store.ports.runnerSettings.readValues();
    if (runtimes.size) return;
    const { agentRuntimes } = yield* guardRuntimeConfigInitializer(
      createRuntimeConfigInitializer(machine.toolDiscovery),
      environment.userEnvironment,
    )(null);
    const defaults = Object.entries(agentRuntimes).map(([kind, settings]) =>
      defaultRuntimeProfileRow(kind, settings),
    );
    yield* store.manager.withRunnerStore("runnerStore.defaults", (session) =>
      session.execute(
        (db) => db.insert(runtimeProfiles).values(defaults).onConflictDoNothing(),
        "runnerStore.defaults",
      ),
    );
  });
