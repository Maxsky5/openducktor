import { hashKey, type QueryClient, type QueryKey } from "@tanstack/react-query";

/**
 * Maximum total bytes of inactive (unobserved) cached image queries retained in TanStack Query per
 * host connection. Active images on screen are never evicted while observed.
 */
const IMAGE_CACHE_BUDGET_BYTES = 64 * 1024 * 1024;

type CachedImageBudgetEntry = {
  readonly queryHash: string;
  readonly bytes: number;
};

type BudgetController = {
  readonly entries: Map<string, CachedImageBudgetEntry>;
};

const controllersByClient = new WeakMap<QueryClient, BudgetController>();

const ensureController = (client: QueryClient): BudgetController => {
  const existing = controllersByClient.get(client);
  if (existing) return existing;
  const controller: BudgetController = { entries: new Map() };
  controllersByClient.set(client, controller);
  client.getQueryCache().subscribe((event) => {
    const queryHash = event.query.queryHash;
    const entry = controller.entries.get(queryHash);
    if (!entry) return;
    if (event.type === "removed") {
      controller.entries.delete(queryHash);
      return;
    }
    if (event.type === "observerAdded") {
      touchEntry(controller, entry);
      return;
    }
    if (event.type === "observerRemoved" && event.query.getObserversCount() === 0) {
      touchEntry(controller, entry);
      pruneInactiveEntries(client, controller);
    }
  });
  return controller;
};

const touchEntry = (controller: BudgetController, entry: CachedImageBudgetEntry): void => {
  controller.entries.delete(entry.queryHash);
  controller.entries.set(entry.queryHash, entry);
};

const pruneInactiveEntries = (client: QueryClient, controller: BudgetController): void => {
  const queryCache = client.getQueryCache();
  let inactiveBytes = 0;
  const inactive: CachedImageBudgetEntry[] = [];
  for (const entry of controller.entries.values()) {
    const query = queryCache.get(entry.queryHash);
    if (!query) {
      controller.entries.delete(entry.queryHash);
      continue;
    }
    if (query.getObserversCount() === 0) {
      inactiveBytes += entry.bytes;
      inactive.push(entry);
    }
  }
  if (inactiveBytes <= IMAGE_CACHE_BUDGET_BYTES) return;
  for (const entry of inactive) {
    if (inactiveBytes <= IMAGE_CACHE_BUDGET_BYTES) break;
    const query = queryCache.get(entry.queryHash);
    controller.entries.delete(entry.queryHash);
    inactiveBytes -= entry.bytes;
    if (query) queryCache.remove(query);
  }
};

/**
 * Records the decoded byte weight of a cached image query, updates its LRU position, and prunes
 * oldest inactive image queries when the connection's byte budget is exceeded.
 */
export const recordCachedImageBytes = (
  client: QueryClient,
  queryKey: QueryKey,
  bytes: number,
): void => {
  const controller = ensureController(client);
  touchEntry(controller, { queryHash: hashKey(queryKey), bytes });
  pruneInactiveEntries(client, controller);
};
