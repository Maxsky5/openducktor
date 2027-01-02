import { Effect } from "effect";
import { HostOperationError } from "../../effect/host-errors";
import type {
  ServerConfig,
  SettingsConfigPort,
  SettingsConfigView,
} from "../../ports/settings-config-port";

/** Reports the global config that each durable settings write committed without loading workspaces. */
export const withGlobalConfigCommit = (
  port: SettingsConfigPort,
  committed: (config: ServerConfig) => Effect.Effect<void>,
): SettingsConfigPort => ({
  ...port,
  applyConfigChange: (change, workspaceIds, additions) =>
    port.applyConfigChange(change, workspaceIds, additions).pipe(
      Effect.tap((result) => committed(result.config)),
      Effect.uninterruptible,
    ),
  updateConfig: (change, workspaceIds) =>
    port.updateConfig(change, workspaceIds).pipe(Effect.tap(committed), Effect.uninterruptible),
});

/** Reports the fields that each durable settings write committed. */
export const withConfigCommit = (
  port: SettingsConfigPort,
  committed: (config: SettingsConfigView) => Effect.Effect<void>,
): SettingsConfigPort => {
  /** Reports a commit. It returns the catalog that it read, so the caller needs no second read. */
  const observe = (config: ServerConfig, workspaceIds?: readonly string[]) =>
    Effect.gen(function* () {
      if (workspaceIds === undefined) {
        yield* committed(config);
        return undefined;
      }
      const catalog = yield* port.readWorkspaceCatalogSnapshot(config).pipe(
        Effect.mapError(
          (cause) =>
            new HostOperationError({
              operation: "settingsConfig.observeCommit",
              message:
                "Settings saved, but workspace observation did not refresh. Reload the host to use the saved settings.",
              cause,
            }),
        ),
      );
      yield* committed({
        ...config,
        workspaces: Object.fromEntries(
          catalog.workspaces.map((workspace) => [workspace.workspaceId, workspace]),
        ),
      });
      return catalog;
    });
  return {
    ...port,
    applyConfigChange: (change, workspaceIds, additions) =>
      port.applyConfigChange(change, workspaceIds, additions).pipe(
        Effect.flatMap((result) =>
          observe(result.config, workspaceIds).pipe(
            Effect.map((catalog) => (catalog === undefined ? result : { ...result, catalog })),
          ),
        ),
        Effect.uninterruptible,
      ),
    updateConfig: (change, workspaceIds) =>
      port.updateConfig(change, workspaceIds).pipe(
        Effect.tap((config) => observe(config, workspaceIds)),
        Effect.uninterruptible,
      ),
  };
};
