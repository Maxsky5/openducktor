import "@openducktor/frontend-core/queries/query-meta";
import { createRetainedResources } from "@openducktor/frontend-core/lib/retained-resources";
import { artifactQueryKeys } from "@openducktor/frontend-core/queries/artifacts";
import {
  type QueryClient,
  type QueryKey,
  type QueryMeta,
  queryOptions,
} from "@tanstack/react-query";
import { readDataUri } from "./data-uri";
import type { LocalFileSystem } from "./local-file-system";

/** A host resource, such as a task image, written to a device cache file for native views. */
export type ResourceFile = { uri: string; mediaType: string };
type ResourceBytes = { bytes: Uint8Array; headers: Readonly<Record<string, string>> };
export type ResourceRead = (signal: AbortSignal) => Promise<ResourceBytes>;
/** A resource that the host sends as base64 text, such as a generated image. */
export type Base64Resource = { base64: string; mediaType: string };
/** A device file that a read fills in parts, such as a task artifact or a downloaded file. */
export type PartFile = {
  uri: string;
  appendBase64: (base64: string) => Promise<void>;
  /** Adds raw bytes, such as a chunk of a download, so no chunk goes through base64. */
  appendBytes: (bytes: Uint8Array) => Promise<void>;
};

const CACHE_ROOT = "openducktor-resources";
const QUERY_ROOT = "mobile-resource-file";

const EXTENSIONS = new Map([
  ["image/png", ".png"],
  ["image/jpeg", ".jpg"],
  ["image/webp", ".webp"],
  ["image/gif", ".gif"],
  ["image/svg+xml", ".svg"],
  ["application/pdf", ".pdf"],
]);

/** Removes resource files that an earlier app run left behind. */
export const clearResourceCache = (fileSystem: LocalFileSystem): void => {
  fileSystem.removeDirectory(fileSystem.cacheUri([CACHE_ROOT]));
};

/**
 * Keeps resource bytes out of JavaScript memory. Each connection has its own folder; a file goes
 * away when its read leaves the query cache, and the folder goes away with the connection.
 */
export const createResourceFiles = (connectionKey: number, fileSystem: LocalFileSystem) => {
  const parts = [CACHE_ROOT, String(connectionKey)];
  const directory = fileSystem.cacheUri(parts);
  let next = 0;
  let directoryReady = false;
  let sharedCopy: string | null = null;
  const retained = createRetainedResources((uri) => fileSystem.removeFile(uri));
  const nextFile = (mediaType: string) => {
    if (!directoryReady) {
      fileSystem.createDirectory(directory);
      directoryReady = true;
    }
    next += 1;
    return fileSystem.cacheUri([...parts, `${next}${EXTENSIONS.get(mediaType) ?? ""}`]);
  };
  return {
    async write(bytes: Uint8Array, mediaType: string): Promise<ResourceFile> {
      const uri = nextFile(mediaType);
      await fileSystem.writeBytes(uri, bytes);
      return { uri, mediaType };
    },
    /** Decodes base64 text natively, so the decoded bytes never enter JavaScript memory. */
    async writeBase64({ base64, mediaType }: Base64Resource): Promise<ResourceFile> {
      const uri = nextFile(mediaType);
      await fileSystem.writeBase64(uri, base64, false);
      return { uri, mediaType };
    },
    /**
     * Creates an empty file with this name. Each file has its own folder, so the name stays the
     * stored file name, which the share sheet shows.
     */
    createPartFile(fileName: string): PartFile {
      next += 1;
      const part = String(next);
      const uri = fileSystem.cacheUri([...parts, part, fileName]);
      fileSystem.createDirectory(fileSystem.cacheUri([...parts, part]));
      fileSystem.createFile(uri);
      return {
        uri,
        appendBase64: (base64) => fileSystem.writeBase64(uri, base64, true),
        appendBytes: (bytes) => fileSystem.appendBytes(uri, bytes),
      };
    },
    /**
     * Keeps the copy of the latest Share file action, and removes the copy of the share before it.
     * The receiving app can read a copy after the share sheet closes, so the copy stays until then.
     */
    replaceSharedCopy(uri: string): void {
      if (sharedCopy !== null && sharedCopy !== uri) fileSystem.removeFile(sharedCopy);
      sharedCopy = uri;
    },
    /** The bytes of a file, for the text of a text artifact. */
    readBytes(uri: string): Promise<Uint8Array> {
      return fileSystem.readBytes(uri);
    },
    /**
     * Keeps a cached file on disk until the returned release callback runs, even if its query is
     * replaced or evicted while a viewer still holds the URI.
     */
    retain: retained.retain,
    remove: retained.remove,
    dispose(): void {
      directoryReady = false;
      sharedCopy = null;
      retained.clear();
      fileSystem.removeDirectory(directory);
    },
  };
};

