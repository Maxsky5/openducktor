import type { Effect } from "effect";
import type { HostError } from "../effect/host-errors";

/** Copies all files of a session folder to another runner as one tar stream. */
export type TransferFolderPort = {
  /**
   * A digest of the path, type, size, mode, modification time, and link target of each entry. It
   * fails and names an entry that a move cannot copy.
   */
  fingerprint(directory: string): Effect.Effect<string, HostError>;
  /** Writes the archive. A failure names the entry that it could not read. */
  send(
    directory: string,
    write: (chunk: Uint8Array) => Promise<void>,
    signal: AbortSignal,
  ): Promise<void>;
  /** Writes the entries of an archive into an empty folder. It never writes through a link. */
  receive(directory: string, chunks: AsyncIterable<Uint8Array>, signal: AbortSignal): Promise<void>;
};
