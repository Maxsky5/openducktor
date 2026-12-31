import {
  type BrowserViewServerMessage,
  type HostChannelError,
  type BrowserViewClientMessage,
  browserViewClientSchema,
  createBrowserViewReader,
  encodeBrowserViewFrame,
  encodeHostChannelBytesFrame,
  encodeHostChannelFrame,
  splitHostChannelFrame,
  streamSocketClientFrameSchema,
} from "@openducktor/contracts";
import type { HostConnection } from "../connection/host-connection";

/** The runner side of a live view. Use real frames in both directions. */
export function createBrowserViewStreams() {
  const streams: Array<{
    signal: AbortSignal;
    opened: Promise<void>;
    admit(): void;
    send(message: BrowserViewServerMessage, body?: Uint8Array): void;
    fail(error: HostChannelError): void;
    end(): void;
  }> = [];
  const input: BrowserViewClientMessage[] = [];
  const connectRunnerStream: NonNullable<HostConnection["connectRunnerStream"]> = async (
    signal,
    receive,
  ) => {
    const opened = Promise.withResolvers<void>();
    const read = createBrowserViewReader(4096);
    streams.push({
      signal,
      opened: opened.promise,
      admit: () => receive(encodeHostChannelFrame({ type: "credit", bytes: 4096 })),
      send: (message, body) =>
        receive(
          encodeHostChannelBytesFrame({ type: "data" }, encodeBrowserViewFrame(message, body)),
        ),
      fail: (error) => receive(encodeHostChannelFrame({ type: "failed", error })),
      end: () => receive(encodeHostChannelFrame({ type: "end" })),
    });
    return {
      clientId: "device",
      async send(frame) {
        const { header, body } = splitHostChannelFrame(frame);
        const message = streamSocketClientFrameSchema.parse(JSON.parse(header));
        if (message.type === "open") return opened.resolve();
        if (!body) throw new Error("Missing browser view data.");
        for (const part of read(body))
          input.push(browserViewClientSchema.parse(JSON.parse(part.header)));
      },
      close() {},
    };
  };
  return { connectRunnerStream, streams, input };
}
