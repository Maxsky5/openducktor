import type { RunnerWorkspaceRef } from "@openducktor/contracts";
import type { Effect } from "effect";
import type { RuntimeProfileDbWritePlan } from "./runtime-profile-store-port";
import type {
  ReportedRunnerSettingsValues,
  RunnerRuntimeValues,
  RunnerSettingsValues,
  SettingsConfigError,
} from "./settings-config-port";
import type { ReviewedCheckout } from "./workspace-checkouts-port";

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
    readonly checkouts: readonly ReviewedCheckout[];
  }): Effect.Effect<{ readonly moved: boolean }, SettingsConfigError>;
};

/** The server keeps bindings even when a runner cannot supply its checkout values. */
export type RunnerInventory = {
  readonly bindingsByWorkspace: ReadonlyMap<string, readonly RunnerWorkspaceRef[]>;
  readonly values: ReadonlyMap<string, ReportedRunnerSettingsValues>;
  readonly selected: ReportedRunnerSettingsValues | null;
};

/** The settings read of one runner. */
export type RunnerSettingsReadPort = {
  readValues(): Effect.Effect<ReportedRunnerSettingsValues, SettingsConfigError>;
};

/** The settings reads of the server, which joins the values of its runners. */
export type ServerRunnerSettingsReadPort = RunnerSettingsReadPort & {
  /** Joins the bindings of one workspace, or the full settings inventory. */
  readInventory(workspaceId?: string): Effect.Effect<RunnerInventory, SettingsConfigError>;
  /**
   * The inventory that a client shows. A runner that answers late does not hold it: the client gets
   * the last report of that runner, and reads again when the answer differs. Decide nothing that
   * the user cannot undo on it.
   */
  viewInventory(workspaceId?: string): Effect.Effect<RunnerInventory, SettingsConfigError>;
};
