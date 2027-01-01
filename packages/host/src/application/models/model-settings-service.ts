import {
  type AgentModelFavorite,
  type AgentModelFavoriteEdit,
  type HostEventEnvelope,
  type ModelSettings,
  type ModelSettingsEdit,
  type ModelSettingsUpdateInput,
  type ModelSettingsUpdateResult,
  type ModelDefaultsLevel,
  type RunnerId,
  toModelRef,
} from "@openducktor/contracts";
import {
  canTurnModelsOff,
  disabledModelsFor,
  favoriteEditFor,
  favoriteModelsFor,
  isImpactConfirmed,
  modelEditImpact,
  inheritedModelDefaults,
} from "@openducktor/core";
import { Effect, Result } from "effect";
import type { HostError } from "../../effect/host-errors";
import type { ModelSettingsStorePort } from "../../ports/model-settings-store-port";
import type { ServerInstancePort } from "../../ports/server-instance-port";
import type { SettingsConfigError } from "../../ports/settings-config-port";
import type { ReadRepositoryModels, RepositoryModelReads } from "./repository-model-reads";
import type { ReadDisabledModels } from "../runtimes/runtime-model-selection";

type SettingsEffect<A> = Effect.Effect<A, SettingsConfigError>;

export type ModelSettingsService = {
  read(): SettingsEffect<ModelSettings>;
  /**
   * Saves one edit. An edit that turns models off and breaks a default saves nothing until the user
   * accepts its impact. The transaction that saves the edit also checks it, so a default that
   * another client saves just before counts.
   */
  update(
    input: ModelSettingsUpdateInput,
    readRepositoryModels: ReadRepositoryModels,
  ): Effect.Effect<ModelSettingsUpdateResult, HostError>;
  /** The defaults that a repository on a runner inherits. Without a runner, only the shared ones. */
  readInheritedDefaults(runnerId: RunnerId | null): SettingsEffect<ModelDefaultsLevel[]>;
  readDisabledModels(
    runnerId: RunnerId,
    runtimeKind: Parameters<ReadDisabledModels>[0],
  ): ReturnType<ReadDisabledModels>;
  /** The effective favorites of each runner, as the settings snapshot lists them. */
  readFavorites(): SettingsEffect<AgentModelFavorite[]>;
  updateFavorite(change: AgentModelFavoriteEdit): SettingsEffect<AgentModelFavorite[]>;
  /** Tells the clients of this host the committed settings, after another write changed them. */
  publishCurrent(): SettingsEffect<void>;
};

const favoritesOf = (
  settings: ModelSettings,
  runnerIds: readonly RunnerId[],
): AgentModelFavorite[] =>
  runnerIds.flatMap((runnerId) =>
    favoriteModelsFor(settings, runnerId).map((model) => ({ runnerId, ...model })),
  );

const NO_REPOSITORIES: RepositoryModelReads = { repositories: [], failures: [] };

export const createModelSettingsService = ({
  store,
  publish,
  notify,
}: {
  store: ModelSettingsStorePort;
  publish(event: HostEventEnvelope): void;
  notify: ServerInstancePort["notify"];
}): ModelSettingsService => {
  const publishSettings = (settings: ModelSettings) =>
    Effect.gen(function* () {
      publish({ channel: "openducktor://model-settings-changed", payload: settings });
      // The model pickers and older clients read the favorites of each runner.
      const runnerIds = yield* store.listRunnerIds();
      const favorites = favoritesOf(settings, runnerIds);
      const [runnerId] = runnerIds;
      if (runnerId)
        publish({
          channel: "openducktor://model-favorites-changed",
          payload: { runnerId, favorites },
        });
      return favorites;
    });
  const change = <Refusal>(
    decide: (current: ModelSettings) => Result.Result<ModelSettingsEdit, Refusal>,
  ) =>
    Effect.gen(function* () {
      const updated = yield* store.update(decide);
      if (Result.isFailure(updated)) return Result.fail(updated.failure);
      const settings = updated.success;
      const favorites = yield* publishSettings(settings);
      yield* notify({ type: "model_settings" });
      return Result.succeed({ settings, favorites });
    });
  return {
    read: store.read,
    update: (request, readRepositoryModels) =>
      Effect.gen(function* () {
        // A runner can answer these reads, so they run before the transaction.
        const { repositories, failures } = canTurnModelsOff(request.edit)
          ? yield* readRepositoryModels()
          : NO_REPOSITORIES;
        const changed = yield* change((current) => {
          const impact = modelEditImpact(current, request, repositories, failures);
          return impact && !isImpactConfirmed(impact, request.confirmed)
            ? Result.fail(impact)
            : Result.succeed(request.edit);
        });
        return Result.match(changed, {
          onFailure: (impact): ModelSettingsUpdateResult => ({ status: "unconfirmed", impact }),
          onSuccess: ({ settings }): ModelSettingsUpdateResult => ({ status: "saved", settings }),
        });
      }),
    readInheritedDefaults: (runnerId) =>
      store
        .readDefaults()
        .pipe(Effect.map((settings) => inheritedModelDefaults(settings, runnerId))),
    readDisabledModels: (runnerId, runtimeKind) =>
      store
        .read()
        .pipe(Effect.map((settings) => disabledModelsFor(settings, runnerId, runtimeKind))),
    readFavorites: () => Effect.zipWith(store.read(), store.listRunnerIds(), favoritesOf),
    updateFavorite: ({ target, favorite }) => {
      const model = toModelRef(target);
      return change((current) =>
        Result.succeed(favoriteEditFor(current, target.runnerId, model, favorite)),
      ).pipe(Effect.map((changed) => Result.getOrThrow(changed).favorites));
    },
    publishCurrent: () => store.read().pipe(Effect.flatMap(publishSettings), Effect.asVoid),
  };
};
