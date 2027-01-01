import type { ModelSettings, ModelSettingsEdit, RunnerId } from "@openducktor/contracts";
import type { Effect, Result } from "effect";
import type { SettingsConfigError } from "./settings-config-port";

/** The model choices and the global default models of the server, for all runners and each runner. */
export type ModelSettingsStorePort = {
  read(): Effect.Effect<ModelSettings, SettingsConfigError>;
  /** The levels with only their default models, for the many reads that need no model choice. */
  readDefaults(): Effect.Effect<ModelSettings, SettingsConfigError>;
  /**
   * Reads the current settings and applies the edit that `decide` gives for them, in one transaction.
   * A refusal saves nothing.
   */
  update<Refusal>(
    decide: (current: ModelSettings) => Result.Result<ModelSettingsEdit, Refusal>,
  ): Effect.Effect<Result.Result<ModelSettings, Refusal>, SettingsConfigError>;
  /** The registered runners, also while they are offline. */
  listRunnerIds(): Effect.Effect<RunnerId[], SettingsConfigError>;
};
