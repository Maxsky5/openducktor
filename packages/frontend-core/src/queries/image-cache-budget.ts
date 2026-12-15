import { hashKey, type QueryClient, type QueryKey } from "@tanstack/react-query";

/**
 * Maximum total bytes of inactive (unobserved) cached image queries retained in TanStack Query per
 * host connection. Active images on screen are never evicted while observed.
 */
export const DEFAULT_IMAGE_CACHE_BUDGET_BYTES = 64 * 1024 * 1024;

/** Cached base64 image payload owned by a TanStack Query entry. */
export type CachedImageOwner =
  | { readonly mediaType: string; readonly bytesBase64: string }
  | { readonly mime: string; readonly base64: string };

type CachedImageBudgetEntry = {
  readonly queryHash: string;
  bytes: number;
  evictCallbacks: Set<() => void>;
};

type BudgetController = {
  budgetBytes: number;
  readonly entries: Map<string, CachedImageBudgetEntry>;
  readonly queryHashByOwner: WeakMap<CachedImageOwner, string>;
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
    queryHashByOwner: new WeakMap(),
  };
  controllersByClient.set(client, controller);
  const queryCache = client.getQueryCache();
  queryCache.subscribe((event) => {
    const queryHash = event.query.queryHash;
    const entry = controller.entries.get(queryHash);
    if (!entry) return;
    if (event.type === "removed") {
      controller.entries.delete(queryHash);
      runEvictCallbacks(entry);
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

const runEvictCallbacks = (entry: CachedImageBudgetEntry): void => {
  const callbacks = [...entry.evictCallbacks];
  entry.evictCallbacks.clear();
  for (const callback of callbacks) {
    callback();
  }
};

const pruneInactiveEntries = (client: QueryClient, controller: BudgetController): void => {
  const queryCache = client.getQueryCache();
  let inactiveBytes = 0;
  const inactive: CachedImageBudgetEntry[] = [];
  for (const entry of controller.entries.values()) {
    const query = queryCache.get(entry.queryHash);
    if (!query) {
      controller.entries.delete(entry.queryHash);
      runEvictCallbacks(entry);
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
    if (query) {
      // Removing the query triggers the `removed` cache event; clear callbacks after invoking once.
      runEvictCallbacks(entry);
      queryCache.remove(query);
    } else {
      runEvictCallbacks(entry);
    }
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
  owner?: CachedImageOwner,
): void => {
  const controller = ensureController(client);
  const queryHash = hashKey(queryKey);
  const normalizedBytes = Math.max(0, Math.round(bytes));
  const existing = controller.entries.get(queryHash);
  if (existing) {
    // A fresh fetch replaced the entry's bytes; release any object URLs bound to the previous payload.
    runEvictCallbacks(existing);
    existing.bytes = normalizedBytes;
    touchEntry(controller, existing);
  } else {
    controller.entries.set(queryHash, {
      queryHash,
      bytes: normalizedBytes,
      evictCallbacks: new Set(),
    });
  }
  if (owner) {
    controller.queryHashByOwner.set(owner, queryHash);
  }
  pruneInactiveEntries(client, controller);
};

/**
 * Registers a cleanup callback (such as `URL.revokeObjectURL`) that runs when `queryKey` is
 * evicted, replaced by a fresh read, or cleared from `client`.
 */
export const onCachedImageEvicted = (
  client: QueryClient,
  queryKey: QueryKey,
  callback: () => void,
): void => {
  const controller = ensureController(client);
  const queryHash = hashKey(queryKey);
  let entry = controller.entries.get(queryHash);
  if (!entry) {
    entry = { queryHash, bytes: 0, evictCallbacks: new Set() };
    controller.entries.set(queryHash, entry);
  }
  entry.evictCallbacks.add(callback);
};

/**
 * Registers a cleanup callback for a cached image payload object recorded via
 * `recordCachedImageBytes(..., owner)` so views do not need to thread query keys.
 */
export const onCachedImageOwnerEvicted = (
  client: QueryClient,
  owner: CachedImageOwner,
  callback: () => void,
): void => {
  const controller = ensureController(client);
  const queryHash = controller.queryHashByOwner.get(owner);
  if (!queryHash) return;
  const entry = controller.entries.get(queryHash);
  entry?.evictCallbacks.add(callback);
};
