import type { RunnerMediaRange } from "@openducktor/contracts/runner-link";
import { Data, type Effect } from "effect";
import type {
  HostOperationErrorAggregate,
  HostPathAccessErrorAggregate,
} from "../effect/host-errors";

export type FilesystemDirectoryEntry = {
  name: string;
  path: string;
};
export type OpenMediaFileStream = (
  input: RunnerMediaRange & { signal: AbortSignal },
) => Effect.Effect<AsyncIterable<Uint8Array>, HostOperationErrorAggregate>;
export type FilesystemStats = {
  isDirectory: boolean;
  isFile?: boolean;
  size?: number;
  mtimeMs?: number;
  mediaRevision?: string;
};
type FilesystemStatOptions = {
  followSymbolicLinks?: boolean;
  mediaRevision?: boolean;
};
export type FilesystemFileSnapshot = {
  bytes: Uint8Array;
  isFile: boolean;
  size: number;
  mtimeMs: number | null;
  revision: string;
};
export type FilesystemFileOperationErrorCode =
  | "io_failure"
  | "permission_denied"
  | "stale_revision"
  | "too_large"
  | "unavailable_file";
export class FilesystemFileOperationError extends Data.TaggedError("FilesystemFileOperationError")<{
  readonly code: FilesystemFileOperationErrorCode;
  readonly message: string;
  readonly path: string;
  readonly operation: "read_snapshot" | "replace";
  readonly cause?: unknown;
}> {}
export type FilesystemPort = {
  homeDirectory(): string | null;
  canonicalize(path: string): Effect.Effect<string, HostOperationErrorAggregate>;
  readDirectory(
    path: string,
  ): Effect.Effect<FilesystemDirectoryEntry[], HostOperationErrorAggregate>;
  readFileBytes(
    path: string,
    maxBytes: number,
  ): Effect.Effect<Uint8Array, HostOperationErrorAggregate>;
  readFileSnapshot(
    path: string,
    maxBytes: number,
  ): Effect.Effect<FilesystemFileSnapshot, FilesystemFileOperationError>;
  replaceFileBytes(input: {
    canonicalRootPath: string;
    path: string;
    expectedRevision: string;
    bytes: Uint8Array;
    maxCurrentBytes: number;
  }): Effect.Effect<FilesystemFileSnapshot, FilesystemFileOperationError>;
  stat(
    path: string,
    options?: FilesystemStatOptions,
  ): Effect.Effect<FilesystemStats, HostOperationErrorAggregate>;
  exists(path: string): Effect.Effect<boolean, HostPathAccessErrorAggregate>;
  join(...paths: string[]): string;
  relative(from: string, to: string): string;
  parent(path: string): string | null;
  /** Return the file-name extension, including its dot, or an empty string. */
  extension(path: string): string;
};
