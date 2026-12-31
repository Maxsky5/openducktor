import { type QueryClient, queryOptions, replaceEqualDeep } from "@tanstack/react-query";
import { sameItems } from "../lib/same-items";

/**
 * The next list with the object of each record that did not change. A new or active record moves the
 * others to another place, so records match by key and not by place.
 */
const shareRecords = <T>(previous: T[], next: T[], keyOf: (record: T) => string): T[] => {
  const previousByKey = new Map(previous.map((record) => [keyOf(record), record]));
  const shared = next.map((record) => replaceEqualDeep(previousByKey.get(keyOf(record)), record));
  return sameItems(previous, shared) ? previous : shared;
};

/** Merge ordered record changes into list reads until TanStack Query commits each snapshot. */
export function createSessionListQueries<Update>() {
  const pendingReads = new WeakMap<QueryClient, Map<string, Set<Map<string, Update>>>>();
  // Pending commits are removed on cache commit or query cancellation.
  const snapshotCommits = new Map<unknown, () => unknown[]>();

  const sessionQueryOptions = <T>(
    queryKey: readonly string[],
    read: (client: QueryClient) => Promise<T[]>,
    applyUpdate: (records: T[], session: Update) => T[],
    keyOf: (record: T) => string,
  ) =>
    queryOptions<T[]>({
      queryKey,
      queryFn: async ({ client, signal }) => {
        let byKey = pendingReads.get(client);
        if (!byKey) {
          byKey = new Map();
          pendingReads.set(client, byKey);
        }
        const key = JSON.stringify(queryKey);
        let reads = byKey.get(key);
        if (!reads) {
          reads = new Set();
          byKey.set(key, reads);
        }
        const updates = new Map<string, Update>();
        reads.add(updates);
        let snapshot: T[] | undefined;
        const finish = (): void => {
          if (!reads.delete(updates)) return;
          if (reads.size === 0) byKey.delete(key);
          if (snapshot) snapshotCommits.delete(snapshot);
          signal.removeEventListener("abort", finish);
        };
        signal.addEventListener("abort", finish, { once: true });
        try {
          const records = await read(client);
          snapshot = [...records];
          if (signal.aborted) return snapshot;
          // Keep events through the query result's Promise handoff, until the cache commits it.
          snapshotCommits.set(snapshot, () => {
            let merged = records;
            for (const session of updates.values()) merged = applyUpdate(merged, session);
            finish();
            return merged;
          });
          return snapshot;
        } catch (cause) {
          finish();
          throw cause;
        }
      },
      structuralSharing: (previous, incoming) => {
        const commit = snapshotCommits.get(incoming);
        // SAFETY: TanStack Query gives only data of this query, and each write to it holds `T[]`.
        const [before, next] = [previous, commit ? commit() : incoming] as [T[] | undefined, T[]];
        return before ? shareRecords(before, next, keyOf) : next;
      },
      gcTime: Number.POSITIVE_INFINITY,
      staleTime: 0,
      retry: false,
    });

  function retainUpdate(
    client: QueryClient,
    queryKey: readonly string[],
    id: string,
    update: Update,
  ) {
    const reads = pendingReads.get(client)?.get(JSON.stringify(queryKey));
    for (const updates of reads ?? []) updates.set(id, update);
  }

  return { sessionQueryOptions, retainUpdate };
}
