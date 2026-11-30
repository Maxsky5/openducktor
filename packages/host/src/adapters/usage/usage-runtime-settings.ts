import type { RuntimeKind } from "@openducktor/contracts";

export const sameRuntimeSet = (
  left: readonly RuntimeKind[],
  right: readonly RuntimeKind[],
): boolean => left.length === right.length && left.every((runtime) => right.includes(runtime));

export const matchesRuntimeSet = (
  expected: readonly RuntimeKind[],
  selection: { runtimes: readonly RuntimeKind[]; enabledRuntimes: readonly RuntimeKind[] },
): boolean =>
  sameRuntimeSet(expected, selection.enabledRuntimes) &&
  selection.runtimes.every((runtime) => expected.includes(runtime));

export type UsageReadAdmission =
  | { kind: "rejected" }
  | { kind: "admitted"; updatedRuntimes: RuntimeKind[] | null };

/**
 * Coordinates the host's authoritative enabled-runtime set across local settings commits and
 * asynchronous usage reads. A delayed read from an older version is rejected when it disagrees
 * with the current set, while a fresh read from the current version adopts external config edits.
 */
export const createUsageRuntimeSettingsGate = () => {
  let version = 0;
  let current: RuntimeKind[] | null = null;

  const commit = (runtimes: readonly RuntimeKind[]): RuntimeKind[] | null => {
    const next = [...runtimes];
    if (current !== null && sameRuntimeSet(current, next)) return null;
    current = next;
    version += 1;
    return next;
  };

  return {
    snapshotVersion: (): number => version,

    enabledRuntimes: (): readonly RuntimeKind[] | null => (current ? [...current] : null),

    /** Applies an authoritative local settings commit. Returns the new list when it changed. */
    applyLocalUpdate: (runtimes: readonly RuntimeKind[]): RuntimeKind[] | null => commit(runtimes),

    /** Applies an observed settings snapshot only when no local update ran since `observedVersion`. */
    syncObserved: (
      observedVersion: number,
      runtimes: readonly RuntimeKind[],
    ): RuntimeKind[] | null => (observedVersion === version ? commit(runtimes) : null),

    /**
     * Admits a read captured at `observedVersion`. Rejects delayed reads that disagree with the
     * current enabled set, and promotes external settings changes observed at the current version.
     */
    admitRead: (
      observedVersion: number,
      selection: { runtimes: readonly RuntimeKind[]; enabledRuntimes: readonly RuntimeKind[] },
    ): UsageReadAdmission => {
      if (!selection.runtimes.every((runtime) => selection.enabledRuntimes.includes(runtime))) {
        return { kind: "rejected" };
      }
      if (current !== null && matchesRuntimeSet(current, selection)) {
        return { kind: "admitted", updatedRuntimes: null };
      }
      if (observedVersion !== version) return { kind: "rejected" };
      return { kind: "admitted", updatedRuntimes: commit(selection.enabledRuntimes) };
    },
  };
};
