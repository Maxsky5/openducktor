import { createHash } from "node:crypto";
import { constants, type BigIntStats } from "node:fs";
import { access, lstat, open, readdir, realpath, stat } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { Effect } from "effect";
import { z } from "zod";
import { toHostOperationError, toHostPathStatError } from "../../effect/host-errors";
import {
  type FilesystemDirectoryEntry,
  FilesystemFileOperationError,
  type FilesystemFileSnapshot,
  type FilesystemPort,
} from "../../ports/filesystem-port";
import { readBoundedFileBytes } from "./bounded-file-read";
import { conditionallyReplaceOpenFile } from "./conditional-file-replace";

// POSIX FIFOs must not block open before the descriptor type can be checked.
const NONBLOCKING_OPEN_FLAG = process.platform === "win32" ? 0 : constants.O_NONBLOCK;

// Windows file IDs are 64-bit and can pass Number.MAX_SAFE_INTEGER, so two files can get one
// Number. The file identity uses bigint stats.
const revisionForMedia = (metadata: BigIntStats): string =>
  createHash("sha256")
    .update(
      [metadata.dev, metadata.ino, metadata.size, metadata.mtimeNs, metadata.ctimeNs].join(":"),
    )
    .digest("hex");

const revisionForFile = (bytes: Uint8Array, identity: { dev: bigint; ino: bigint }): string =>
  `sha256:${createHash("sha256").update(bytes).digest("hex")}:file:${identity.dev}:${identity.ino}`;

const nodeErrorSchema = z.object({ code: z.string() }).passthrough();
const nodeErrorCode = (cause: unknown): string | null => {
  const parsed = nodeErrorSchema.safeParse(cause);
  return parsed.success ? parsed.data.code : null;
};

const fileOperationError = (
  cause: unknown,
  operation: "read_snapshot" | "replace",
  inputPath: string,
): FilesystemFileOperationError => {
  if (cause instanceof FilesystemFileOperationError) return cause;
  const code = nodeErrorCode(cause);
  const operationCode =
    code === "ENOENT" || code === "ENOTDIR" || code === "EISDIR" || code === "ELOOP"
      ? "unavailable_file"
      : code === "EACCES" || code === "EPERM"
        ? "permission_denied"
        : "io_failure";
  return new FilesystemFileOperationError({
    code: operationCode,
    operation,
    path: inputPath,
    message: cause instanceof Error ? cause.message : String(cause),
    cause,
  });
};

const snapshotOpenFile = async (
  file: Awaited<ReturnType<typeof open>>,
  maxBytes: number,
  input: Pick<FilesystemFileOperationError, "path" | "operation">,
): Promise<FilesystemFileSnapshot> => {
  const metadata = await file.stat({ bigint: true });
  if (!metadata.isFile())
    throw new FilesystemFileOperationError({
      ...input,
      code: "unavailable_file",
      message: "The selected path is not a regular file. Select a regular file.",
    });
  const bytes = await readBoundedFileBytes(file, maxBytes);
  return {
    bytes,
    isFile: metadata.isFile(),
    size: Math.max(Number(metadata.size), bytes.byteLength),
    mtimeMs: Number(metadata.mtimeNs) / 1_000_000,
    revision: revisionForFile(bytes, metadata),
  };
};

const writeAllBytes = async (
  file: Awaited<ReturnType<typeof open>>,
  bytes: Uint8Array,
): Promise<void> => {
  let offset = 0;
  while (offset < bytes.byteLength) {
    const { bytesWritten } = await file.write(bytes, offset, bytes.byteLength - offset, offset);
    if (bytesWritten === 0) {
      throw new Error("The filesystem wrote zero bytes before the file was complete.");
    }
    offset += bytesWritten;
  }
};

const isContainedPath = (rootPath: string, targetPath: string): boolean => {
  const relativePath = path.relative(rootPath, targetPath);
  const leavesRoot = relativePath === ".." || relativePath.startsWith(`..${path.sep}`);
  return relativePath === "" || (!leavesRoot && !path.isAbsolute(relativePath));
};

const unavailableFile = (inputPath: string, message: string): FilesystemFileOperationError =>
  new FilesystemFileOperationError({
    code: "unavailable_file",
    operation: "replace",
    path: inputPath,
    message,
  });

const verifyOpenFileContainment = async (
  file: Awaited<ReturnType<typeof open>>,
  canonicalRootPath: string,
  inputPath: string,
): Promise<void> => {
  const currentCanonicalRoot = await realpath(canonicalRootPath);
  if (path.relative(currentCanonicalRoot, path.resolve(canonicalRootPath)) !== "") {
    throw unavailableFile(inputPath, "The workspace root changed after the file was loaded.");
  }
  if (!isContainedPath(currentCanonicalRoot, path.resolve(inputPath))) {
    throw unavailableFile(inputPath, "The selected path is outside the workspace root.");
  }

  const canonicalTarget = await realpath(inputPath);
  if (!isContainedPath(currentCanonicalRoot, canonicalTarget)) {
    throw unavailableFile(inputPath, "The selected file moved outside the workspace root.");
  }
  if (path.relative(path.resolve(inputPath), canonicalTarget) !== "") {
    throw unavailableFile(inputPath, "The selected file moved after it was loaded.");
  }

  const [openedMetadata, targetMetadata] = await Promise.all([
    file.stat({ bigint: true }),
    stat(canonicalTarget, { bigint: true }),
  ]);
  if (openedMetadata.dev !== targetMetadata.dev || openedMetadata.ino !== targetMetadata.ino) {
    throw unavailableFile(inputPath, "The selected path changed while the file was opened.");
  }
};

