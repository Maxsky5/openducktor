import { Effect } from "effect";
import type { HostError } from "../../effect/host-errors";
import type { RunnerRegistrationPort } from "../../ports/runner-registration-port";
import type { ServerInstancePort } from "../../ports/server-instance-port";
import type { SettingsConfigPort } from "../../ports/settings-config-port";
import type { UnusedConnectionRemoval } from "../workspaces/unused-folder-connections";

type RunnerRemovalServices = {
  store: Pick<RunnerRegistrationPort, "listBindings" | "previewForget" | "forget">;
  settingsConfig: Pick<SettingsConfigPort, "readConfig">;
  /** Drops the queues, runs and other live state that this host keeps for the runner. */
  dropLiveState(runnerId: string): void;
  /** Makes each client read the committed tasks and their sessions again. */
  resyncTasks(): void;
  publishBindings(): Effect.Effect<unknown, HostError>;
  /** The removal deletes the model exceptions of the runner. */
  publishModelSettings(): Effect.Effect<void, HostError>;
  notify: ServerInstancePort["notify"];
  removeUnusedConnections: UnusedConnectionRemoval;
  logFailure(message: string): Effect.Effect<void>;
};

export const createRunnerRemoval = ({
  store,
  settingsConfig,
  dropLiveState,
  resyncTasks,
  publishBindings,
  publishModelSettings,
  notify,
  removeUnusedConnections,
  logFailure,
}: RunnerRemovalServices) => {
  const reportFailure = ({ message }: HostError) =>
    logFailure(`Could not finish the removal of a forgotten runner: ${message}`);
  /** Follows a committed removal. A host that shares the root runs it for its own clients. */
  const removed = (runnerId: string) =>
    Effect.suspend(() => {
      dropLiveState(runnerId);
      resyncTasks();
      return Effect.andThen(publishBindings(), publishModelSettings());
    });

  /** Nobody can disconnect the Azure DevOps connection of a folder on the lost machine. */
  const removeConnections = (workspaceIds: readonly string[]) =>
    Effect.gen(function* () {
      if (workspaceIds.length === 0) return;
      const { workspaces } = yield* settingsConfig.readConfig(workspaceIds);
      yield* removeUnusedConnections(Object.values(workspaces).map((config) => ({ config })));
    });

  return {
    removed,
    previewForget: store.previewForget,
    forget: (runnerId: string) =>
      Effect.gen(function* () {
        const bindings = yield* store.listBindings({ runnerId });
        yield* store.forget(runnerId);
        // The removal is committed, so a later failure cannot restore the runner.
        yield* removed(runnerId).pipe(Effect.catch(reportFailure));
        yield* notify({ type: "registration", runnerId });
        yield* removeConnections(bindings.map((row) => row.workspaceId)).pipe(
          Effect.catch(reportFailure),
        );
      }).pipe(Effect.uninterruptible),
  };
};
export type RunnerRemoval = ReturnType<typeof createRunnerRemoval>;
