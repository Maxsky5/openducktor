import { describe, expect, mock, test } from "bun:test";
import { QueryClient, QueryObserver } from "@tanstack/react-query";
import {
  attachImageCacheBudget,
  onCachedImageEvicted,
  recordCachedImageBytes,
} from "./image-cache-budget";

describe("image-cache-budget", () => {
  test("evicts the least-recently-used inactive image entries when exceeding the byte budget and invokes eviction callbacks", () => {
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false, staleTime: Infinity, gcTime: 60_000 } },
    });
    attachImageCacheBudget(client, 100);
    const evictedA = mock(() => {});
    const evictedB = mock(() => {});
    const evictedC = mock(() => {});

    try {
      const keyA = ["local-image", "r1", "/a.png"] as const;
      const keyB = ["local-image", "r1", "/b.png"] as const;
      const keyC = ["local-image", "r1", "/c.png"] as const;

      client.setQueryData(keyA, { id: "a" });
      recordCachedImageBytes(client, keyA, 60);
      onCachedImageEvicted(client, keyA, evictedA);

      client.setQueryData(keyB, { id: "b" });
      recordCachedImageBytes(client, keyB, 40);
      onCachedImageEvicted(client, keyB, evictedB);

      // Both A and B fit within 100 bytes.
      expect(client.getQueryData(keyA)).toEqual({ id: "a" });
      expect(client.getQueryData(keyB)).toEqual({ id: "b" });

      // Adding C (50 bytes) pushes inactive total to 150 -> evicts oldest (A, 60 bytes), leaving B+C=90.
      client.setQueryData(keyC, { id: "c" });
      recordCachedImageBytes(client, keyC, 50);
      onCachedImageEvicted(client, keyC, evictedC);

      expect(client.getQueryData(keyA)).toBeUndefined();
      expect(client.getQueryData(keyB)).toEqual({ id: "b" });
      expect(client.getQueryData(keyC)).toEqual({ id: "c" });
      expect(evictedA).toHaveBeenCalledTimes(1);
      expect(evictedB).not.toHaveBeenCalled();
      expect(evictedC).not.toHaveBeenCalled();
    } finally {
      client.clear();
    }
    expect(evictedB).toHaveBeenCalledTimes(1);
    expect(evictedC).toHaveBeenCalledTimes(1);
  });

  test("never evicts an actively observed image query and refreshes LRU order on re-observation", () => {
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false, staleTime: Infinity, gcTime: 60_000 } },
    });
    attachImageCacheBudget(client, 100);
    const keyA = ["local-image", "r1", "/a.png"] as const;
    const keyB = ["local-image", "r1", "/b.png"] as const;
    const keyC = ["local-image", "r1", "/c.png"] as const;

    client.setQueryData(keyA, { id: "a" });
    recordCachedImageBytes(client, keyA, 70);
    const observerA = new QueryObserver(client, { queryKey: keyA, enabled: false });
    const unsubA = observerA.subscribe(() => {});

    try {
      client.setQueryData(keyB, { id: "b" });
      recordCachedImageBytes(client, keyB, 60);
      client.setQueryData(keyC, { id: "c" });
      recordCachedImageBytes(client, keyC, 60);

      // A is observed so it stays; B was oldest inactive and gets evicted to keep inactive <= 100.
      expect(client.getQueryData(keyA)).toEqual({ id: "a" });
      expect(client.getQueryData(keyB)).toBeUndefined();
      expect(client.getQueryData(keyC)).toEqual({ id: "c" });

      // Once A unsubscribes, inactive becomes C (60) + A (70) = 130; C is older than A (touched on observerAdded), so C evicts.
      unsubA();
      expect(client.getQueryData(keyA)).toEqual({ id: "a" });
      expect(client.getQueryData(keyC)).toBeUndefined();
    } finally {
      unsubA();
      client.clear();
    }
  });
});