/** The methods of `FilesystemPort` that only compute path text. They read no file. */
export const filesystemPathText: Pick<
  FilesystemPort,
  "join" | "relative" | "parent" | "extension"
> = {
  join: (...paths) => path.join(...paths),
  relative: (from, to) => path.relative(from, to),
  parent: (inputPath) => {
    const parentPath = path.dirname(inputPath);
    return parentPath === inputPath ? null : parentPath;
  },
  extension: (inputPath) => path.extname(inputPath),
};

export const createFilesystemAdapter = (): FilesystemPort => ({
  homeDirectory() {
    const home = homedir();
    return home.trim().length > 0 ? home : null;
  },
  canonicalize(inputPath) {
    return Effect.tryPromise({
      try: () => realpath(inputPath),
      catch: (cause) =>
        toHostOperationError(cause, "filesystem.canonicalize", {
          path: inputPath,
        }),
    });
  },
  readDirectory(inputPath) {
    return Effect.gen(function* () {
      const entries = yield* Effect.tryPromise({
        try: () => readdir(inputPath, { withFileTypes: true }),
        catch: (cause) =>
          toHostOperationError(cause, "filesystem.readDirectory", { path: inputPath }),
      });
      return entries.map((entry): FilesystemDirectoryEntry => ({
        name: entry.name,
        path: path.join(inputPath, entry.name),
      }));
    });
  },
  readFileBytes(inputPath, maxBytes) {
    return Effect.tryPromise({
      try: async () => {
        const file = await open(inputPath, "r");
        try {
          return await readBoundedFileBytes(file, maxBytes);
        } finally {
          await file.close();
        }
      },
      catch: (cause) =>
        toHostOperationError(cause, "filesystem.readFileBytes", {
          path: inputPath,
          maxBytes,
        }),
    });
  },
  readFileSnapshot(inputPath, maxBytes) {
    return Effect.tryPromise({
      try: async () => {
        const file = await open(inputPath, constants.O_RDONLY | NONBLOCKING_OPEN_FLAG);
        try {
          return await snapshotOpenFile(file, maxBytes, {
            path: inputPath,
            operation: "read_snapshot",
          });
        } finally {
          await file.close();
        }
      },
      catch: (cause) => fileOperationError(cause, "read_snapshot", inputPath),
    });
  },
  replaceFileBytes({
    canonicalRootPath,
    path: inputPath,
    expectedRevision,
    bytes,
    maxCurrentBytes,
  }) {
    return Effect.tryPromise({
      try: async () => {
        const file = await open(inputPath, constants.O_RDWR | NONBLOCKING_OPEN_FLAG);
        try {
          return await conditionallyReplaceOpenFile({
            inputPath,
            expectedRevision,
            bytes,
            maxCurrentBytes,
            verifyEntry: () => verifyOpenFileContainment(file, canonicalRootPath, inputPath),
            snapshot: () =>
              snapshotOpenFile(file, maxCurrentBytes + 1, {
                path: inputPath,
                operation: "replace",
              }),
            truncate: () => file.truncate(0),
            write: (replacement) => writeAllBytes(file, replacement),
            sync: () => file.sync(),
          });
        } finally {
          await file.close();
        }
      },
      catch: (cause) => fileOperationError(cause, "replace", inputPath),
    });
  },
  stat(inputPath, options) {
    if (options?.mediaRevision) {
      return Effect.tryPromise({
        try: async () => {
          const metadata =
            options.followSymbolicLinks === false
              ? await lstat(inputPath, { bigint: true })
              : await stat(inputPath, { bigint: true });
          return {
            isDirectory: metadata.isDirectory(),
            isFile: metadata.isFile(),
            size: Number(metadata.size),
            mtimeMs: Number(metadata.mtimeMs),
            mediaRevision: revisionForMedia(metadata),
          };
        },
        catch: (cause) => toHostOperationError(cause, "filesystem.stat", { path: inputPath }),
      });
    }
    return Effect.gen(function* () {
      const metadata = yield* Effect.tryPromise({
        try: () => (options?.followSymbolicLinks === false ? lstat(inputPath) : stat(inputPath)),
        catch: (cause) =>
          toHostOperationError(cause, "filesystem.stat", {
            path: inputPath,
          }),
      });
      return {
        isDirectory: metadata.isDirectory(),
        isFile: metadata.isFile(),
        size: metadata.size,
        mtimeMs: metadata.mtimeMs,
      };
    });
  },
  exists(inputPath) {
    return Effect.tryPromise({
      try: () => access(inputPath),
      catch: (cause) => toHostPathStatError(cause, "filesystem.exists", inputPath),
    }).pipe(
      Effect.as(true),
      Effect.catchTag("HostPathNotFoundError", () => Effect.succeed(false)),
    );
  },
  ...filesystemPathText,
});

/** Stream the descriptor whose identity the runner checked, even if the path changes later. */
export const openMediaFileStream = (input: {
  rootPath: string;
  relativePath: string;
  revision: string;
  start: number;
  end: number;
  signal: AbortSignal;
}) =>
  Effect.tryPromise({
    try: async () => {
      const file = await open(
        path.join(input.rootPath, input.relativePath),
        constants.O_RDONLY | NONBLOCKING_OPEN_FLAG,
      );
      try {
        const metadata = await file.stat({ bigint: true });
        if (!metadata.isFile() || revisionForMedia(metadata) !== input.revision)
          throw new Error("The media file changed. Reopen the preview.");
        input.signal.throwIfAborted();
        return file.createReadStream({
          start: input.start,
          end: input.end,
          signal: input.signal,
          autoClose: true,
        });
      } catch (cause) {
        await file.close();
        throw cause;
      }
    },
    catch: (cause) =>
      toHostOperationError(cause, "filesystem.openMediaFileStream", { path: input.relativePath }),
  });
