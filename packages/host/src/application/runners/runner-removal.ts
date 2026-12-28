import type { AgentModelFavorite } from "@openducktor/contracts";
import { Effect } from "effect";
import type { HostError } from "../../effect/host-errors";
import type { RunnerRegistrationPort } from "../../ports/runner-registration-port";
import type { ServerInstancePort } from "../../ports/server-instance-port";
import type { SettingsConfigPort } from "../../ports/settings-config-port";

type RunnerRemovalServices = {
  store: Pick<RunnerRegistrationPort, "previewForget" | "forget">;
  settingsConfig: Pick<SettingsConfigPort, "updatePreferences">;
  /** Drops the queues, runs and other live state that this host keeps for the runner. */
  dropLiveState(runnerId: string): void;
  /** Makes each client read the committed tasks and their sessions again. */
  resyncTasks(): void;
  publishBindings(): Effect.Effect<unknown, HostError>;
  publishFavorites(runnerId: string, favorites: AgentModelFavorite[]): void;
  notify: ServerInstancePort["notify"];
  reportFailure(cause: HostError): Effect.Effect<void>;
};

export const createRunnerRemoval = ({
  store,
  settingsConfig,
  dropLiveState,
  resyncTasks,
  publishBindings,
  publishFavorites,
  notify,
  reportFailure,
}: RunnerRemovalServices) => {
  /** Follows a committed removal. A host that shares the root runs it for its own clients. */
  const removed = (runnerId: string) =>
    Effect.suspend(() => {
      dropLiveState(runnerId);
      resyncTasks();
      return publishBindings();
    }).pipe(Effect.asVoid);

  const removeFavorites = (runnerId: string) =>
    Effect.gen(function* () {
      const { agentModelFavorites } = yield* settingsConfig.updatePreferences((current) => ({
        ...current,
        agentModelFavorites: current.agentModelFavorites.filter(
          (favorite) => favorite.runnerId !== runnerId,
        ),
      }));
      publishFavorites(runnerId, agentModelFavorites);
      yield* notify({ type: "favorites", runnerId });
    });

  return {
    removed,
    previewForget: store.previewForget,
    forget: (runnerId: string) =>
      Effect.gen(function* () {
        yield* store.forget(runnerId);
        // The removal is committed, so a later failure cannot restore the runner.
        yield* removed(runnerId).pipe(Effect.catch(reportFailure));
        yield* notify({ type: "registration", runnerId });
        yield* removeFavorites(runnerId).pipe(Effect.catch(reportFailure));
      }).pipe(Effect.uninterruptible),
  };
};
export type RunnerRemoval = ReturnType<typeof createRunnerRemoval>;
