import { observeOnlineRunner } from "../runners/observe-online-runner";
import {
  checkoutBinding,
  type RunnerWorkspaceRef,
  type GlobalConfig,
} from "@openducktor/contracts";
import { toHostOperationError, HostValidationError } from "../../effect/host-errors";
import {
  CurrentRunner,
  withRunner,
  type RunnerRegistryPort,
} from "../../ports/runner-registry-port";
import { Effect } from "effect";
import {
  joinServerConfig,
  catalogCheckoutOf,
  checkoutConfigOf,
  joinAgentRuntimes,
} from "../../config/server-settings";
import type {
  RunnerInventory,
  RunnerSettingsReadPort,
  ServerRunnerSettingsReadPort,
} from "../../ports/runner-settings-port";
import type {
  CheckoutSettingsReads,
  ReportedRunnerSettingsValues,
  SettingsConfigError,
  SettingsConfigPort,
  WorkspaceCatalogSnapshot,
  ServerConfig,
  ServerCatalogSnapshot,
  ReportedCheckoutValues,
  ReportedCatalogRepo,
  ServerCatalogRepo,
  ServerRepoConfig,
} from "../../ports/settings-config-port";

// The server settings hold no runner values. A client view that shows the checkouts or the runtime
// machine settings reads the server settings and the runner values together, here.

export const inventoryOf = (
  bindings: readonly RunnerWorkspaceRef[],
  values: readonly ReportedRunnerSettingsValues[],
  selectedId?: string,
): RunnerInventory => {
  const byId = new Map(values.map((value) => [value.runnerId, value]));
  return {
    bindingsByWorkspace: Map.groupBy(bindings, ({ workspaceId }) => workspaceId),
    values: byId,
    selected: selectedId ? (byId.get(selectedId) ?? null) : null,
  };
};

/** Join only confirmed bindings. An offline runner contributes its ID and no path. */
export const readRunnerInventory =
  (registry: RunnerRegistryPort, settings: RunnerSettingsReadPort) => (workspaceId?: string) =>
    Effect.gen(function* () {
      const selected = yield* CurrentRunner;
      const [bindings, { runners }] = yield* Effect.all(
        [
          registry.listBindings(workspaceId === undefined ? undefined : { workspaceId }),
          registry.list(),
        ],
        { concurrency: 2 },
      );
      const needed = new Set(bindings.map((row) => row.runnerId));
      // Settings also shows the selected runner's profiles before its first checkout.
      if (workspaceId === undefined && selected) needed.add(selected.authority.runnerId);
      const online = runners.filter((row) => row.status === "online" && needed.has(row.runnerId));
      const values = yield* Effect.forEach(
        online,
        ({ runnerId }) =>
          Effect.gen(function* () {
            const result = yield* selected?.authority.runnerId === runnerId
              ? withRunner(selected, settings.readValues())
              : observeOnlineRunner(registry, { runnerId }, settings.readValues());
            if (!result) return;
            if (result.runnerId !== runnerId)
              return yield* new HostValidationError({
                field: "runnerId",
                message: "The checkout inventory belongs to another runner.",
              });
            return result;
          }),
        { concurrency: "unbounded" },
      );
      return inventoryOf(
        bindings,
        values.filter((value) => value !== undefined),
        selected?.authority.runnerId,
      );
    }).pipe(Effect.mapError((error) => toHostOperationError(error, "runnerSettings.inventory")));

/** Reads the folders of a workspace that its online runners report. */
export const readOnlineFolders =
  (runnerSettings: ServerRunnerSettingsReadPort) => (workspaceId: string) =>
    runnerSettings
      .readInventory(workspaceId)
      .pipe(
        Effect.map(({ bindingsByWorkspace, values }) =>
          (bindingsByWorkspace.get(workspaceId) ?? []).flatMap(
            ({ runnerId }) => values.get(runnerId)?.checkouts.get(workspaceId)?.repoPath ?? [],
          ),
        ),
      );

