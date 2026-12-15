import {
  type GitReadContext,
  imagePreviewMime,
  mediaPreviewMime,
  type WorkspaceTextFileReadResult,
  type WorkspaceFileScope,
  type WorkspaceTextFileReadInput,
  type WorkspaceTextFileWriteFailure,
  type WorkspaceTextFileWriteFailureCode,
  type WorkspaceTextFileWriteInput,
  type WorkspaceTextFileWriteResult,
  workspaceTextFileReadResultSchema,
  workspaceTextFileWriteInputSchema,
  workspaceTextFileWriteResultSchema,
} from "@openducktor/contracts";
import { Data, Effect } from "effect";
import { z } from "zod";
import { readImageDimensions } from "../attachments/image-dimensions";
import { HostValidationError, type HostValidationErrorAggregate } from "../../effect/host-errors";
import type {
  FilesystemFileOperationError,
  FilesystemFileSnapshot,
  FilesystemPort,
} from "../../ports/filesystem-port";
import type { MachineGitPort } from "../../ports/git-port";
import {
  canonicalizeContainedWorkspaceFile,
  canonicalizeWorkspaceRoot,
  loadWorkspaceFilePaths,
  WorkspaceFileAccessError,
  workspaceFileValidationError,
} from "./workspace-file-access";
import { requireRelativePath, toWorkspaceRelativeCanonicalGitPath } from "./workspace-files-paths";

export const MAX_WORKSPACE_TEXT_FILE_BYTES = 1024 * 1024;
const MAX_IMAGE_PREVIEW_BYTES = 10 * 1024 * 1024;
const TEXT_DECODER = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
const TEXT_ENCODER = new TextEncoder();

export class WorkspaceTextFileWriteError extends Data.TaggedError("WorkspaceTextFileWriteError")<{
  readonly message: string;
  readonly failure: WorkspaceTextFileWriteFailure;
  readonly cause?: unknown;
}> {}

export type WorkspaceTextFileService = {
  readTextFile(
    input: WorkspaceTextFileReadInput,
  ): Effect.Effect<WorkspaceTextFileReadResult, HostValidationErrorAggregate>;
  writeTextFile(
    input: WorkspaceTextFileWriteInput,
  ): Effect.Effect<WorkspaceTextFileWriteResult, WorkspaceTextFileWriteError>;
};

const isBinaryBytes = (bytes: Uint8Array, maxBytes = 8192): boolean => {
  const sampleLength = Math.min(bytes.byteLength, maxBytes);
  for (let index = 0; index < sampleLength; index += 1) {
    if (bytes[index] === 0) {
      return true;
    }
  }
  return false;
};

const readSnapshotAsText = (
  snapshot: FilesystemFileSnapshot,
  input: { rootPath: string; relativePath: string },
): Effect.Effect<string, HostValidationError<{ rootPath: string; relativePath: string }>> => {
  if (!snapshot.isFile) {
    return Effect.fail(
      new HostValidationError({
        field: "relativePath",
        message: `Selected path is not a file: ${input.relativePath}`,
        details: input,
      }),
    );
  }
  if (isBinaryBytes(snapshot.bytes)) {
    return Effect.fail(
      new HostValidationError({
        field: "relativePath",
        message: "Binary files cannot be edited as text.",
        details: input,
      }),
    );
  }
  return Effect.try({
    try: () => TEXT_DECODER.decode(snapshot.bytes),
    catch: (cause) =>
      workspaceFileValidationError(
        cause,
        `File '${input.relativePath}' is not valid UTF-8 text.`,
        input,
      ),
  });
};

const writeFailure = (
  code: WorkspaceTextFileWriteFailureCode,
  message: string,
  input: Pick<WorkspaceTextFileWriteInput, "rootPath" | "relativePath">,
  cause?: unknown,
): WorkspaceTextFileWriteError =>
  new WorkspaceTextFileWriteError({
    message,
    failure: {
      code,
      message,
      rootPath: input.rootPath,
      relativePath: input.relativePath,
    },
    cause,
  });

const invalidWriteInputSchema = z
  .object({
    rootPath: z.string().optional(),
    relativePath: z.string().optional(),
  })
  .passthrough();
const invalidWriteInput = (
  input: WorkspaceTextFileWriteInput,
  cause: unknown,
): WorkspaceTextFileWriteError => {
  const parsed = invalidWriteInputSchema.safeParse(input);
  const rootPath = parsed.success ? (parsed.data.rootPath ?? ".") : ".";
  const relativePath = parsed.success ? (parsed.data.relativePath ?? "unknown") : "unknown";
  return writeFailure(
    "invalid_input",
    "The workspace text file write input is invalid.",
    { rootPath: rootPath || ".", relativePath: relativePath || "unknown" },
    cause,
  );
};

