import { describe, expect, test } from "bun:test";
import { QueryClient, QueryObserver } from "@tanstack/react-query";
import { recordCachedImageBytes } from "./image-cache-budget";

/** The budget of a connection is 64 of these. */
const MB = 1024 * 1024;

describe("image-cache-budget", () => {
  test("evicts the least-recently-used inactive image entries when exceeding the byte budget", () => {
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false, staleTime: Infinity, gcTime: 60_000 } },
    });

    try {
      const keyA = ["local-image", "r1", "/a.png"] as const;
      const keyB = ["local-image", "r1", "/b.png"] as const;
      const keyC = ["local-image", "r1", "/c.png"] as const;

      client.setQueryData(keyA, { id: "a" });
      recordCachedImageBytes(client, keyA, 40 * MB);

      client.setQueryData(keyB, { id: "b" });
      recordCachedImageBytes(client, keyB, 24 * MB);

      // Both A and B fit within the budget.
      expect(client.getQueryData(keyA)).toEqual({ id: "a" });
      expect(client.getQueryData(keyB)).toEqual({ id: "b" });

      // Adding C pushes the inactive total to 96 MB -> evicts oldest (A, 40 MB), leaving B+C=56 MB.
      client.setQueryData(keyC, { id: "c" });
      recordCachedImageBytes(client, keyC, 32 * MB);

      expect(client.getQueryData(keyA)).toBeUndefined();
      expect(client.getQueryData(keyB)).toEqual({ id: "b" });
      expect(client.getQueryData(keyC)).toEqual({ id: "c" });
    } finally {
      client.clear();
    }
  });

  test("never evicts an actively observed image query and refreshes LRU order on re-observation", () => {
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false, staleTime: Infinity, gcTime: 60_000 } },
    });
    const keyA = ["local-image", "r1", "/a.png"] as const;
    const keyB = ["local-image", "r1", "/b.png"] as const;
    const keyC = ["local-image", "r1", "/c.png"] as const;

    client.setQueryData(keyA, { id: "a" });
    recordCachedImageBytes(client, keyA, 44 * MB);
    const observerA = new QueryObserver(client, { queryKey: keyA, enabled: false });
    const unsubA = observerA.subscribe(() => {});

    try {
      client.setQueryData(keyB, { id: "b" });
      recordCachedImageBytes(client, keyB, 40 * MB);
      client.setQueryData(keyC, { id: "c" });
      recordCachedImageBytes(client, keyC, 40 * MB);

      // A is observed so it stays; B was oldest inactive and gets evicted to keep the budget.
      expect(client.getQueryData(keyA)).toEqual({ id: "a" });
      expect(client.getQueryData(keyB)).toBeUndefined();
      expect(client.getQueryData(keyC)).toEqual({ id: "c" });

      // Once A unsubscribes, inactive becomes C (40 MB) + A (44 MB); C is older than A (touched on observerAdded), so C evicts.
      unsubA();
      expect(client.getQueryData(keyA)).toEqual({ id: "a" });
      expect(client.getQueryData(keyC)).toBeUndefined();
    } finally {
      unsubA();
      client.clear();
    }
  });
});
