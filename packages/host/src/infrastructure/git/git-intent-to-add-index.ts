import { createHash } from "node:crypto";
import type { GitObjectFormat } from "./git-object-format";

const REGULAR_FILE_MODE = 0o100644;
/** The size, times, device, and owner fields of an entry. Zeros mean that Git has no cached state. */
const STAT_BYTES = 40;
const MODE_OFFSET = 24;
const EXTENDED_FLAG = 0x4000;
const INTENT_TO_ADD_FLAG = 0x2000;
const MAX_NAME_LENGTH = 0xfff;

/**
 * Writes a Git index, version 3, that holds each path as an intent-to-add entry, as `git add -N`
 * does. `git diff` shows such an entry as a new file and reads its mode and content from the working
 * tree. `git add` itself can run hooks and write a shared index into the repository.
 * [Format](https://git-scm.com/docs/gitformat-index)
 */
export const encodeIntentToAddIndex = (
  paths: readonly string[],
  objectFormat: GitObjectFormat,
): Buffer => {
  const emptyBlobOid = createHash(objectFormat).update("blob 0\0").digest();
  const flagsOffset = STAT_BYTES + emptyBlobOid.length;
  const nameOffset = flagsOffset + 4;
  const header = Buffer.alloc(12);
  header.write("DIRC");
  header.writeUInt32BE(3, 4);
  header.writeUInt32BE(paths.length, 8);
  const entries = paths
    .map((entryPath) => Buffer.from(entryPath))
    .sort(Buffer.compare)
    .map((name) => {
      // One to eight NUL bytes end the name and align the entry to eight bytes.
      const entry = Buffer.alloc((nameOffset + name.length + 8) & ~7);
      entry.writeUInt32BE(REGULAR_FILE_MODE, MODE_OFFSET);
      emptyBlobOid.copy(entry, STAT_BYTES);
      entry.writeUInt16BE(EXTENDED_FLAG | Math.min(name.length, MAX_NAME_LENGTH), flagsOffset);
      entry.writeUInt16BE(INTENT_TO_ADD_FLAG, flagsOffset + 2);
      name.copy(entry, nameOffset);
      return entry;
    });
  const content = Buffer.concat([header, ...entries]);
  return Buffer.concat([content, createHash(objectFormat).update(content).digest()]);
};