const mapValidationFailure = (
  cause: HostValidationErrorAggregate,
  input: WorkspaceTextFileWriteInput,
): WorkspaceTextFileWriteError => writeFailure("invalid_input", cause.message, input, cause);

const mapAccessFailure = (
  cause: WorkspaceFileAccessError,
  input: WorkspaceTextFileWriteInput,
): WorkspaceTextFileWriteError => writeFailure(cause.code, cause.message, input, cause);

const mapReadAccessFailure = (cause: WorkspaceFileAccessError): HostValidationErrorAggregate =>
  new HostValidationError({
    message: cause.message,
    field: cause.field,
    details: cause.details,
    cause,
  });

const mapFileOperationFailure = (
  cause: FilesystemFileOperationError,
  input: WorkspaceTextFileWriteInput,
): WorkspaceTextFileWriteError => {
  const codeByOperation = {
    io_failure: "io_failure",
    permission_denied: "permission_denied",
    stale_revision: "stale_revision",
    too_large: "unsupported_file",
    unavailable_file: "unavailable_file",
  } as const satisfies Record<
    FilesystemFileOperationError["code"],
    WorkspaceTextFileWriteFailureCode
  >;
  return writeFailure(codeByOperation[cause.code], cause.message, input, cause);
};

const unsupportedWrite = (
  message: string,
  input: WorkspaceTextFileWriteInput,
): WorkspaceTextFileWriteError => writeFailure("unsupported_file", message, input);

const resolveAvailableWorkspaceFile = (
  filesystem: FilesystemPort,
  gitPort: Pick<MachineGitPort, "readCheckout" | "listFiles">,
  canonicalRoot: string,
  relativePath: string,
  scope: WorkspaceFileScope | undefined,
  readContext?: GitReadContext,
) =>
  Effect.gen(function* () {
    if (scope?.kind === "local")
      return yield* canonicalizeContainedWorkspaceFile(filesystem, canonicalRoot, relativePath);
    const listedFilePaths = yield* loadWorkspaceFilePaths(gitPort, canonicalRoot, {
      relativePath,
      readContext,
    });
    if (!listedFilePaths.includes(relativePath)) {
      return yield* new WorkspaceFileAccessError({
        code: "unavailable_file",
        field: "relativePath",
        message: `File '${relativePath}' is not available in the workspace file tree.`,
        details: { rootPath: canonicalRoot, relativePath },
      });
    }
    const canonicalPath = yield* canonicalizeContainedWorkspaceFile(
      filesystem,
      canonicalRoot,
      relativePath,
    );
    const canonicalRelativePath = toWorkspaceRelativeCanonicalGitPath(
      filesystem,
      canonicalRoot,
      canonicalPath,
    );
    const requestedPath = filesystem.join(canonicalRoot, relativePath);
    if (filesystem.relative(requestedPath, canonicalPath) === "") {
      return canonicalPath;
    }
    const targetPaths = yield* loadWorkspaceFilePaths(gitPort, canonicalRoot, {
      relativePath: canonicalRelativePath,
      options: { caseInsensitive: true },
      readContext,
    });
    const hasCanonicalTarget = targetPaths.some(
      (targetPath) =>
        filesystem.relative(filesystem.join(canonicalRoot, targetPath), canonicalPath) === "",
    );
    if (!hasCanonicalTarget) {
      return yield* new WorkspaceFileAccessError({
        code: "unavailable_file",
        field: "relativePath",
        message: `File '${relativePath}' target is not available in the workspace file tree.`,
        details: { rootPath: canonicalRoot, relativePath },
      });
    }
    return canonicalPath;
  });

