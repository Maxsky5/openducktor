import { describe, expect, spyOn, test } from "bun:test";
import { createClientQueryClient } from "@openducktor/frontend-core/connection/client-query-client";
import {
  attachImageCacheBudget,
  recordCachedImageBytes,
} from "@openducktor/frontend-core/queries/image-cache-budget";
import { getCachedBase64ImageUrl } from "./image-object-url";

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
});
