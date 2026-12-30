import { screenshotOfPath } from "@openducktor/contracts";
import {
  LOCAL_ATTACHMENT_BYTE_LIMIT,
  LOCAL_ATTACHMENT_NOT_STAGED_MESSAGE,
  LOCAL_ATTACHMENT_UNAVAILABLE_MESSAGE,
  LOCAL_ATTACHMENT_UNAVAILABLE_REASON,
  type LocalAttachmentUnavailableDetails,
  type LocalImageReadInput,
} from "@openducktor/contracts";
import { Effect } from "effect";
import { decodeStrictBase64 } from "../../domain/strict-base64";
import {
  errorMessage,
  hasNestedNodeErrorCode,
  HostOperationError,
  type HostOperationErrorAggregate,
  HostValidationError,
  type HostValidationErrorAggregate,
} from "../../effect/host-errors";
import type { LocalAttachmentPort } from "../../ports/local-attachment-port";
import { isContainedPath } from "../filesystem/workspace-files-paths";
import { readLocalImage } from "./local-image-reader";

type LocalAttachmentServiceError = HostOperationErrorAggregate | HostValidationErrorAggregate;

type StagedLocalAttachment = {
  path: string;
};
type ResolvedLocalAttachment = {
  path: string;
};
export type LocalAttachmentService = {
  stage(
    input: LocalAttachmentStageInput,
  ): Effect.Effect<StagedLocalAttachment, LocalAttachmentServiceError>;
  resolve(
    input: LocalAttachmentResolveInput,
  ): Effect.Effect<ResolvedLocalAttachment, LocalAttachmentServiceError>;
  readImage(input: LocalImageReadInput): ReturnType<typeof readLocalImage>;
};
type LocalAttachmentStageInput = {
  base64Data: string;
  name: string;
};
type LocalAttachmentResolveInput = {
  path: string;
};
const sanitizeAttachmentFilename = (name: string): string => {
  const sanitized = [...name]
    .map((character) => {
      if (`/\\:\0*?"<>|%`.includes(character)) {
        return "_";
      }
      if (character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127) {
        return "_";
      }
      return character;
    })
    .join("");
  const trimmed = sanitized.trim().replace(/^\.+|\.+$/g, "");
  return trimmed.length > 0 ? trimmed : "attachment.bin";
};
const decodeBase64 = (value: string): Uint8Array => {
  const decoded = decodeStrictBase64(value, LOCAL_ATTACHMENT_BYTE_LIMIT);
  if (decoded.ok) {
    return decoded.bytes;
  }
  if (decoded.reason === "too_large") {
    throw new HostValidationError({
      field: "base64Data",
      message: "Attachment payload exceeds the 32 MiB staging limit.",
      details: { limitBytes: LOCAL_ATTACHMENT_BYTE_LIMIT },
    });
  }
  throw new HostValidationError({
    field: "base64Data",
    message: "Failed to decode attachment payload: invalid base64 data",
  });
};
const requireAttachmentInput = (value: string, label: string): string => {
  const trimmed = value.trim();
  if (trimmed.length === 0) {
    throw new HostValidationError({ message: `${label} is required.` });
  }
  return trimmed;
};
export const decodeStageInput = (input: LocalAttachmentStageInput) =>
  Effect.try({
    try: () => ({
      name: requireAttachmentInput(input.name, "Attachment name"),
      bytes: decodeBase64(requireAttachmentInput(input.base64Data, "Attachment payload")),
    }),
    catch: (cause) =>
      cause instanceof HostValidationError
        ? cause
        : new HostValidationError({ message: errorMessage(cause), cause }),
  });

const isMissingAttachmentPath = (error: HostOperationErrorAggregate): boolean =>
  hasNestedNodeErrorCode(error, "ENOENT") || hasNestedNodeErrorCode(error, "ENOTDIR");

const attachmentUnavailableError = (): HostValidationError<LocalAttachmentUnavailableDetails> =>
  new HostValidationError({
    message: LOCAL_ATTACHMENT_UNAVAILABLE_MESSAGE,
    field: "path",
    details: { reason: LOCAL_ATTACHMENT_UNAVAILABLE_REASON },
  });

const notStagedError = () =>
  new HostValidationError<LocalAttachmentUnavailableDetails>({
    message: LOCAL_ATTACHMENT_NOT_STAGED_MESSAGE,
    field: "path",
    details: { reason: LOCAL_ATTACHMENT_UNAVAILABLE_REASON },
  });

const resolvePathError = (
  error: HostOperationErrorAggregate,
  operation: string,
  message: string,
): HostOperationError | HostValidationError<LocalAttachmentUnavailableDetails> => {
  if (isMissingAttachmentPath(error)) {
    return attachmentUnavailableError();
  }
  return new HostOperationError<never>({
    operation,
    message: `${message}: ${errorMessage(error)}`,
    cause: error,
  });
};

