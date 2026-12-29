import { randomUUID } from "node:crypto";
import {
  type HostCommandInputRecord,
  MEDIA_PREVIEW_PATH,
  workspaceFileDownloadInputSchema,
  workspaceFileDownloadSchema,
  workspaceTextFileReadInputSchema,
  workspaceTextFileReadResultSchema,
  type WorkspaceTextFileReadResult,
} from "@openducktor/contracts";
import type { EffectNodeHostCommandRouter } from "@openducktor/host";
import { Effect } from "effect";
import type { z } from "zod";
import type { HostChannelOptions } from "./host-channel";

const MAX_MEDIA_PREVIEWS_PER_CHANNEL = 128;

type Media = Extract<WorkspaceTextFileReadResult, { kind: "media" }>;
/** A file that a lease streams: a media preview or a download. */
type StreamFile = Pick<Media, "rootPath" | "relativePath" | "revision" | "size"> & { mime: string };
type Range = { start: number; end: number };

function byteRange(header: string | null, size: number): Range | null {
  if (header === null) return { start: 0, end: size - 1 };
  // An empty file has no byte to put in a range.
  if (size === 0) return null;
  const match = /^bytes=(\d*)-(\d*)$/i.exec(header.trim());
  if (!match || (!match[1] && !match[2])) return null;
  if (!match[1]) {
    const suffix = Number(match[2]);
    return suffix > 0 ? { start: Math.max(0, size - suffix), end: size - 1 } : null;
  }
  const start = Number(match[1]);
  const end = match[2] ? Math.min(Number(match[2]), size - 1) : size - 1;
  return start <= end ? { start, end } : null;
}

type Lease = {
  runnerId: string;
  /** `""` marks a native client, which sends neither `Origin` nor `Sec-Fetch-Site`. */
  origin: string;
  signal: AbortSignal;
  read: (signal: AbortSignal) => Promise<StreamFile | null>;
};

const DOWNLOAD_COMMAND = "filesystem_prepare_file_download";

