import type {
  BrowserViewClientMessage,
  BrowserViewServerMessage,
} from "./browser-channel-protocol";
import { encodeHostChannelFrame, splitHostChannelFrame } from "./host-channel-schemas";

export function encodeBrowserViewFrame(
  message: BrowserViewClientMessage | BrowserViewServerMessage,
  body?: Uint8Array,
): Uint8Array {
  // An empty text body includes the channel separator. Copy the picture directly after it.
  const header = encodeHostChannelFrame(message, body ? "" : undefined);
  const length = header.length + (body?.length ?? 0);
  const frame = new Uint8Array(4 + length);
  new DataView(frame.buffer).setUint32(0, length);
  frame.set(header, 4);
  if (body) frame.set(body, 4 + header.length);
  return frame;
}

/** Keep complete messages in the incoming chunk. Only split messages need a new buffer. */
export function createBrowserViewReader(maxBytes: number) {
  const prefix = new Uint8Array(4);
  let buffer = prefix;
  let used = 0;
  return function* read(chunk: Uint8Array) {
    while (chunk.length) {
      const n = Math.min(chunk.length, buffer.length - used);
      buffer.set(chunk.subarray(0, n), used);
      used += n;
      chunk = chunk.subarray(n);
      if (used < buffer.length) return;
      used = 0;
      if (buffer === prefix) {
        const length = new DataView(prefix.buffer).getUint32(0);
        if (length === 0 || length > maxBytes) throw new Error("Invalid browser view frame size.");
        if (chunk.length >= length) {
          yield splitHostChannelFrame(chunk.subarray(0, length));
          chunk = chunk.subarray(length);
        } else {
          buffer = new Uint8Array(length);
        }
      } else {
        const frame = splitHostChannelFrame(buffer);
        buffer = prefix;
        yield frame;
      }
    }
  };
}
