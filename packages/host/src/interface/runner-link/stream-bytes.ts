import type { RunnerStream } from "../../ports/runner-stream-port";

export const readStreamBytes = async (
  stream: RunnerStream,
  limit: number,
): Promise<Uint8Array<ArrayBuffer>> => {
  let size = 0;
  const chunks: Uint8Array[] = [];
  for (let chunk = await stream.read(); chunk; chunk = await stream.read()) {
    size += chunk.length;
    if (size > limit) throw new Error("The runner transfer exceeds the allowed size.");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks, size);
};