/** One registry per listener. Each channel owns its media URLs until it closes. */
export function createMediaPreviews(streamMedia: EffectNodeHostCommandRouter["streamMedia"]) {
  const leases = new Map<string, Lease>();
  function attach(options: HostChannelOptions, origin: string, stops: Set<() => void>) {
    const owned = new Map<string, string>();
    const controller = new AbortController();
    const lifetime = options.signal
      ? AbortSignal.any([controller.signal, options.signal])
      : controller.signal;
    stops.add(() => {
      controller.abort();
      for (const id of owned.values()) leases.delete(id);
      owned.clear();
    });
    /**
     * Gives a stream ID to one file revision. Each stream request runs the command again, parses
     * its result with `schema`, and `toFile` gives the file only while it keeps that revision.
     */
    const lease = <Result>(
      command: string,
      input: HostCommandInputRecord & { runnerId: string },
      revision: string,
      schema: z.ZodType<Result>,
      toFile: (result: Result) => StreamFile | null,
    ): string => {
      const key = JSON.stringify([command, input, revision]);
      const streamId = owned.get(key) ?? randomUUID();
      owned.delete(key);
      owned.set(key, streamId);
      if (owned.size > MAX_MEDIA_PREVIEWS_PER_CHANNEL) {
        const first = owned.entries().next().value;
        if (first) {
          owned.delete(first[0]);
          leases.delete(first[1]);
        }
      }
      leases.set(streamId, {
        runnerId: input.runnerId,
        origin: origin === "file://" ? "null" : origin,
        signal: lifetime,
        async read(signal) {
          if (options.refusal()) return null;
          const current = await options.invoke(command, input, signal);
          if (!("result" in current)) return null;
          const file = toFile(schema.parse(current.result));
          return file?.revision === revision ? file : null;
        },
      });
      return streamId;
    };
    const invoke: HostChannelOptions["invoke"] = async (command, args, signal) => {
      const reply = await options.invoke(command, args, signal);
      if (!("result" in reply) || lifetime.aborted) return reply;
      if (command === DOWNLOAD_COMMAND) {
        const metadata = workspaceFileDownloadSchema.parse(reply.result);
        const input = workspaceFileDownloadInputSchema.parse(args);
        const streamId = lease(
          command,
          input,
          metadata.revision,
          workspaceFileDownloadSchema,
          (file) => ({ ...file, mime: "application/octet-stream" }),
        );
        return { result: { ...metadata, streamId } };
      }
      if (command !== "filesystem_read_text_file" || args.mediaPreview !== true) return reply;
      const metadata = workspaceTextFileReadResultSchema.parse(reply.result);
      if (metadata.kind !== "media") return reply;
      const { readContext: _context, ...input } = workspaceTextFileReadInputSchema.parse(args);
      const streamId = lease(
        command,
        input,
        metadata.revision,
        workspaceTextFileReadResultSchema,
        (file) => (file.kind === "media" ? file : null),
      );
      return { result: { ...metadata, streamId } };
    };
    return invoke;
  }

  async function serve(request: Request, path: string): Promise<Response> {
    const lease = leases.get(path.slice(MEDIA_PREVIEW_PATH.length));
    const origin = request.headers.get("origin");
    const fetchSite = request.headers.get("sec-fetch-site");
    const sameOrigin =
      !origin && fetchSite === "same-origin" && lease?.origin === new URL(request.url).origin;
    // Browsers always send `Sec-Fetch-Site`, so they cannot use a native client lease.
    const native = lease?.origin === "" && origin === null && fetchSite === null;
    if (!lease || lease.signal.aborted || (!sameOrigin && !native && origin !== lease.origin))
      return new Response(null, { status: 404 });
    const headers = new Headers({
      "cache-control": "private, no-store, no-transform",
      "x-content-type-options": "nosniff",
      "content-security-policy": "default-src 'none'; sandbox",
      "accept-ranges": "bytes",
      "access-control-allow-origin": lease.origin,
      "access-control-allow-credentials": "true",
      vary: "Origin",
    });
    const reject = (status: number) => new Response(null, { status, headers });
    if (request.method !== "GET" && request.method !== "HEAD") return reject(405);
    const signal = AbortSignal.any([request.signal, lease.signal]);
    const file = await lease.read(signal);
    if (!file || signal.aborted) return reject(410);
    const header = request.headers.get("range");
    const range = byteRange(header, file.size);
    if (!range) {
      headers.set("content-range", `bytes */${file.size}`);
      return reject(416);
    }
    const { start, end } = range;
    let body: ReadableStream<Uint8Array> | null = null;
    if (request.method === "GET" && file.size > 0) {
      const { rootPath, relativePath, revision } = file;
      const { readable, writable } = new TransformStream<Uint8Array, Uint8Array>();
      const writer = writable.getWriter();
      const cancelled = new AbortController();
      void writer.closed.catch(() => cancelled.abort());
      // Wait for the runner to open the checked revision before committing the HTTP status.
      const opened = Promise.withResolvers<boolean>();
      const transfer = streamMedia(
        lease.runnerId,
        { rootPath, relativePath, revision, start, end },
        (bytes) => {
          opened.resolve(true);
          return writer.write(bytes);
        },
      );
      void Effect.runPromise(transfer, { signal: AbortSignal.any([signal, cancelled.signal]) })
        .then(() => writer.close())
        .catch((cause) => {
          opened.resolve(false);
          return writer.abort(cause);
        });
      if (!(await opened.promise)) return reject(410);
      body = readable;
    }
    headers.set("content-type", file.mime);
    headers.set("content-length", String(end - start + 1));
    if (header !== null) headers.set("content-range", `bytes ${start}-${end}/${file.size}`);
    return new Response(body, { status: header === null ? 200 : 206, headers });
  }
  return { attach, serve };
}

export type MediaPreviews = ReturnType<typeof createMediaPreviews>;
