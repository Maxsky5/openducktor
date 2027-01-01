import { createHash } from "node:crypto";
import { closeSync, createReadStream, openSync, readSync } from "node:fs";
import { open } from "node:fs/promises";
import { createZstdDecompress } from "node:zlib";
import type { UsageResumePoint } from "./usage-worker-protocol";

/** True for a line that the parser reads. It runs on every line, so it must stay cheap. */
export type UsageLineFilter = (line: Buffer) => boolean;

const DIGEST_BYTES = 256;
const CHUNK_BYTES = 1 << 20;

const digestOf = (bytes: Buffer): string => createHash("sha1").update(bytes).digest("hex");

/** Reads the bytes before `offset`, so a resume can confirm that the file kept its start. */
const readDigest = async (path: string, offset: number): Promise<string> => {
  const handle = await open(path, "r");
  try {
    const length = Math.min(offset, DIGEST_BYTES);
    const buffer = Buffer.alloc(length);
    const { bytesRead } = await handle.read(buffer, 0, length, offset - length);
    return digestOf(buffer.subarray(0, bytesRead));
  } finally {
    await handle.close();
  }
};

/** True when a resume can continue: the file still has the bytes that the last read saw. */
export const canResumeJsonl = async (path: string, resume: UsageResumePoint): Promise<boolean> =>
  (await readDigest(path, resume.offset)) === resume.digest;

/** Reads only up to the first line feed of a file, also of a compressed rollout. */
export const readFirstJsonlLine = async (
  path: string,
  compressed: boolean,
): Promise<Buffer | null> => {
  const file = createReadStream(path, { highWaterMark: 64 * 1024 });
  const source = compressed ? file.pipe(createZstdDecompress()) : file;
  if (compressed) file.on("error", (cause) => source.destroy(cause));
  const chunks: Buffer[] = [];
  try {
    // SAFETY: A file stream without an encoding and the zstd stream both yield Buffer chunks.
    for await (const chunk of source as AsyncIterable<Buffer>) {
      const end = chunk.indexOf(10);
      if (end >= 0) {
        chunks.push(chunk.subarray(0, end));
        return Buffer.concat(chunks);
      }
      chunks.push(chunk);
    }
    return chunks.length > 0 ? Buffer.concat(chunks) : null;
  } finally {
    file.destroy();
    source.destroy();
  }
};

/**
 * The bytes of a plain file from `offset`, in one buffer that each chunk reuses. A new buffer for
 * each megabyte of a large history costs more in garbage collection than the read itself.
 */
export function* plainChunks(
  path: string,
  offset: number,
  chunkBytes = CHUNK_BYTES,
): Generator<Buffer> {
  const file = openSync(path, "r");
  try {
    const buffer = Buffer.allocUnsafeSlow(chunkBytes);
    let position = offset;
    for (;;) {
      const length = readSync(file, buffer, 0, chunkBytes, position);
      if (length === 0) return;
      position += length;
      yield buffer.subarray(0, length);
    }
  } finally {
    closeSync(file);
  }
}

/** The decoded bytes of a compressed file. */
const decodedChunks = (path: string): AsyncIterable<Buffer> => {
  const file = createReadStream(path, { highWaterMark: CHUNK_BYTES });
  // Large output chunks decode several times faster than the 16 KiB default.
  const source = file.pipe(createZstdDecompress({ chunkSize: CHUNK_BYTES }));
  file.on("error", (cause) => source.destroy(cause));
  return source;
};

/**
 * Calls `onLine` with the bytes of each complete line from `offset`, so a parser can skip a line
 * before it decodes it. The bytes are valid only during the call. A last line without a line feed
 * is pending: the result offset stops before it, so a later read parses it once it is complete.
 * Lines that the filter rejects are skipped.
 */
export const readJsonlLines = async (
  path: string,
  input: { offset: number; compressed: boolean; filter: UsageLineFilter },
  onLine: (line: Buffer) => void,
): Promise<UsageResumePoint | null> => {
  // The start of a line that continues in the next chunk. Only that line is joined: a copy of each
  // whole chunk would double the memory traffic of a read.
  let carry: Buffer[] = [];
  let consumed = input.offset;
  const endLine = (line: Buffer) => {
    consumed += line.length + 1;
    if (line.length > 0 && input.filter(line)) onLine(line);
  };
  const readChunk = (chunk: Buffer) => {
    let start = 0;
    let end = chunk.indexOf(10);
    while (end >= 0) {
      const line = chunk.subarray(start, end);
      endLine(carry.length > 0 ? Buffer.concat([...carry, line]) : line);
      carry = [];
      start = end + 1;
      end = chunk.indexOf(10, start);
    }
    // The next chunk can reuse the memory of this one.
    if (start < chunk.length) carry.push(Buffer.from(chunk.subarray(start)));
  };
  if (input.compressed) {
    for await (const chunk of decodedChunks(path)) readChunk(chunk);
    // A compressed rollout never grows. Its last line is complete without a line feed.
    if (carry.length > 0) endLine(Buffer.concat(carry));
    return null;
  }
  for (const chunk of plainChunks(path, input.offset)) readChunk(chunk);
  return { offset: consumed, digest: await readDigest(path, consumed) };
};
