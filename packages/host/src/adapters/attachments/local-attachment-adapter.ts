import { mkdir, readdir, readFile, realpath, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Effect } from "effect";
import { toHostOperationError, toHostPathStatError } from "../../effect/host-errors";
import type { LocalAttachmentEntry, LocalAttachmentPort } from "../../ports/local-attachment-port";

const localAttachmentStageDirName = "openducktor-local-attachments";

export const queueAttachmentDirectory = (configRoot: string) =>
  path.join(configRoot, "message-queue-attachments");

export const createLocalAttachmentAdapter = (
  configRoot?: string,
  standaloneRunnerId?: string,
): LocalAttachmentPort => ({
  ...(configRoot && { queueDirectory: () => queueAttachmentDirectory(configRoot) }),
  stageDirectory() {
    // Embedded drafts use the original direct paths. Standalone directories are siblings so
    // neither the embedded runner nor a different profile owns their files.
    return path.join(
      os.tmpdir(),
      standaloneRunnerId
        ? `${localAttachmentStageDirName}-${standaloneRunnerId}`
        : localAttachmentStageDirName,
    );
  },
  joinPath(...segments) {
    return path.join(...segments);
  },
  relativePath(from, to) {
    return path.relative(from, to);
  },
  isAbsolutePath(inputPath) {
    return path.isAbsolute(inputPath);
  },
  canonicalizePath(inputPath) {
    return Effect.tryPromise({
      try: () => realpath(inputPath),
      catch: (cause) =>
        toHostOperationError(cause, "localAttachment.canonicalizePath", {
          path: inputPath,
        }),
    });
  },
  ensureDirectory(inputPath) {
    return Effect.tryPromise({
      try: () => mkdir(inputPath, { recursive: true, mode: 0o700 }),
      catch: (cause) =>
        toHostOperationError(cause, "localAttachment.ensureDirectory", { path: inputPath }),
    }).pipe(Effect.asVoid);
  },
  writeFile(inputPath, bytes) {
    return Effect.tryPromise({
      try: () => writeFile(inputPath, bytes, { flag: "wx", mode: 0o600 }),
      catch: (cause) =>
        toHostOperationError(cause, "localAttachment.writeFile", {
          path: inputPath,
        }),
    });
  },
  readDirectory(inputPath) {
    return Effect.gen(function* () {
      const entries = yield* Effect.tryPromise({
        try: () => readdir(inputPath, { withFileTypes: true }),
        catch: (cause) =>
          toHostOperationError(cause, "localAttachment.readDirectory", { path: inputPath }),
      });
      return entries
        .filter((entry) => entry.isFile())
        .map((entry): LocalAttachmentEntry => ({
          path: path.join(inputPath, entry.name),
          fileName: entry.name,
        }));
    });
  },
  modifiedTimeMs(inputPath) {
    return Effect.gen(function* () {
      const metadata = yield* Effect.tryPromise({
        try: () => stat(inputPath),
        catch: (cause) => toHostOperationError(cause, "localAttachment.modifiedTimeMs"),
      });
      return metadata.mtimeMs;
    });
  },
  exists(inputPath) {
    return Effect.tryPromise({
      try: () => stat(inputPath),
      catch: (cause) => toHostPathStatError(cause, "localAttachment.exists", inputPath),
    }).pipe(
      Effect.as(true),
      Effect.catchTag("HostPathNotFoundError", () => Effect.succeed(false)),
    );
  },
  fileInfo(inputPath) {
    return Effect.tryPromise({
      try: () => stat(inputPath),
      catch: (cause) => toHostPathStatError(cause, "localAttachment.fileInfo", inputPath),
    }).pipe(Effect.map((metadata) => ({ isFile: metadata.isFile(), byteSize: metadata.size })));
  },
  readFile(inputPath) {
    return Effect.tryPromise({
      try: () => readFile(inputPath),
      catch: (cause) =>
        toHostOperationError(cause, "localAttachment.readFile", { path: inputPath }),
    });
  },
});
