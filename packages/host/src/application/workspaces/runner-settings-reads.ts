import type { GlobalConfig } from "@openducktor/contracts";
import { Effect } from "effect";
import { joinCatalogSnapshot, joinServerConfig } from "../../config/server-settings";
import type { RunnerSettingsReadPort } from "../../ports/runner-settings-port";
import type {
  CheckoutSettingsReads,
  ReportedRunnerSettingsValues,
  SettingsConfigError,
  SettingsConfigPort,
  WorkspaceCatalogSnapshot,
} from "../../ports/settings-config-port";

// The server settings hold no runner values. A client view that shows the checkouts or the runtime
// machine settings reads the server settings and the runner values together, here.

/** The workspace catalog with the checkout of each workspace: one server read, one runner read. */
export const readCatalogWithCheckouts = (
  settingsConfig: Pick<SettingsConfigPort, "readWorkspaceCatalogSnapshot">,
  runnerSettings: RunnerSettingsReadPort,
  preferences?: Parameters<SettingsConfigPort["readWorkspaceCatalogSnapshot"]>[0],
): Effect.Effect<WorkspaceCatalogSnapshot, SettingsConfigError> =>
  Effect.all(
    [settingsConfig.readWorkspaceCatalogSnapshot(preferences), runnerSettings.readValues()],
    { concurrency: 2 },
  ).pipe(
    Effect.map(([snapshot, runner]) =>
      joinCatalogSnapshot(snapshot, runner.runnerId, runner.checkouts),
    ),
  );

/**
 * The settings with the checkouts and the runtime machine values: one server and one runner read.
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
  runnerSettings: RunnerSettingsReadPort,
): CheckoutSettingsReads => ({
  readConfig: (workspaceIds) =>
    readConfigWithRunnerValues(settingsConfig, runnerSettings, workspaceIds).pipe(
      Effect.map(({ config }) => config),
    ),
  readWorkspaceCatalogSnapshot: () => readCatalogWithCheckouts(settingsConfig, runnerSettings),
});
