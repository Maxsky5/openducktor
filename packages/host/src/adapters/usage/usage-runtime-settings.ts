import type { RuntimeKind } from "@openducktor/contracts";

const sameStringSet = (left: readonly string[], right: readonly string[]): boolean =>
  left.length === right.length && left.every((value) => right.includes(value));

export const sameNullableStringSet = (
  left: readonly string[] | null,
  right: readonly string[] | null,
): boolean => (left === null ? right === null : right !== null && sameStringSet(left, right));

export const sameRuntimeSet = (
  left: readonly RuntimeKind[],
  right: readonly RuntimeKind[],
): boolean => sameStringSet(left, right);

export const matchesRuntimeSet = (
  expected: readonly RuntimeKind[],
  selection: {
    runtimes: readonly RuntimeKind[];
    enabledRuntimes: readonly RuntimeKind[];
    sourceIds?: readonly string[];
    enabledSourceIds?: readonly string[];
  },
  expectedSourceIds?: readonly string[] | null,
): boolean => {
  if (
    !sameRuntimeSet(expected, selection.enabledRuntimes) ||
    !selection.runtimes.every((runtime) => expected.includes(runtime))
  ) {
    return false;
  }
  if (expectedSourceIds !== undefined && expectedSourceIds !== null) {
    const enabledSources = selection.enabledSourceIds ?? [];
    if (!sameStringSet(expectedSourceIds, enabledSources)) return false;
    if (selection.sourceIds && !selection.sourceIds.every((id) => expectedSourceIds.includes(id))) {
      return false;
    }
  }
  return true;
};

export type UsageReadAdmission =
  | { kind: "rejected" }
  | { kind: "admitted"; updatedRuntimes: RuntimeKind[] | null; updatedSourceIds: string[] | null };

/**
 * Coordinates the host's authoritative enabled-runtime and enabled-source set across local
 * settings commits and asynchronous usage reads. A delayed read from an older version is rejected
 * when it disagrees with the current set, while a fresh read from the current version adopts
 * external config edits.
 */
export const createUsageRuntimeSettingsGate = () => {
  let version = 0;
  let current: RuntimeKind[] | null = null;
  let currentSourceIds: string[] | null = null;

  const commit = (
    runtimes: readonly RuntimeKind[],
    sourceIds?: readonly string[],
  ): { runtimes: RuntimeKind[]; sourceIds: string[] | null } | null => {
    const nextRuntimes = [...runtimes];
    const nextSourceIds = sourceIds ? [...sourceIds] : null;
    if (
      current !== null &&
      sameRuntimeSet(current, nextRuntimes) &&
      sameNullableStringSet(currentSourceIds, nextSourceIds)
    ) {
      return null;
    }
    current = nextRuntimes;
    currentSourceIds = nextSourceIds;
    version += 1;
    return { runtimes: nextRuntimes, sourceIds: nextSourceIds };
  };

  return {
    snapshotVersion: (): number => version,

    enabledRuntimes: (): readonly RuntimeKind[] | null => (current ? [...current] : null),

    enabledSourceIds: (): readonly string[] | null =>
      currentSourceIds ? [...currentSourceIds] : null,

    /** Applies an authoritative local settings commit. Returns the new list when it changed. */
    applyLocalUpdate: (runtimes: readonly RuntimeKind[], sourceIds?: readonly string[]) =>
      commit(runtimes, sourceIds),

    /** Applies an observed settings snapshot only when no local update ran since `observedVersion`. */
    syncObserved: (
      observedVersion: number,
      runtimes: readonly RuntimeKind[],
      sourceIds?: readonly string[],
    ) => (observedVersion === version ? commit(runtimes, sourceIds) : null),

    /**
     * Admits a read captured at `observedVersion`. Rejects delayed reads that disagree with the
     * current enabled set, and promotes external settings changes observed at the current version.
     */
    admitRead: (
      observedVersion: number,
      selection: {
        runtimes: readonly RuntimeKind[];
        enabledRuntimes: readonly RuntimeKind[];
        sourceIds?: readonly string[];
        enabledSourceIds?: readonly string[];
      },
    ): UsageReadAdmission => {
      if (!selection.runtimes.every((runtime) => selection.enabledRuntimes.includes(runtime))) {
        return { kind: "rejected" };
      }
      if (
        selection.sourceIds &&
        selection.enabledSourceIds &&
        !selection.sourceIds.every((id) => selection.enabledSourceIds!.includes(id))
      ) {
        return { kind: "rejected" };
      }
      if (current !== null && matchesRuntimeSet(current, selection, currentSourceIds)) {
        return { kind: "admitted", updatedRuntimes: null, updatedSourceIds: null };
      }
      if (observedVersion !== version) return { kind: "rejected" };
      const committed = commit(selection.enabledRuntimes, selection.enabledSourceIds);
      return {
        kind: "admitted",
        updatedRuntimes: committed?.runtimes ?? null,
        updatedSourceIds: committed?.sourceIds ?? null,
      };
    },
  };
};