export type ResourceFiles = ReturnType<typeof createResourceFiles>;

/**
 * Decodes a `data:` URI and writes it to a device cache file in `files`, or returns null when
 * the URI is not a valid data URI.
 */
export const writeDataUri = async (
  files: ResourceFiles,
  uri: string,
): Promise<ResourceFile | null> => {
  const decoded = readDataUri(uri);
  if (!decoded) return null;
  return "base64" in decoded
    ? files.writeBase64({ base64: decoded.base64, mediaType: decoded.mediaType })
    : files.write(new TextEncoder().encode(decoded.text), decoded.mediaType);
};

/** Shares the device cache file of the `data:` URI with this ID. */
export const dataUriFileQueryOptions = (files: ResourceFiles, id: string, uri: string) =>
  queryOptions({
    queryKey: [QUERY_ROOT, "data-uri", id],
    queryFn: async (): Promise<ResourceFile> => {
      const file = await writeDataUri(files, uri);
      if (!file) throw new Error("The content of this file is not valid. Send the file again.");
      return file;
    },
    staleTime: Infinity,
    retry: false,
    meta: { skipHostRecovery: true },
  });

const isFileRead = (queryKey: QueryKey): boolean =>
  queryKey[0] === QUERY_ROOT ||
  (queryKey[0] === artifactQueryKeys.all[0] && queryKey[1] === "file");

/**
 * Deletes the file of a read when the read leaves the query cache, or when a new read of a
 * changed artifact replaces it.
 */
export const watchResourceFileRemoval = (queryClient: QueryClient, files: ResourceFiles) => {
  const uris = new Map<string, string>();
  return queryClient.getQueryCache().subscribe((event) => {
    const { query } = event;
    if (!isFileRead(query.queryKey)) return;
    if (event.type !== "removed" && event.type !== "updated") return;
    const previous = uris.get(query.queryHash);
    const data = event.type === "removed" ? null : query.state.data;
    const uri = data && "uri" in data ? String(data.uri) : null;
    if (uri === previous) return;
    if (previous) files.remove(previous);
    if (uri) uris.set(query.queryHash, uri);
    else uris.delete(query.queryHash);
  });
};

/**
 * Shares one read of a resource that does not change. The file stays for the default inactive
 * cache time after its last view closes, so a row that scrolls back shows it without a new read.
 * Recovery does not refetch it.
 */
export const base64ResourceFileQueryOptions = (
  files: ResourceFiles,
  key: readonly string[],
  read: (signal: AbortSignal) => Promise<Base64Resource>,
  meta?: QueryMeta,
) =>
  queryOptions({
    queryKey: [QUERY_ROOT, ...key],
    queryFn: async ({ signal }): Promise<ResourceFile> => files.writeBase64(await read(signal)),
    staleTime: Infinity,
    retry: false,
    meta: { ...meta, skipHostRecovery: true },
  });

export const resourceFileQueryOptions = (
  files: ResourceFiles,
  key: readonly string[],
  read: ResourceRead,
) =>
  queryOptions({
    queryKey: [QUERY_ROOT, ...key],
    queryFn: async ({ signal }): Promise<ResourceFile> => {
      const resource = await read(signal);
      const mediaType = resource.headers["content-type"];
      if (!mediaType)
        throw new Error("The host sent this resource without a media type. Update the host.");
      return files.write(resource.bytes, mediaType.split(";")[0]?.trim() ?? mediaType);
    },
    staleTime: Infinity,
    retry: false,
    meta: { skipHostRecovery: true },
  });
