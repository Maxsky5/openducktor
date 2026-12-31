import { HostChannelRequestError, HostChannelProtocolError } from "./channel-requester";
import {
  encodeHostChannelBytesFrame,
  encodeHostChannelFrame,
  splitHostChannelFrame,
} from "./host-channel-schemas";
import {
  type ClientStreamResource,
  STREAM_CHUNK_BYTES,
  streamSocketServerFrameSchema,
} from "./runner-stream";

/** One ordered writer per stream. The transport owns its queue and cancels the writer on close. */
export function createRunnerStreamClient(signal: AbortSignal) {
  let credit = 0;
  let ended = false;
  let wake: (() => void) | undefined;
  const finish = () => {
    ended = true;
    wake?.();
    wake = undefined;
  };
  signal.addEventListener("abort", finish, { once: true });
  const waitForCredit = async () => {
    if (!credit && !ended && !signal.aborted) {
      await new Promise<void>((resolve) => {
        wake = resolve;
      });
    }
    return ended || signal.aborted ? 0 : Math.min(credit, STREAM_CHUNK_BYTES);
  };
  return {
    open(runnerId: string, resource: ClientStreamResource) {
      return encodeHostChannelFrame({ type: "open", runnerId, resource });
    },
    receive(bytes: Uint8Array) {
      const { header, body } = splitHostChannelFrame(bytes);
      const frame = streamSocketServerFrameSchema.parse(JSON.parse(header));
      if (frame.type === "data") {
        if (!body?.length || body.length > STREAM_CHUNK_BYTES)
          throw new HostChannelProtocolError("Invalid runner stream data.");
        return { type: frame.type, body };
      }
      if (body) throw new HostChannelProtocolError("Unexpected runner stream body.");
      if (frame.type === "credit") {
        credit += frame.bytes;
        wake?.();
        wake = undefined;
        return frame;
      }
      finish();
      if (frame.type === "failed") throw new HostChannelRequestError(frame.error);
      return frame;
    },
    waitForCredit,
    write(bytes: Uint8Array, send: (frame: Uint8Array) => void | Promise<void>) {
      let offset = 0;
      function flush(): void | Promise<void> {
        while (offset < bytes.length) {
          signal.throwIfAborted();
          if (ended) throw new Error("The runner stream ended.");
          if (!credit) return waitForCredit().then(flush);
          const size = Math.min(credit, STREAM_CHUNK_BYTES, bytes.length - offset);
          const chunk = bytes.subarray(offset, offset + size);
          credit -= size;
          offset += size;
          const sent = send(encodeHostChannelBytesFrame({ type: "data" }, chunk));
          if (sent) return offset === bytes.length ? sent : sent.then(flush);
        }
      }
      return flush();
    },
  };
}
