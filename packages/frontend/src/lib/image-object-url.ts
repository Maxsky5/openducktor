import {
  type CachedImageOwner,
  onCachedImageEvicted,
  onCachedImageOwnerEvicted,
} from "@openducktor/frontend-core/queries/image-cache-budget";
import type { QueryClient, QueryKey } from "@tanstack/react-query";

const objectUrlByOwner = new WeakMap<CachedImageOwner, string>();
const boundClientsByOwner = new WeakMap<CachedImageOwner, WeakSet<QueryClient>>();

/** Decodes a base64 payload into raw bytes inside a Blob without building giant DOM `data:` URIs. */
export const base64ToBlob = (mediaType: string, base64: string): Blob => {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }
  return new Blob([bytes], { type: mediaType });
};

/**
 * Pre-decodes a `blob:` image off the main thread so its first paint in a strip, Markdown block,
 * panel preview, or lightbox renders from Chromium's decoded memory cache without a blank flash.
 */
const warmDecodedImage = (url: string): void => {
  if (!globalThis.Image) return;
  const probe = new globalThis.Image();
  probe.decoding = "async";
  probe.src = url;
  void probe.decode?.().catch(() => {});
};

/**
 * Returns a stable `blob:` object URL for a cached base64 image payload. The URL is created once
 * per result object, reused across thumbnails, Markdown, lightbox, filmstrip, and panel previews,
 * and revoked automatically when its TanStack Query entry is evicted or replaced.
 */
export const getCachedBase64ImageUrl = (
  owner: CachedImageOwner,
  mediaType: string,
  base64: string,
  eviction?: { client: QueryClient; queryKey?: QueryKey | undefined },
): string => {
  let url = objectUrlByOwner.get(owner);
  if (url === undefined) {
    const blob = base64ToBlob(mediaType, base64);
    // Revoked via `onCachedImageEvicted` when the owning QueryCache entry leaves cache.
    // react-doctor-disable-next-line react-doctor/no-create-object-url-without-revoke
    url = URL.createObjectURL(blob);
    objectUrlByOwner.set(owner, url);
    warmDecodedImage(url);
  }
  if (eviction) {
    let clients = boundClientsByOwner.get(owner);
    if (!clients) {
      clients = new WeakSet();
      boundClientsByOwner.set(owner, clients);
    }
    if (!clients.has(eviction.client)) {
      clients.add(eviction.client);
      const boundUrl = url;
      const revoke = () => {
        if (objectUrlByOwner.get(owner) === boundUrl) {
          objectUrlByOwner.delete(owner);
          URL.revokeObjectURL(boundUrl);
        }
      };
      if (eviction.queryKey) {
        onCachedImageEvicted(eviction.client, eviction.queryKey, revoke);
      } else {
        onCachedImageOwnerEvicted(eviction.client, owner, revoke);
      }
    }
  }
  return url;
};
