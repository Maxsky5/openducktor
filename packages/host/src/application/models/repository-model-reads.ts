import type { ModelSettingsImpact, RunnerId } from "@openducktor/contracts";
import { type RepositoryModels, repositoryReadTargets } from "@openducktor/core";
import { Effect } from "effect";
import { errorMessage, type HostError, HostOperationError } from "../../effect/host-errors";
import type { RunnerRegistryPort } from "../../ports/runner-registry-port";
import type { SettingsConfigPort } from "../../ports/settings-config-port";
import { observeOnlineRunner } from "../runners/observe-online-runner";
import { openWorkspacesFromSnapshot } from "../workspaces/workspace-catalog-model";
import type { WorkspaceSettingsService } from "../workspaces/workspace-settings-model";

export type RepositoryModelReads = {
  repositories: RepositoryModels[];
  /** The repositories that could not be read. */
  failures: ModelSettingsImpact["failures"];
};
export type ReadRepositoryModels = () => Effect.Effect<RepositoryModelReads, HostError>;

/** A computer that sleeps stays online for 45 seconds. The user does not wait that long for a save. */
const RUNNER_WAIT = "3 seconds";

/**
 * Reads the default models of every open repository, as `repositoryReadTargets` splits them. A runner
 * that does not answer in time is a failure.
 */
export const createRepositoryModelReads = ({
  settingsConfig,
  registry,
  settings,
}: {
  settingsConfig: Pick<SettingsConfigPort, "readWorkspaceCatalogSnapshot">;
  registry: Pick<RunnerRegistryPort, "list" | "listBindings" | "resolve" | "isCurrent">;
  settings: Pick<WorkspaceSettingsService, "getEffectiveRepoConfig">;
}): ReadRepositoryModels => {
  const readDefaults = (workspaceId: string, runnerId: RunnerId | null) => {
    const ofServer = settings.getEffectiveRepoConfig(workspaceId, "server");
    if (runnerId === null) return ofServer;
    return observeOnlineRunner(
      registry,
      { runnerId, workspaceId },
      settings.getEffectiveRepoConfig(workspaceId, "checkout"),
    ).pipe(
      Effect.timeoutOrElse({
        duration: RUNNER_WAIT,
        orElse: () =>
          Effect.fail(
            new HostOperationError({
              operation: "modelSettings.readRepositories",
              message:
                "The computer did not answer. Wake it up, or wait until it shows as offline.",
            }),
          ),
      }),
      // A runner that lost its link is an offline runner.
      Effect.flatMap((config) => (config ? Effect.succeed(config) : ofServer)),
    );
  };
  return () =>
    Effect.gen(function* () {
      const [snapshot, bindings, { runners }] = yield* Effect.all(
        [settingsConfig.readWorkspaceCatalogSnapshot(), registry.listBindings(), registry.list()],
        { concurrency: "unbounded" },
      );
      const online = new Set(
        runners.filter(({ status }) => status === "online").map(({ runnerId }) => runnerId),
      );
      const targets = openWorkspacesFromSnapshot(snapshot).flatMap(
        ({ workspaceId, workspaceName }) => {
          const bound = bindings
            .filter((binding) => binding.workspaceId === workspaceId)
            .map(({ runnerId }) => runnerId);
          return repositoryReadTargets(bound, (runnerId) => online.has(runnerId)).map((target) => ({
            workspaceId,
            workspaceName,
            ...target,
          }));
        },
      );
      const reads = yield* Effect.forEach(
        targets,
        ({ workspaceId, workspaceName, readBy, runnerIds }) =>
          readDefaults(workspaceId, readBy).pipe(
            Effect.match({
              onSuccess: ({
                defaultModel,
                namingModel,
                agentDefaults,
              }): Partial<RepositoryModelReads> => ({
                repositories: [
                  {
                    workspaceId,
                    workspaceName,
                    runnerIds,
                    defaultModel,
                    namingModel,
                    agentDefaults,
                  },
                ],
              }),
              onFailure: (cause): Partial<RepositoryModelReads> => ({
                failures: [
                  { workspaceId, workspaceName, runnerId: readBy, message: errorMessage(cause) },
                ],
              }),
            }),
          ),
        { concurrency: "unbounded" },
      );
      return {
        repositories: reads.flatMap(({ repositories = [] }) => repositories),
        failures: reads.flatMap(({ failures = [] }) => failures),
      };
    });
};
