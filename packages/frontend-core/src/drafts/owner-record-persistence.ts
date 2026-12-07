import type { StoreApi } from "zustand/vanilla";
import type { ClientStorage } from "../platform/client-storage";
import type { ScheduleTask } from "../lib/scheduling";
import type { OwnerRecordCodec } from "./owner-record-storage";

export type OwnerRecordWarning = "oversized" | "storage_unavailable";

type OwnerEntry = {
  version: number;
  persistedVersion: number;
  cancelMaxFlush: (() => void) | null;
  cancelTrailingFlush: (() => void) | null;
};

const MAX_WAIT_MS = 2_000;
const TRAILING_WAIT_MS = 1_000;

/**
 * Saves the items of each owner of a pending item store. Writes wait until the owner is quiet for
 * one second, and at most two seconds. The first read starts one background cleanup pass of the
 * namespace. A failed save sets a warning for its owner and keeps the items in memory.
 */
export type OwnerRecordPersistence<Item> = {
  /** Reads the saved items of the owner, or null when it has none. It sets a warning on failure. */
  read: (ownerKey: string) => { items: Item[]; updatedAt: number } | null;
  /** Saves the owner after a short wait. */
  markChanged: (ownerKey: string) => void;
  /** Saves the owner now. */
  markChangedNow: (ownerKey: string) => void;
  /** Saves every owner with unsaved changes. */
  flush: () => void;
  /** Saves every owner with unsaved changes, and throws when one could not be saved. */
  saveAll: () => void;
  /** Cancels pending writes and the cleanup. Unsaved items stay in memory. */
  dispose: () => void;
};

export const createOwnerRecordPersistence = <Item>({
  storage,
  codec,
  schedule,
  readItems,
  setWarning,
  reportError,
  messages,
}: {
  storage: ClientStorage;
  codec: OwnerRecordCodec<Item>;
  schedule: ScheduleTask;
  /** The items of the owner that its record must hold now. */
  readItems: (ownerKey: string) => Item[];
  setWarning: (ownerKey: string, warning: OwnerRecordWarning | null) => void;
  reportError: (error: Error) => void;
  messages: { tooLarge: string; saveFailed: string; cleanupFailed: string };
}): OwnerRecordPersistence<Item> => {
  const entries = new Map<string, OwnerEntry>();
  let cleanupStarted = false;
  let cancelCleanup: (() => void) | null = null;

  const report = (cause: unknown): void => {
    reportError(cause instanceof Error ? cause : new Error(String(cause)));
  };

  const startCleanup = (): void => {
    if (cleanupStarted) return;
    cleanupStarted = true;
    const cleanup = codec.prune({ storage });
    const run = (): void => {
      cancelCleanup = null;
      try {
        if (!cleanup.next().done) cancelCleanup = schedule(run, 0);
      } catch (error) {
        report(new Error(messages.cleanupFailed, { cause: error }));
      }
    };
    cancelCleanup = schedule(run, 0);
  };

  const entryOf = (ownerKey: string): OwnerEntry => {
    let entry = entries.get(ownerKey);
    if (!entry) {
      entry = { version: 0, persistedVersion: 0, cancelMaxFlush: null, cancelTrailingFlush: null };
      entries.set(ownerKey, entry);
    }
    return entry;
  };

  const clearTimers = (entry: OwnerEntry): void => {
    entry.cancelMaxFlush?.();
    entry.cancelMaxFlush = null;
    entry.cancelTrailingFlush?.();
    entry.cancelTrailingFlush = null;
  };

  /** Writes the owner now and sets its warning. Returns why it could not save, or null. */
  const flushOwner = (ownerKey: string): Error | null => {
    const entry = entries.get(ownerKey);
    if (!entry) return null;
    clearTimers(entry);
    const version = entry.version;
    try {
      const result = codec.write({
        storage,
        ownerKey,
        items: readItems(ownerKey),
        updatedAt: new Date().toISOString(),
      });
      const oversized = result.status === "oversized";
      setWarning(ownerKey, oversized ? "oversized" : null);
      // Oversized items stay unsaved, so each `saveAll` reports them until the user shortens them.
      if (oversized) return new Error(messages.tooLarge);
      entry.persistedVersion = version;
      return null;
    } catch (error) {
      setWarning(ownerKey, "storage_unavailable");
      report(error);
      return error instanceof Error ? error : new Error(String(error));
    }
  };

  const flushUnsaved = (): Error[] => {
    const failures: Error[] = [];
    for (const [ownerKey, entry] of entries) {
      if (entry.version === entry.persistedVersion) continue;
      const failure = flushOwner(ownerKey);
      if (failure) failures.push(failure);
    }
    return failures;
  };

  return {
    read: (ownerKey) => {
      try {
        const result = codec.read({ storage, ownerKey, now: new Date() });
        startCleanup();
        return result.status === "restored"
          ? { items: result.items, updatedAt: Date.parse(result.updatedAt) }
          : null;
      } catch (error) {
        setWarning(ownerKey, "storage_unavailable");
        report(error);
        return null;
      }
    },
    markChanged: (ownerKey) => {
      const entry = entryOf(ownerKey);
      entry.version += 1;
      entry.cancelMaxFlush ??= schedule(() => {
        flushOwner(ownerKey);
      }, MAX_WAIT_MS);
      entry.cancelTrailingFlush?.();
      entry.cancelTrailingFlush = schedule(() => {
        flushOwner(ownerKey);
      }, TRAILING_WAIT_MS);
    },
    markChangedNow: (ownerKey) => {
      entryOf(ownerKey).version += 1;
      flushOwner(ownerKey);
    },
    flush: () => {
      flushUnsaved();
    },
    saveAll: () => {
      const [failure] = flushUnsaved();
      if (failure) {
        throw new Error(`${messages.saveFailed} ${failure.message}`, { cause: failure });
      }
    },
    dispose: () => {
      cancelCleanup?.();
      cancelCleanup = null;
      for (const entry of entries.values()) clearTimers(entry);
    },
  };
};

/** The part of a pending item store that holds the save warnings. */
type OwnerWarningState = { persistenceWarningsByOwner: Record<string, OwnerRecordWarning> };

/** Sets or clears one owner warning in a store. The state stays the same when nothing changed. */
export const setOwnerWarning = <State extends OwnerWarningState>(
  store: StoreApi<State>,
  ownerKey: string,
  warning: OwnerRecordWarning | null,
): void =>
  store.setState((state) => {
    const warnings = state.persistenceWarningsByOwner;
    if ((warnings[ownerKey] ?? null) === warning) return state;
    const persistenceWarningsByOwner = { ...warnings };
    if (warning === null) delete persistenceWarningsByOwner[ownerKey];
    else persistenceWarningsByOwner[ownerKey] = warning;
    return { ...state, persistenceWarningsByOwner };
  });
