import {
  encodeHostChannelBytesFrame,
  encodeHostChannelFrame,
  splitHostChannelFrame,
  streamSocketServerFrameSchema,
  STREAM_CHUNK_BYTES,
} from "@openducktor/contracts";
import {
  previewConnected,
  previewDestination,
  type PreviewSocket,
} from "@openducktor/frontend-core/browser/preview-tunnel";
import type { HostConnection } from "@openducktor/frontend-core/connection/host-connection";

type PageSocket = PreviewSocket & {
  read(limit: number): Promise<Uint8Array | null>;
  close(): void;
};

// Each accepted connection owns one admitted stream. The WebView never receives
// the pairing headers, the host URL or a JavaScript bridge.
export async function connectPreview(
  page: PageSocket,
  host: HostConnection,
  runnerId: string,
  signal: AbortSignal,
  webKitHost?: string,
) {
  if (!host.connectRunnerStream) throw new Error("Update the server to open local previews.");
  const stop = new AbortController();
  const closed = AbortSignal.any([signal, stop.signal]);
  const end = () => stop.abort();
  closed.addEventListener("abort", () => page.close(), { once: true });
  let credit = 0;
  let wake: (() => void) | undefined;
  let pending = 0;
  let writes = Promise.resolve();
  let ending = false;
  const finish = () => {
    ending = true;
    void writes.then(end);
  };
  const receive = (bytes: Uint8Array) => {
    if (closed.aborted || ending) return;
    try {
      const { header, body } = splitHostChannelFrame(bytes);
      const frame = streamSocketServerFrameSchema.parse(JSON.parse(header));
      if (frame.type === "credit") {
        credit += frame.bytes;
        wake?.();
      } else if (frame.type === "data" && body) {
        pending += body.length;
        if (pending > 8 * 1024 * 1024) return end();
        writes = writes
          .then(() => page.write(body))
          .then(() => {
            pending -= body.length;
          })
          .catch(end);
      } else finish();
    } catch {
      end();
    }
  };
  closed.addEventListener("abort", () => wake?.(), { once: true });
  try {
    closed.throwIfAborted();
    const resource = await previewDestination(page, webKitHost);
    const socket = await host.connectRunnerStream(closed, receive, finish);
    await socket.send(encodeHostChannelFrame({ type: "open", runnerId, resource }));
    let connected = false;
    let remainder: Uint8Array | undefined;
    while (!closed.aborted) {
      if (!credit)
        await new Promise<void>((resolve) => {
          wake = resolve;
        });
      if (closed.aborted) return;
      const limit = Math.min(STREAM_CHUNK_BYTES, credit);
      if (!connected) await page.write(previewConnected);
      const data =
        remainder ??
        (!connected && webKitHost ? await webKitRequest(page, limit) : await page.read(limit));
      connected = true;
      if (!data) return;
      const chunk = data.subarray(0, limit);
      remainder = data.length > limit ? data.subarray(limit) : undefined;
      credit -= chunk.length;
      await socket.send(encodeHostChannelBytesFrame({ type: "data" }, chunk));
    }
  } finally {
    end();
  }
}

// WebKit loads a reserved host because iOS bypasses proxies for localhost.
// Restore the HTTP authority for dev servers that check Host. Leave TLS,
// request bodies and upgraded sockets byte-for-byte intact.
async function webKitRequest(page: PageSocket, limit: number) {
  let data = await page.read(limit);
  if (!data || data[0] === 22) return data;
  let length = 0;
  let offset = 0;
  const close = "Connection: close\r\n";
  const buffer = new Uint8Array(limit + close.length);
  while (data) {
    buffer.set(data, length);
    length += data.length;
    for (; offset < length; offset++) {
      if (
        buffer[offset] !== 10 ||
        buffer[offset - 1] !== 13 ||
        buffer[offset - 2] !== 10 ||
        buffer[offset - 3] !== 13
      )
        continue;
      const body = offset + 1;
      // Preserve header bytes outside ASCII. The authority names have the same length.
      let header = "";
      for (let i = 0; i < body; i++) header += String.fromCharCode(buffer[i]!);
      let text = header
        .replace(
          /^(Host: *|(?:Origin|Referer): *https?:\/\/)odtp[.]test(?=[:/\r])/gim,
          "$1localhost",
        )
        .replace(/^Connection: *keep-alive\r$/im, "Connection: close\r");
      // Only the first request can be rewritten before the stream carries opaque bytes.
      if (!/^Connection:/im.test(text)) text = text.slice(0, -2) + close + "\r\n";
      if (text.length !== body) buffer.copyWithin(text.length, body, length);
      for (let i = 0; i < text.length; i++) buffer[i] = text.charCodeAt(i);
      return buffer.subarray(0, length - body + text.length);
    }
    if (length === limit) throw new Error("The preview request header is too large.");
    data = await page.read(limit - length);
  }
  return null;
}
