import type { RuntimeKind, RuntimeProfileSettings, UsageSource } from "@openducktor/contracts";
import type { Effect } from "effect";
import type { UsageDate } from "../domain/usage/usage-calendar";
import type { UsageWorkspace } from "../domain/usage/usage-projects";
import type { UsageIndexFigures } from "../domain/usage/usage-report";
import type { HostOperationErrorAggregate } from "../effect/host-errors";

/** One resolved usage source on disk. Paths stay inside the host and never reach clients. */
export type UsageSourceLocation =
  | {
      readonly id: string;
      readonly runtimeKind: "claude";
      readonly runtimeProfileNames: readonly string[];
      readonly projectsDirectory: string;
    }
  | {
      readonly id: string;
      readonly runtimeKind: "codex";
      readonly runtimeProfileNames: readonly string[];
      readonly sessionDirectories: readonly string[];
    }
  | {
      readonly id: string;
      readonly runtimeKind: "opencode";
      readonly runtimeProfileNames: readonly string[];
      readonly directory: string;
      readonly databaseFile: string | null;
    }
  | {
      readonly id: string;
      readonly runtimeKind: "antigravity";
      readonly runtimeProfileNames: readonly string[];
      readonly conversationsDirectory: string;
    };

export const toPublicUsageSource = (location: UsageSourceLocation): UsageSource => ({
  id: location.id,
  runtimeKind: location.runtimeKind,
  runtimeProfileNames: [...location.runtimeProfileNames],
});

export type UsageReadInput = {
  timeZone: string;
  /** The runtimes selected for this report, as a subset of `enabledRuntimes`. */
  runtimes: readonly RuntimeKind[];
  /** The enabled and configured runtimes of the host. First reads and catch-up stay within them. */
  enabledRuntimes: readonly RuntimeKind[];
  /** The selected usage source IDs for this report, when profile sources are active. */
  sourceIds?: readonly string[];
  /** All enabled usage source IDs of the host. */
  enabledSourceIds?: readonly string[];
  /** Resolved disk locations of all enabled usage sources of the host. */
  enabledSources: readonly UsageSourceLocation[];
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
  /** Updates the worker's enabled runtimes/sources when no newer local update ran since this scope opened. */
  syncEnabledRuntimes(
    runtimes: readonly RuntimeKind[],
    sourceIds?: readonly string[],
  ): Effect.Effect<void>;
  /** Reads figures from the index when this scope still matches the current enabled runtimes/sources. */
  read(input: UsageReadInput): Effect.Effect<UsageIndexFigures, HostOperationErrorAggregate>;
};

/**
 * The usage index: a derived cache of the native runtime history. A read brings it up to date
 * for a range and sums its daily rollup on one snapshot.
 */
export type UsageIndexPort = {
  /** Opens a read scope bound to the current local enabled-runtime state. */
  beginReadScope(): UsageIndexReadScope;
  /** Resolves distinct usage sources asynchronously across enabled and configured runtime profiles. */
  resolveSources(
    profiles: readonly RuntimeProfileSettings[],
  ): Effect.Effect<readonly UsageSourceLocation[]>;
  /** Updates the enabled and configured runtimes/sources on an active worker without starting one. */
  setEnabledRuntimes(
    runtimes: readonly RuntimeKind[],
    sourceIds?: readonly string[],
  ): Effect.Effect<void>;
  shutdown(): Effect.Effect<void>;
};
