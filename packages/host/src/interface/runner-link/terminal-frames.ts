import {
  TERMINAL_PROTOCOL_MAX_MESSAGE_BYTES,
  decodeTerminalProtocolFrame,
  encodeTerminalProtocolFrame,
  type TerminalProtocolFrame,
} from "@openducktor/contracts";
import type { RunnerStream } from "../../ports/runner-stream-port";

export const encodeTerminalStreamFrame = (frame: TerminalProtocolFrame) => {
  const data = encodeTerminalProtocolFrame(frame);
  const bytes = new Uint8Array(4 + data.byteLength);
  new DataView(bytes.buffer).setUint32(0, data.byteLength);
  bytes.set(data, 4);
  return bytes;
};

/** Terminal frame boundaries are independent of stream chunks and credit. */
export async function* readTerminalFrames(stream: RunnerStream) {
  const prefix = new Uint8Array(4);
  let frame: Uint8Array | null = null;
  let filled = 0;
  for (let chunk = await stream.read(); chunk; chunk = await stream.read()) {
    for (let offset = 0; offset < chunk.length;) {
      const target = frame ?? prefix;
      const count = Math.min(target.length - filled, chunk.length - offset);
      target.set(chunk.subarray(offset, offset + count), filled);
      filled += count;
      offset += count;
      if (filled !== target.length) continue;
      filled = 0;
      if (frame) {
        yield decodeTerminalProtocolFrame(frame);
        frame = null;
      } else {
        const size = new DataView(prefix.buffer).getUint32(0);
        if (size < 4 || size > TERMINAL_PROTOCOL_MAX_MESSAGE_BYTES)
          throw new Error("Invalid terminal frame size.");
        frame = new Uint8Array(size);
      }
    }
  }
  if (frame || filled) throw new Error("Incomplete terminal frame.");
}