const checkoutsFor = <Checkout extends { runnerId: string }>(
  inventory: RunnerInventory | null,
  workspaceId: string,
  project: (runnerId: string, values: ReportedCheckoutValues | undefined) => Checkout | null,
) => {
  if (!inventory) return [];
  return (inventory.bindingsByWorkspace.get(workspaceId) ?? []).map(({ runnerId }) => {
    const checkout = project(runnerId, inventory.values.get(runnerId)?.checkouts.get(workspaceId));
    return checkout ? checkoutBinding(checkout) : { runnerId, checkout: null };
  });
};

export const repoWithCheckouts = (repo: ServerRepoConfig, inventory: RunnerInventory | null) => ({
  ...repo,
  checkouts: checkoutsFor(inventory, repo.workspaceId, checkoutConfigOf),
});

export const settingsWithInventory = (
  server: ServerConfig,
  inventory: RunnerInventory | null,
): GlobalConfig => ({
  ...server,
  agentRuntimes: joinAgentRuntimes(
    server.agentRuntimes,
    inventory?.selected?.runtimes ?? new Map(),
  ),
  workspaces: Object.fromEntries(
    Object.entries(server.workspaces).map(([id, repo]) => [id, repoWithCheckouts(repo, inventory)]),
  ),
});

/** A workspace of the catalog with the checkouts that its online runners report. */
export const catalogRepoWithCheckouts = (
  repo: ServerCatalogRepo,
  inventory: RunnerInventory,
): ReportedCatalogRepo => ({
  ...repo,
  checkouts: checkoutsFor(inventory, repo.workspaceId, catalogCheckoutOf),
});

/** Read the workspace catalog with the checkouts that each online runner reports. */
export const readCatalogWithCheckouts = (
  settingsConfig: Pick<SettingsConfigPort, "readWorkspaceCatalogSnapshot">,
  runnerSettings: ServerRunnerSettingsReadPort,
  preferences?: Parameters<SettingsConfigPort["readWorkspaceCatalogSnapshot"]>[0],
  committed?: ServerCatalogSnapshot,
): Effect.Effect<WorkspaceCatalogSnapshot, SettingsConfigError> =>
  Effect.all(
    [
      committed
        ? Effect.succeed(committed)
        : settingsConfig.readWorkspaceCatalogSnapshot(preferences),
      runnerSettings.readInventory(),
    ],
    { concurrency: 2 },
  ).pipe(
    Effect.map(([snapshot, inventory]) => ({
      ...snapshot,
      workspaces: snapshot.workspaces.map((repo) => catalogRepoWithCheckouts(repo, inventory)),
    })),
  );

/**
 * Read the settings with the checkouts and the runtime values of the selected runner.
 * It also gives the runner values that it joined.
 */
export const readConfigWithRunnerValues = (
  settingsConfig: Pick<SettingsConfigPort, "readConfig">,
  runnerSettings: RunnerSettingsReadPort,
  workspaceIds?: readonly string[],
): Effect.Effect<
  { readonly config: GlobalConfig; readonly runner: ReportedRunnerSettingsValues },
  SettingsConfigError
> =>
  Effect.all([settingsConfig.readConfig(workspaceIds), runnerSettings.readValues()], {
    concurrency: 2,
  }).pipe(Effect.map(([config, runner]) => ({ config: joinServerConfig(config, runner), runner })));

/** The settings reads of the server with the values of its runner. */
export const createCheckoutSettingsReads = (
  settingsConfig: Pick<SettingsConfigPort, "readConfig" | "readWorkspaceCatalogSnapshot">,
  runnerSettings: ServerRunnerSettingsReadPort,
): CheckoutSettingsReads => ({
  readConfig: (workspaceIds) =>
    readConfigWithRunnerValues(settingsConfig, runnerSettings, workspaceIds).pipe(
      Effect.map(({ config }) => config),
    ),
  readWorkspaceCatalogSnapshot: () => readCatalogWithCheckouts(settingsConfig, runnerSettings),
});
