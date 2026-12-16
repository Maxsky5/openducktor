import { hashKey, type QueryClient, type QueryKey } from "@tanstack/react-query";

/**
 * Maximum total bytes of inactive (unobserved) cached image queries retained in TanStack Query per
 * host connection. Active images on screen are never evicted while observed.
 */
export const DEFAULT_IMAGE_CACHE_BUDGET_BYTES = 64 * 1024 * 1024;

type CachedImageBudgetEntry = {
  readonly queryHash: string;
  bytes: number;
};

type BudgetController = {
  budgetBytes: number;
  readonly entries: Map<string, CachedImageBudgetEntry>;
};

const controllersByClient = new WeakMap<QueryClient, BudgetController>();

const ensureController = (
  client: QueryClient,
  budgetBytes = DEFAULT_IMAGE_CACHE_BUDGET_BYTES,
): BudgetController => {
  const existing = controllersByClient.get(client);
  if (existing) return existing;
  const controller: BudgetController = {
    budgetBytes,
    entries: new Map(),
  };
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
  if (inactiveBytes <= controller.budgetBytes) return;
  for (const entry of inactive) {
    if (inactiveBytes <= controller.budgetBytes) break;
    const query = queryCache.get(entry.queryHash);
    controller.entries.delete(entry.queryHash);
    inactiveBytes -= entry.bytes;
    if (query) queryCache.remove(query);
  }
};

/** Attaches the bounded inactive image LRU cache controller to a QueryClient. */
export const attachImageCacheBudget = (
  client: QueryClient,
  budgetBytes = DEFAULT_IMAGE_CACHE_BUDGET_BYTES,
): void => {
  const controller = ensureController(client, budgetBytes);
  controller.budgetBytes = budgetBytes;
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
  const queryHash = hashKey(queryKey);
  const normalizedBytes = Math.max(0, Math.round(bytes));
  const existing = controller.entries.get(queryHash);
  if (existing) {
    existing.bytes = normalizedBytes;
    touchEntry(controller, existing);
  } else {
    controller.entries.set(queryHash, { queryHash, bytes: normalizedBytes });
  }
  pruneInactiveEntries(client, controller);
};