export type RunnerAttachments = LocalAttachmentService & {
  stageBytes(input: {
    name: string;
    bytes: Uint8Array;
  }): ReturnType<LocalAttachmentService["stage"]>;
  preview(
    path: string,
  ): Effect.Effect<{ name: string; bytes: Uint8Array<ArrayBuffer> }, LocalAttachmentServiceError>;
};

export const createLocalAttachmentService = (
  localAttachmentPort: LocalAttachmentPort,
): RunnerAttachments => {
  const stageBytes = ({ name, bytes }: { name: string; bytes: Uint8Array }) =>
    Effect.gen(function* () {
      if (!bytes.length || bytes.length > LOCAL_ATTACHMENT_BYTE_LIMIT)
        return yield* new HostValidationError({
          field: "base64Data",
          message: "The attachment must contain between 1 byte and 32 MiB.",
        });
      const attachmentDirectory = localAttachmentPort.stageDirectory();
      yield* localAttachmentPort.ensureDirectory(attachmentDirectory);
      const fileName = `${crypto.randomUUID()}-${sanitizeAttachmentFilename(name)}`;
      const stagedPath = localAttachmentPort.joinPath(attachmentDirectory, fileName);
      yield* localAttachmentPort.writeFile(stagedPath, bytes);
      return { path: stagedPath };
    });
  const locate = (input: LocalAttachmentResolveInput) =>
    Effect.gen(function* () {
      const trimmedPath = input.path.trim();
      if (!trimmedPath)
        return yield* new HostValidationError({
          field: "path",
          message: "Attachment path is required.",
        });
      if (!localAttachmentPort.isAbsolutePath(trimmedPath)) return yield* notStagedError();
      const stageDirectory = yield* localAttachmentPort
        .canonicalizePath(localAttachmentPort.stageDirectory())
        .pipe(
          Effect.catchIf(isMissingAttachmentPath, () => Effect.succeed(null)),
          Effect.mapError((error) =>
            resolvePathError(
              error,
              "local_attachment.resolve_stage_directory",
              "Failed to resolve staged attachment directory",
            ),
          ),
        );
      const canonicalPath = yield* localAttachmentPort
        .canonicalizePath(trimmedPath)
        .pipe(
          Effect.mapError((error) =>
            resolvePathError(
              error,
              "local_attachment.resolve_path",
              "Failed to resolve staged attachment path",
            ),
          ),
        );
      const info = yield* localAttachmentPort.fileInfo(canonicalPath).pipe(
        Effect.mapError((error) =>
          error._tag === "HostPathNotFoundError"
            ? attachmentUnavailableError()
            : new HostOperationError({
                operation: "local_attachment.resolve_path",
                message: "Failed to inspect attachment.",
                cause: error,
              }),
        ),
      );
      const located = { path: trimmedPath, canonicalPath, byteSize: info.byteSize };
      if (
        info.isFile &&
        stageDirectory &&
        isContainedPath(
          { relative: localAttachmentPort.relativePath },
          stageDirectory,
          canonicalPath,
        )
      )
        return located;
      const queueDirectory = localAttachmentPort.queueDirectory?.();
      if (info.isFile && queueDirectory) {
        const canonicalQueueDirectory = yield* localAttachmentPort
          .canonicalizePath(queueDirectory)
          .pipe(Effect.catchIf(isMissingAttachmentPath, () => Effect.succeed(null)));
        if (
          canonicalQueueDirectory &&
          isContainedPath(
            { relative: localAttachmentPort.relativePath },
            canonicalQueueDirectory,
            canonicalPath,
          )
        )
          return located;
      }
      return yield* notStagedError();
    });
  return {
    stageBytes,
    stage: (input) => decodeStageInput(input).pipe(Effect.flatMap(stageBytes)),
    resolve: (input) => locate(input).pipe(Effect.map(({ path }) => ({ path }))),
    preview: (path) =>
      Effect.gen(function* () {
        const { canonicalPath, byteSize } = yield* locate({ path });
        if (byteSize > LOCAL_ATTACHMENT_BYTE_LIMIT)
          return yield* new HostValidationError({
            message: "A preview needs a staged file of at most 32 MiB.",
          });
        const bytes = yield* localAttachmentPort.readFile(canonicalPath);
        if (bytes.length > LOCAL_ATTACHMENT_BYTE_LIMIT)
          return yield* new HostValidationError({ message: "The staged file exceeds 32 MiB." });
        return { bytes, name: canonicalPath.split(/[\\/]/).at(-1)! };
      }),
    readImage: (input) => {
      if (!input.screenshot) return readLocalImage(localAttachmentPort, input);
      const saved = screenshotOfPath(input.path);
      if (
        !localAttachmentPort.screenshotPath ||
        !saved ||
        saved.workspaceId !== input.screenshot.workspaceId ||
        saved.fileName !== input.screenshot.fileName
      )
        return Effect.fail(
          new HostValidationError({ message: "Invalid workspace screenshot path." }),
        );
      return readLocalImage(localAttachmentPort, {
        ...input,
        path: localAttachmentPort.screenshotPath(saved.workspaceId, saved.fileName),
      });
    },
  };
};
