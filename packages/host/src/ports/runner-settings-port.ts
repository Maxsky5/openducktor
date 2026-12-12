import type { Effect } from "effect";
import type { RuntimeProfileDbWritePlan } from "./runtime-profile-store-port";
import type {
  ReportedRunnerSettingsValues,
  RunnerRuntimeValues,
  RunnerSettingsValues,
  SettingsConfigError,
} from "./settings-config-port";
import type { WorkspaceCheckoutRecord } from "./workspace-checkouts-port";

/** The settings that a runner keeps in its runner store. */
export type RunnerSettingsPort = {
  readValues(): Effect.Effect<RunnerSettingsValues, SettingsConfigError>;
  /**
   * Saves settings in one transaction: a write plan of named profiles, the enabled state and
   * executable of the default profile of each runtime kind in `defaults`, and the checkouts.
   * `moved` tells whether a checkout got another folder.
   */
  commitSettings(input: {
    readonly plan?: RuntimeProfileDbWritePlan | undefined;
    readonly defaults: Readonly<Record<string, RunnerRuntimeValues>>;
    readonly checkouts: readonly WorkspaceCheckoutRecord[];
  }): Effect.Effect<{ readonly moved: boolean }, SettingsConfigError>;
};

/**
 * The read of the settings values of a runner for the server. The runner adds the worktree bases of
 * each checkout, which only it resolves.
 */
export type RunnerSettingsReadPort = {
  readValues(): Effect.Effect<ReportedRunnerSettingsValues, SettingsConfigError>;
};
