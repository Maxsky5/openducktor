import { describe, expect, spyOn, test } from "bun:test";
import { createClientQueryClient } from "@openducktor/frontend-core/connection/client-query-client";
import {
  attachImageCacheBudget,
  recordCachedImageBytes,
} from "@openducktor/frontend-core/queries/image-cache-budget";
import {
  getCachedBase64ImageUrl,
  getCachedThumbnailImageUrl,
  retainCachedImageUrl,
  warmCachedBase64Image,
} from "./image-object-url";

describe("image-object-url", () => {
  test("reuses one blob URL per cached result object and revokes it on QueryCache eviction", () => {
    const createSpy = spyOn(URL, "createObjectURL");
    const revokeSpy = spyOn(URL, "revokeObjectURL");
    const client = createClientQueryClient();
    attachImageCacheBudget(client, 64);
    try {
      const keyA = ["local-image", "runner-1", "/a.png"] as const;
      const keyB = ["local-image", "runner-1", "/b.png"] as const;
      const resultA = { mediaType: "image/png", bytesBase64: "AAAA" };
      const resultB = { mediaType: "image/png", bytesBase64: "BBBB" };

      client.setQueryData(keyA, resultA);
      recordCachedImageBytes(client, keyA, 40);

      const url1 = getCachedBase64ImageUrl(resultA, resultA.mediaType, resultA.bytesBase64, {
        client,
        queryKey: keyA,
      });
      const url2 = getCachedBase64ImageUrl(resultA, resultA.mediaType, resultA.bytesBase64, {
        client,
        queryKey: keyA,
      });
      expect(url1).toStartWith("blob:");
      expect(url2).toBe(url1);
      expect(createSpy).toHaveBeenCalledTimes(1);

      // Exceeding budget evicts keyA and revokes its blob URL.
      client.setQueryData(keyB, resultB);
      recordCachedImageBytes(client, keyB, 40);
      expect(revokeSpy).toHaveBeenCalledWith(url1);
    } finally {
      client.clear();
      createSpy.mockRestore();
      revokeSpy.mockRestore();
    }
  });

  test("warms a downscaled thumbnail URL only for large raster images and revokes both URLs on eviction", async () => {
    const originalCreateImageBitmap = globalThis.createImageBitmap;
    const originalOffscreenCanvas = globalThis.OffscreenCanvas;
    let bitmapClosed = 0;

    class FakeOffscreenCanvas {
      width: number;
      height: number;
      constructor(width: number, height: number) {
        this.width = width;
        this.height = height;
      }
      getContext() {
        return {
          drawImage: () => {},
        };
      }
      async convertToBlob() {
        return new Blob(["thumb"], { type: "image/webp" });
      }
    }

    const fakeCreateImageBitmap = async (
      _source: ImageBitmapSource,
      options?: ImageBitmapOptions,
    ): Promise<ImageBitmap> => ({
      width: 576,
      height: options?.resizeHeight ?? 360,
      close: () => {
        bitmapClosed += 1;
      },
    });

    Object.defineProperty(globalThis, "createImageBitmap", {
      configurable: true,
      writable: true,
      value: fakeCreateImageBitmap,
    });
    Object.defineProperty(globalThis, "OffscreenCanvas", {
      configurable: true,
      writable: true,
      value: FakeOffscreenCanvas,
    });

    const revokeSpy = spyOn(URL, "revokeObjectURL");
    const client = createClientQueryClient();
    attachImageCacheBudget(client, 64);
    try {
      const largeKey = ["local-image", "runner-1", "/large.png"] as const;
      const smallKey = ["local-image", "runner-1", "/small.png"] as const;
      const svgKey = ["local-image", "runner-1", "/vector.svg"] as const;
      const large = { mediaType: "image/png", bytesBase64: "AAAA" };
      const small = { mediaType: "image/png", bytesBase64: "BBBB" };
      const svg = { mediaType: "image/svg+xml", bytesBase64: "CCCC" };

      client.setQueryData(largeKey, large);
      recordCachedImageBytes(client, largeKey, 40);

      const largeUrl = await warmCachedBase64Image(large, large.mediaType, large.bytesBase64, {
        height: 1680,
        eviction: { client, queryKey: largeKey },
      });
      const thumbUrl = getCachedThumbnailImageUrl(large);
      expect(largeUrl).toStartWith("blob:");
      expect(thumbUrl).toStartWith("blob:");
      expect(thumbUrl).not.toBe(largeUrl);
      expect(bitmapClosed).toBe(1);

      // Small raster images, unknown heights, and SVGs stay on their original URL.
      await warmCachedBase64Image(small, small.mediaType, small.bytesBase64, { height: 360 });
      expect(getCachedThumbnailImageUrl(small)).toBeUndefined();
      await warmCachedBase64Image(svg, svg.mediaType, svg.bytesBase64, { height: 1200 });
      expect(getCachedThumbnailImageUrl(svg)).toBeUndefined();
      expect(bitmapClosed).toBe(1);

      // Evicting the cached query revokes both the full-resolution URL and the thumbnail URL.
      client.setQueryData(smallKey, small);
      recordCachedImageBytes(client, smallKey, 40);
      expect(revokeSpy).toHaveBeenCalledWith(largeUrl);
      expect(revokeSpy).toHaveBeenCalledWith(thumbUrl);
      expect(getCachedThumbnailImageUrl(large)).toBeUndefined();

      client.setQueryData(svgKey, svg);
    } finally {
      client.clear();
      revokeSpy.mockRestore();
      Object.defineProperty(globalThis, "createImageBitmap", {
        configurable: true,
        writable: true,
        value: originalCreateImageBitmap,
      });
      Object.defineProperty(globalThis, "OffscreenCanvas", {
        configurable: true,
        writable: true,
        value: originalOffscreenCanvas,
      });
    }
  });

  test("preserves existing blob URLs when a refetch returns identical data and revokes them only when payload changes", async () => {
    const revokeSpy = spyOn(URL, "revokeObjectURL");
    const client = createClientQueryClient();
    attachImageCacheBudget(client, 1024);
    try {
      const key = ["local-image", "runner-1", "/same.png"] as const;
      let payload = "AAAA";

      const queryOptions = {
        queryKey: key,
        queryFn: async () => {
          const result = { mediaType: "image/png", bytesBase64: payload };
          recordCachedImageBytes(client, key, 40, result);
          await warmCachedBase64Image(result, result.mediaType, result.bytesBase64, {
            eviction: { client, queryKey: key },
          });
          return result;
        },
        staleTime: Infinity,
      };

      await client.fetchQuery(queryOptions);
      const firstData = client.getQueryData<{ mediaType: string; bytesBase64: string }>(key);
      if (!firstData) throw new Error("Expected firstData in cache.");
      const firstUrl = getCachedBase64ImageUrl(
        firstData,
        firstData.mediaType,
        firstData.bytesBase64,
        { client, queryKey: key },
      );

      // Refetching identical data retains `firstData` via TanStack Query structural sharing:
      // `firstUrl` must stay unrevoked.
      await client.invalidateQueries({ queryKey: key });
      await client.fetchQuery(queryOptions);
      const secondData = client.getQueryData<{ mediaType: string; bytesBase64: string }>(key);
      expect(secondData).toBe(firstData);
      expect(revokeSpy).not.toHaveBeenCalledWith(firstUrl);
      expect(
        getCachedBase64ImageUrl(secondData!, secondData!.mediaType, secondData!.bytesBase64, {
          client,
          queryKey: key,
        }),
      ).toBe(firstUrl);

      // Refetching modified bytes replaces the cached payload and revokes the superseded URL.
      payload = "BBBB";
      await client.invalidateQueries({ queryKey: key });
      await client.fetchQuery(queryOptions);
      const thirdData = client.getQueryData<{ mediaType: string; bytesBase64: string }>(key);
      if (!thirdData) throw new Error("Expected thirdData in cache.");
      expect(thirdData).not.toBe(firstData);
      expect(revokeSpy).toHaveBeenCalledWith(firstUrl);
      const thirdUrl = getCachedBase64ImageUrl(
        thirdData,
        thirdData.mediaType,
        thirdData.bytesBase64,
        { client, queryKey: key },
      );
      expect(thirdUrl).toStartWith("blob:");
      expect(thirdUrl).not.toBe(firstUrl);
      expect(revokeSpy).not.toHaveBeenCalledWith(thirdUrl);
    } finally {
      client.clear();
      revokeSpy.mockRestore();
    }
  });

  test("revokes owner-bound blob URLs when TanStack Query structural sharing publishes a new object", async () => {
    const revokeSpy = spyOn(URL, "revokeObjectURL");
    const client = createClientQueryClient();
    attachImageCacheBudget(client, 1024);
    try {
      type ImagePayload = {
        readonly kind: "image";
        readonly rootPath: string;
        readonly relativePath: string;
        readonly mime: string;
        readonly base64: string;
        readonly revision: string;
      };
      const key = [
        "filesystem",
        "text-file",
        "runner-1",
        "/repo",
        "shot.png",
        "image-preview",
      ] as const;
      let revision = 1;
      let lastRawResult: ImagePayload | null = null;

      const queryOptions = {
        queryKey: key,
        queryFn: async (): Promise<ImagePayload> => {
          const raw: ImagePayload = {
            kind: "image",
            rootPath: "/repo",
            relativePath: "shot.png",
            mime: "image/png",
            base64: revision === 1 ? "AAAA" : "BBBB",
            revision: `r${revision}`,
          };
          lastRawResult = raw;
          recordCachedImageBytes(client, key, 40, raw);
          return raw;
        },
        staleTime: Infinity,
      };

      await client.fetchQuery(queryOptions);
      const published1 = client.getQueryData<ImagePayload>(key);
      if (!published1) throw new Error("Expected published1 in cache.");
      const url1 = getCachedBase64ImageUrl(published1, published1.mime, published1.base64, {
        client,
      });

      revision = 2;
      await client.invalidateQueries({ queryKey: key });
      await client.fetchQuery(queryOptions);
      const published2 = client.getQueryData<ImagePayload>(key);
      if (!published2) throw new Error("Expected published2 in cache.");
      // TanStack Query's default `replaceEqualDeep` builds a new object distinct from `raw`.
      expect(published2).not.toBe(published1);
      expect(published2).not.toBe(lastRawResult!);
      expect(revokeSpy).toHaveBeenCalledWith(url1);

      const url2 = getCachedBase64ImageUrl(published2, published2.mime, published2.base64, {
        client,
      });
      expect(url2).toStartWith("blob:");
      expect(url2).not.toBe(url1);

      // Clearing or evicting the query must revoke `url2`, proving `published2` was registered.
      client.removeQueries({ queryKey: key });
      expect(revokeSpy).toHaveBeenCalledWith(url2);
    } finally {
      client.clear();
      revokeSpy.mockRestore();
    }
  });

  test("defers blob URL revocation while retained and revokes once the final retainer releases", () => {
    const revokeSpy = spyOn(URL, "revokeObjectURL");
    const client = createClientQueryClient();
    attachImageCacheBudget(client, 1024);
    try {
      const key = ["local-image", "runner-1", "/retained.png"] as const;
      const payload = { mediaType: "image/png", bytesBase64: "AAAA" };
      client.setQueryData(key, payload);
      recordCachedImageBytes(client, key, 40, payload);
      const url = getCachedBase64ImageUrl(payload, payload.mediaType, payload.bytesBase64, {
        client,
        queryKey: key,
      });

      const releaseFirst = retainCachedImageUrl(url);
      const releaseSecond = retainCachedImageUrl(url);
      client.removeQueries({ queryKey: key });
      expect(revokeSpy).not.toHaveBeenCalledWith(url);

      releaseFirst();
      releaseFirst();
      expect(revokeSpy).not.toHaveBeenCalledWith(url);

      releaseSecond();
      expect(revokeSpy).toHaveBeenCalledWith(url);
    } finally {
      client.clear();
      revokeSpy.mockRestore();
    }
  });
});
