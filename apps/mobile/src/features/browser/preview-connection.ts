import { createRunnerStreamClient } from "@openducktor/contracts";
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
  if (signal.aborted) return page.close();
  const stop = new AbortController();
  const closed = AbortSignal.any([signal, stop.signal]);
  const end = () => stop.abort();
  closed.addEventListener("abort", () => page.close(), { once: true });
  const stream = createRunnerStreamClient(closed);
  let pending = 0;
  let writes = Promise.resolve();
  let ending = false;
  let failure: Error | undefined;
  function fail(cause: unknown) {
    if (closed.aborted) return;
    failure = cause instanceof Error ? cause : new Error("The preview connection failed.");
    end();
  }
  const receive = (bytes: Uint8Array) => {
    if (closed.aborted || ending) return;
    try {
      const frame = stream.receive(bytes);
      if (frame.type === "credit") return;
      if (frame.type === "end") {
        ending = true;
        void writes.then(end);
        return;
      }
      const { body } = frame;
      pending += body.length;
      if (pending > 8 * 1024 * 1024) throw new Error("The preview cannot keep up with the runner.");
      writes = writes
        .then(() => page.write(body))
        .then(() => {
          pending -= body.length;
        })
        .catch(fail);
    } catch (cause) {
      fail(cause);
    }
  };
  try {
    if (!host.connectRunnerStream) throw new Error("Update the server to open local previews.");
    const resource = await previewDestination(page, webKitHost);
    const socket = await host.connectRunnerStream(closed, receive, () => {
      if (!ending) fail(new Error("The preview connection closed unexpectedly."));
    });
    await socket.send(stream.open(runnerId, resource));
    let connected = false;
    while (!closed.aborted && !ending) {
      const limit = await stream.waitForCredit();
      if (!limit) break;
      if (!connected) await page.write(previewConnected);
      const data =
        !connected && webKitHost ? await webKitRequest(page, limit) : await page.read(limit);
      connected = true;
      if (!data || closed.aborted || ending) break;
      await stream.write(data, (bytes) => socket.send(bytes));
    }
    if (ending) await writes;
  } catch (cause) {
    if (!closed.aborted) throw cause;
  } finally {
    end();
  }
  if (failure) throw failure;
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