export const createWorkspaceTextFileService = (
  filesystem: FilesystemPort,
  gitPort: Pick<MachineGitPort, "readCheckout" | "listFiles" | "getCurrentBranch">,
): WorkspaceTextFileService => ({
  readTextFile(input) {
    return Effect.gen(function* () {
      const canonicalRoot = yield* canonicalizeWorkspaceRoot(filesystem, input.rootPath);
      const relativePath = yield* requireRelativePath(input.relativePath);
      const canonicalPath = yield* resolveAvailableWorkspaceFile(
        filesystem,
        gitPort,
        canonicalRoot,
        relativePath,
        input.scope,
        input.readContext,
      ).pipe(
        Effect.mapError((cause) =>
          cause._tag === "WorkspaceFileAccessError" ? mapReadAccessFailure(cause) : cause,
        ),
      );
      const extension = filesystem.extension(relativePath);
      const media = input.mediaPreview && mediaPreviewMime(extension);
      if (media) {
        const metadata = yield* filesystem
          .stat(canonicalPath, { mediaRevision: true })
          .pipe(
            Effect.mapError((cause) =>
              workspaceFileValidationError(
                cause,
                `Cannot inspect '${relativePath}'. Reopen the file.`,
                { rootPath: canonicalRoot, relativePath },
              ),
            ),
          );
        if (!metadata.isFile || !metadata.mediaRevision || !metadata.size)
          return yield* new HostValidationError({
            field: "relativePath",
            message:
              metadata.isFile && metadata.size === 0
                ? `File '${relativePath}' is empty. Select a file with content.`
                : "Select a regular media file.",
            details: input,
          });
        return workspaceTextFileReadResultSchema.parse({
          kind: "media",
          rootPath: canonicalRoot,
          relativePath,
          mime: media,
          size: metadata.size,
          revision: metadata.mediaRevision,
          mtimeMs: metadata.mtimeMs ?? null,
        });
      }
      const mime = imagePreviewMime(extension);
      const maxBytes = mime ? MAX_IMAGE_PREVIEW_BYTES : MAX_WORKSPACE_TEXT_FILE_BYTES;
      const snapshot = yield* filesystem.readFileSnapshot(canonicalPath, maxBytes + 1).pipe(
        Effect.mapError((cause) =>
          workspaceFileValidationError(
            cause,
            `Unable to read file '${relativePath}': ${cause.message}`,
            {
              rootPath: canonicalRoot,
              relativePath,
            },
          ),
        ),
      );
      if (snapshot.size > maxBytes || snapshot.bytes.byteLength > maxBytes) {
        return workspaceTextFileReadResultSchema.parse({
          kind: "unsupported",
          rootPath: canonicalRoot,
          relativePath,
          reason: "too_large",
          message: `File is too large to preview (${snapshot.size} bytes). Select a file of at most ${maxBytes / 1024 / 1024} MiB.`,
          size: snapshot.size,
          mtimeMs: snapshot.mtimeMs,
        });
      }
      if (!snapshot.isFile)
        return yield* new HostValidationError({
          field: "relativePath",
          message: `Selected path is not a file: ${relativePath}`,
          details: input,
        });
      if (mime && snapshot.bytes.byteLength === 0)
        return yield* new HostValidationError({
          field: "relativePath",
          message: `File '${relativePath}' is empty. Select a file with content.`,
          details: input,
        });
      if (mime) {
        const dimensions = readImageDimensions(snapshot.bytes);
        const base = {
          kind: "image" as const,
          rootPath: canonicalRoot,
          relativePath,
          mime,
          base64: Buffer.from(snapshot.bytes).toString("base64"),
          size: snapshot.size,
          mtimeMs: snapshot.mtimeMs,
          revision: snapshot.revision,
        };
        return workspaceTextFileReadResultSchema.parse(
          dimensions === null
            ? base
            : { ...base, width: dimensions.width, height: dimensions.height },
        );
      }
      if (isBinaryBytes(snapshot.bytes)) {
        return workspaceTextFileReadResultSchema.parse({
          kind: "unsupported",
          rootPath: canonicalRoot,
          relativePath,
          reason: "binary",
          message: "Binary files cannot be previewed as text.",
          size: snapshot.size,
          mtimeMs: snapshot.mtimeMs,
        });
      }
      const contents = yield* readSnapshotAsText(snapshot, {
        rootPath: canonicalRoot,
        relativePath,
      });
      return workspaceTextFileReadResultSchema.parse({
        kind: "text",
        rootPath: canonicalRoot,
        relativePath,
        contents,
        size: snapshot.size,
        mtimeMs: snapshot.mtimeMs,
        revision: snapshot.revision,
      });
    });
  },
  writeTextFile(rawInput) {
    return Effect.gen(function* () {
      const parsedInput = workspaceTextFileWriteInputSchema.safeParse(rawInput);
      if (!parsedInput.success) {
        return yield* Effect.fail(invalidWriteInput(rawInput, parsedInput.error));
      }
      const input = parsedInput.data;
      if (mediaPreviewMime(filesystem.extension(input.relativePath)))
        return yield* unsupportedWrite("Audio and video files cannot be saved as text.", input);
      if (imagePreviewMime(filesystem.extension(input.relativePath)))
        return yield* unsupportedWrite("Images cannot be saved as text.", input);
      if (input.contents.length > MAX_WORKSPACE_TEXT_FILE_BYTES) {
        return yield* Effect.fail(
          unsupportedWrite(
            `File contents exceed the ${MAX_WORKSPACE_TEXT_FILE_BYTES}-byte edit limit.`,
            input,
          ),
        );
      }
      const bytes = TEXT_ENCODER.encode(input.contents);
      if (TEXT_DECODER.decode(bytes) !== input.contents) {
        return yield* Effect.fail(
          unsupportedWrite("File contents must be valid UTF-8 text.", input),
        );
      }
      if (bytes.byteLength > MAX_WORKSPACE_TEXT_FILE_BYTES) {
        return yield* Effect.fail(
          unsupportedWrite(
            `File contents exceed the ${MAX_WORKSPACE_TEXT_FILE_BYTES}-byte edit limit.`,
            input,
          ),
        );
      }
      if (isBinaryBytes(bytes, bytes.byteLength)) {
        return yield* Effect.fail(
          unsupportedWrite("Binary contents cannot be saved as text.", input),
        );
      }

      const canonicalRoot = yield* canonicalizeWorkspaceRoot(filesystem, input.rootPath).pipe(
        Effect.mapError((cause) => mapValidationFailure(cause, input)),
      );
      const relativePath = yield* requireRelativePath(input.relativePath).pipe(
        Effect.mapError((cause) => mapValidationFailure(cause, input)),
      );
      const canonicalInput = { ...input, rootPath: canonicalRoot, relativePath };
      const canonicalPath = yield* resolveAvailableWorkspaceFile(
        filesystem,
        gitPort,
        canonicalRoot,
        relativePath,
        input.scope,
      ).pipe(
        Effect.mapError((cause) =>
          cause._tag === "WorkspaceFileAccessError"
            ? mapAccessFailure(cause, canonicalInput)
            : mapValidationFailure(cause, canonicalInput),
        ),
      );
      const current = yield* filesystem
        .readFileSnapshot(canonicalPath, MAX_WORKSPACE_TEXT_FILE_BYTES + 1)
        .pipe(Effect.mapError((cause) => mapFileOperationFailure(cause, canonicalInput)));
      if (current.revision !== input.revision) {
        return yield* Effect.fail(
          writeFailure(
            "stale_revision",
            "The file changed after it was loaded. Reload it before saving.",
            canonicalInput,
          ),
        );
      }
      if (current.bytes.byteLength > MAX_WORKSPACE_TEXT_FILE_BYTES) {
        return yield* Effect.fail(
          unsupportedWrite("The current file is too large to edit.", canonicalInput),
        );
      }
      yield* readSnapshotAsText(current, canonicalInput).pipe(
        Effect.mapError((cause) => unsupportedWrite(cause.message, canonicalInput)),
      );
      // A checkout can keep the same file bytes, so the revision alone cannot guard the draft.
      if (input.expectedBranch) {
        const currentBranch = yield* gitPort
          .getCurrentBranch(canonicalRoot)
          .pipe(
            Effect.mapError((cause) =>
              writeFailure(
                "io_failure",
                `Could not check the branch: ${cause.message}`,
                canonicalInput,
                cause,
              ),
            ),
          );
        const matches = currentBranch.detached
          ? currentBranch.revision != null &&
            input.expectedBranch === `detached:${currentBranch.revision}`
          : currentBranch.name != null && input.expectedBranch === `branch:${currentBranch.name}`;
        if (!matches) {
          return yield* Effect.fail(
            writeFailure(
              "stale_revision",
              "The branch changed after this file was loaded. Review the latest file before saving.",
              canonicalInput,
            ),
          );
        }
      }
      const saved = yield* filesystem
        .replaceFileBytes({
          canonicalRootPath: canonicalRoot,
          path: canonicalPath,
          expectedRevision: input.revision,
          bytes,
          maxCurrentBytes: MAX_WORKSPACE_TEXT_FILE_BYTES,
        })
        .pipe(Effect.mapError((cause) => mapFileOperationFailure(cause, canonicalInput)));
      const contents = yield* readSnapshotAsText(saved, canonicalInput).pipe(
        Effect.mapError((cause) =>
          writeFailure("io_failure", cause.message, canonicalInput, cause),
        ),
      );
      return workspaceTextFileWriteResultSchema.parse({
        kind: "text",
        rootPath: canonicalRoot,
        relativePath,
        contents,
        size: saved.size,
        mtimeMs: saved.mtimeMs,
        revision: saved.revision,
      });
    });
  },
});
