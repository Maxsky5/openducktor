import type { RuntimeKind } from "@openducktor/contracts";
import type { Effect } from "effect";
import type { UsageDate } from "../domain/usage/usage-calendar";
import type { UsageWorkspace } from "../domain/usage/usage-projects";
import type { UsageIndexFigures } from "../domain/usage/usage-report";
import type { HostOperationErrorAggregate } from "../effect/host-errors";

export type UsageReadInput = {
  timeZone: string;
  /** The runtimes selected for this report, as a subset of `enabledRuntimes`. */
  runtimes: readonly RuntimeKind[];
  /** The enabled and configured runtimes of the host. First reads and catch-up stay within them. */
  enabledRuntimes: readonly RuntimeKind[];
  /** A null start reads all history and starts at the earliest activity of the runtimes. */
  range: { start: UsageDate | null; end: UsageDate };
  workspaces: readonly UsageWorkspace[];
  /** True to check the sources again; else a recent check of an earlier read can serve. */
  refresh: boolean;
  /** Folders without a single owner, such as a shared worktree folder. They stay separate. */
  separateFolders: readonly string[];
};

/**
 * One settings-checked read scope of the usage index. Opened before reading global settings so a
 * delayed read cannot overwrite a newer local settings save, while a fresh read still sees edits
 * made outside this host.
 */
export type UsageIndexReadScope = {
  /** Updates the worker's enabled runtimes when no newer local update ran since this scope opened. */
  syncEnabledRuntimes(runtimes: readonly RuntimeKind[]): Effect.Effect<void>;
  /** Reads figures from the index when this scope still matches the current enabled runtimes. */
  read(input: UsageReadInput): Effect.Effect<UsageIndexFigures, HostOperationErrorAggregate>;
};

/**
 * The usage index: a derived cache of the native runtime history. A read brings it up to date
 * for a range and sums its daily rollup on one snapshot.
 */
export type UsageIndexPort = {
  /** Opens a read scope bound to the current local enabled-runtime state. */
  beginReadScope(): UsageIndexReadScope;
  /** Updates the enabled and configured runtimes on an active worker without starting one. */
  setEnabledRuntimes(runtimes: readonly RuntimeKind[]): Effect.Effect<void>;
  shutdown(): Effect.Effect<void>;
};
