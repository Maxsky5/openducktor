import { browserScreenshotFolder } from "../browser/files/browser-screenshot-file-store";
import { mkdir, open, readFile, realpath, rm, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Effect } from "effect";
import { toHostOperationError, toHostPathStatError } from "../../effect/host-errors";
import type { LocalAttachmentPort } from "../../ports/local-attachment-port";

const localAttachmentStageDirName = "openducktor-local-attachments";

export const queueAttachmentDirectory = (configRoot: string) =>
  path.join(configRoot, "message-queue-attachments");

export const createLocalAttachmentAdapter = (
  configRoot?: string,
  standaloneRunnerId?: string,
): LocalAttachmentPort => ({
  ...(configRoot && {
    queueDirectory: () => queueAttachmentDirectory(configRoot),
    screenshotPath: (workspaceId: string, fileName: string) =>
      path.join(browserScreenshotFolder(configRoot, workspaceId), fileName),
  }),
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
      try: async () => {
        const file = await open(inputPath, "wx", 0o600);
        try {
          await file.writeFile(bytes).finally(() => file.close());
        } catch (cause) {
          await rm(inputPath, { force: true });
          throw cause;
        }
      },
      catch: (cause) =>
        toHostOperationError(cause, "localAttachment.writeFile", {
          path: inputPath,
        }),
    });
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
