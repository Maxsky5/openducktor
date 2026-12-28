import {
  type AgentModelFavorite,
  type AgentRuntimeCatalog,
  type AgentRuntimePreviewModelsInput,
  isRuntimeProfileConfiguredAndEnabled,
  resolveRuntimeProfileId,
} from "@openducktor/contracts";
import { Effect } from "effect";
import {
  HostValidationError,
  toHostOperationError,
  type HostError,
} from "../../effect/host-errors";
import { withRunner, type RunnerRegistryPort } from "../../ports/runner-registry-port";
import type { RunnerSettingsReadPort } from "../../ports/runner-settings-port";
import type { SettingsConfigPort } from "../../ports/settings-config-port";
import { runnerFailure } from "../runners/runner-failure";
import type { RuntimeProfileSettingsPort } from "../runtimes/runtime-profile-settings";
import { openWorkspacesFromSnapshot } from "./workspace-catalog-model";

type FavoriteModelPorts = {
  registry: Pick<RunnerRegistryPort, "resolve" | "listBindings" | "check">;
  settings: Pick<SettingsConfigPort, "readWorkspaceCatalogSnapshot">;
  runnerSettings: Pick<RunnerSettingsReadPort, "readValues">;
  runtimeProfiles: Pick<RuntimeProfileSettingsPort, "listActiveProfiles">;
  previewModels(
    input: AgentRuntimePreviewModelsInput,
  ): Effect.Effect<AgentRuntimeCatalog, HostError>;
};

const invalid = (message: string) => new HostValidationError({ field: "target", message });

/** A favorite has no workspace. Prefer the active checkout, then the first open one in rail order. */
const favoriteCheckout = (ports: FavoriteModelPorts, runnerId: string) =>
  Effect.gen(function* () {
    const [catalog, bindings, values] = yield* Effect.all(
      [
        ports.settings.readWorkspaceCatalogSnapshot(),
        ports.registry.listBindings({ runnerId }),
        ports.runnerSettings.readValues(),
      ],
      { concurrency: "unbounded" },
    );
    if (values.runnerId !== runnerId) return yield* runnerFailure(runnerId, "runner_mismatch");
    const bound = new Set(bindings.map((row) => row.workspaceId));
    const candidates = openWorkspacesFromSnapshot(catalog).flatMap(({ workspaceId }) => {
      const checkout = bound.has(workspaceId) && values.checkouts.get(workspaceId);
      return checkout ? [{ workspaceId, repoPath: checkout.repoPath }] : [];
    });
    const checkout =
      candidates.find((row) => row.workspaceId === catalog.activeWorkspace) ?? candidates[0];
    if (!checkout)
      return yield* invalid("Open a checkout on this runner before adding a favorite.");
    return checkout;
  });

export const createFavoriteModelReader =
  (ports: FavoriteModelPorts) =>
  ({ runnerId, runtimeKind, runtimeProfileId }: AgentModelFavorite) =>
    Effect.gen(function* () {
      const connection = yield* ports.registry.resolve({ runnerId });
      return yield* withRunner(
        connection,
        Effect.gen(function* () {
          const profiles = yield* ports.runtimeProfiles.listActiveProfiles();
          const id = resolveRuntimeProfileId(runtimeKind, runtimeProfileId);
          const profile = profiles.find((row) => row.id === id && row.runtimeKind === runtimeKind);
          if (!profile || !isRuntimeProfileConfiguredAndEnabled(profile))
            return yield* invalid(
              "Enable and configure this runtime profile on the selected runner before adding a favorite.",
            );
          const { workspaceId, repoPath } = yield* favoriteCheckout(ports, runnerId);
          yield* ports.registry.check(connection, workspaceId);
          const { models } = yield* ports.previewModels({
            runnerId,
            runtimeKind,
            runtimeProfileId,
            repoPath,
          });
          if (models?.status !== "available")
            return yield* invalid("Cannot check models on this runner. Refresh its model catalog.");
          return models.catalog;
        }),
      );
    }).pipe(
      Effect.mapError((error) =>
        error instanceof HostValidationError
          ? error
          : toHostOperationError(error, "favorites.readCatalog"),
      ),
    );
