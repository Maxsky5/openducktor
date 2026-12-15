import { describe, expect, spyOn, test } from "bun:test";
import { createClientQueryClient } from "@openducktor/frontend-core/connection/client-query-client";
import {
  attachImageCacheBudget,
  recordCachedImageBytes,
} from "@openducktor/frontend-core/queries/image-cache-budget";
import {
  getCachedBase64ImageUrl,
  getCachedThumbnailImageUrl,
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
});
