import {
  LOCAL_ATTACHMENT_BYTE_LIMIT,
  LOCAL_ATTACHMENT_NOT_STAGED_MESSAGE,
  LOCAL_ATTACHMENT_UNAVAILABLE_MESSAGE,
  LOCAL_ATTACHMENT_UNAVAILABLE_REASON,
  type LocalAttachmentUnavailableDetails,
  type LocalImageReadInput,
} from "@openducktor/contracts";
import { Deferred, Effect } from "effect";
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
import { readLocalImage } from "./local-image-reader";
import {
  addIndexedStagedAttachment,
  isStagedAttachmentIndexFresh,
  loadStagedAttachmentIndex,
  readStagedAttachmentOriginalName,
  resolveIndexedStagedAttachment,
  type StagedAttachmentIndex,
} from "./local-attachment-index";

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
export type LocalAttachmentStageInput = {
  base64Data: string;
  name: string;
};
export type LocalAttachmentResolveInput = {
  path: string;
};
type PendingStagedAttachment = {
  fileName: string;
  modifiedTimeMs: number;
  path: string;
};
type StagedAttachmentIndexFlight = {
  attachmentDirectory: string;
  deferred: Deferred.Deferred<StagedAttachmentIndex, HostOperationErrorAggregate>;
  pendingAttachments: PendingStagedAttachment[];
};
const makeStagedAttachmentIndexFlight = (
  attachmentDirectory: string,
): StagedAttachmentIndexFlight => ({
  attachmentDirectory,
  deferred: Deferred.makeUnsafe(),
  pendingAttachments: [],
});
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
const sanitizeAttachmentLookupToken = (pathOrName: string): string => {
  const trimmed = pathOrName.trim();
  if (!trimmed) {
    throw new HostValidationError({ field: "path", message: "Attachment path is required." });
  }
  if (trimmed.includes("/") || trimmed.includes("\\") || trimmed === "." || trimmed === "..") {
    throw new HostValidationError({
      field: "path",
      message: "Attachment path must be a staged attachment filename token.",
    });
  }
  return trimmed;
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

const isWithinDirectory = (
  localAttachmentPort: LocalAttachmentPort,
  directory: string,
  candidate: string,
): boolean => {
  const relative = localAttachmentPort.relativePath(directory, candidate);
  return (
    relative !== "" && !relative.startsWith("..") && !localAttachmentPort.isAbsolutePath(relative)
  );
};
const isMissingAttachmentPath = (error: HostOperationErrorAggregate): boolean =>
  hasNestedNodeErrorCode(error, "ENOENT") || hasNestedNodeErrorCode(error, "ENOTDIR");

const attachmentUnavailableError = (): HostValidationError<LocalAttachmentUnavailableDetails> =>
  new HostValidationError({
    message: LOCAL_ATTACHMENT_UNAVAILABLE_MESSAGE,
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

const completeIndexLoadFlight = (
  flight: StagedAttachmentIndexFlight,
  loadIndex: Effect.Effect<StagedAttachmentIndex, HostOperationErrorAggregate>,
  setLoadedIndex: (index: StagedAttachmentIndex) => void,
  clearFlight: (flight: StagedAttachmentIndexFlight) => void,
): Effect.Effect<void, never> =>
  Effect.gen(function* () {
    const exit = yield* Effect.exit(loadIndex);
    if (exit._tag === "Success") {
      setLoadedIndex(exit.value);
    }
    yield* Deferred.done(flight.deferred, exit);
  }).pipe(
    Effect.ensuring(
      Effect.sync(() => {
        clearFlight(flight);
      }),
    ),
  );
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
  attachmentIdFactory: () => string = () => crypto.randomUUID(),
): RunnerAttachments => {
  let stagedAttachmentIndex: StagedAttachmentIndex | undefined;
  let stagedAttachmentIndexFlight: StagedAttachmentIndexFlight | undefined;
  let latestLocalModifiedTimeMs = 0;
  const nextLocalModifiedTimeMs = (): number => {
    const now = Date.now();
    latestLocalModifiedTimeMs = Math.max(now, latestLocalModifiedTimeMs + 1);
    return latestLocalModifiedTimeMs;
  };
  const addPendingStagedAttachmentsToIndex = (
    index: StagedAttachmentIndex,
    pendingAttachments: PendingStagedAttachment[],
  ): void => {
    if (pendingAttachments.length === 0) {
      return;
    }
    for (const attachment of pendingAttachments) {
      addIndexedStagedAttachment(
        index,
        readStagedAttachmentOriginalName({
          path: attachment.path,
          fileName: attachment.fileName,
        }),
        {
          entry: {
            path: attachment.path,
            fileName: attachment.fileName,
          },
          modifiedTimeMs: attachment.modifiedTimeMs,
        },
      );
    }
    pendingAttachments.length = 0;
  };
  const getStagedAttachmentIndex = (
    attachmentDirectory: string,
  ): Effect.Effect<StagedAttachmentIndex, HostOperationErrorAggregate> =>
    Effect.uninterruptibleMask((restore) =>
      Effect.gen(function* () {
        const loadedIndex =
          stagedAttachmentIndex?.attachmentDirectory === attachmentDirectory
            ? stagedAttachmentIndex
            : undefined;
        let loadedIndexFresh = false;
        if (loadedIndex) {
          loadedIndexFresh = yield* restore(
            isStagedAttachmentIndexFresh(localAttachmentPort, loadedIndex),
          );
        }
        const reservation = yield* Effect.sync(() => {
          if (loadedIndex && stagedAttachmentIndex === loadedIndex) {
            if (loadedIndexFresh) {
              return { _tag: "loaded" as const, index: loadedIndex };
            }
            stagedAttachmentIndex = undefined;
          }
          if (stagedAttachmentIndex?.attachmentDirectory === attachmentDirectory) {
            return { _tag: "loaded" as const, index: stagedAttachmentIndex };
          }
          if (stagedAttachmentIndexFlight?.attachmentDirectory === attachmentDirectory) {
            return { _tag: "existing" as const, flight: stagedAttachmentIndexFlight };
          }
          const flight = makeStagedAttachmentIndexFlight(attachmentDirectory);
          stagedAttachmentIndexFlight = flight;
          return { _tag: "created" as const, flight };
        });
        if (reservation._tag === "loaded") {
          return reservation.index;
        }
        if (reservation._tag === "created") {
          yield* Effect.forkDetach(
            completeIndexLoadFlight(
              reservation.flight,
              loadStagedAttachmentIndex(localAttachmentPort, attachmentDirectory),
              (index) => {
                addPendingStagedAttachmentsToIndex(index, reservation.flight.pendingAttachments);
                stagedAttachmentIndex = index;
              },
              (flight) => {
                if (stagedAttachmentIndexFlight === flight) {
                  stagedAttachmentIndexFlight = undefined;
                }
              },
            ),
          );
        }
        return yield* restore(Deferred.await(reservation.flight.deferred));
      }),
    );
  const addStagedAttachmentToLoadedIndex = (
    attachmentDirectory: string,
    fileName: string,
    stagedPath: string,
  ): Effect.Effect<void> =>
    Effect.sync(() => {
      if (
        stagedAttachmentIndex?.attachmentDirectory !== attachmentDirectory &&
        stagedAttachmentIndexFlight?.attachmentDirectory !== attachmentDirectory
      ) {
        return;
      }
      const modifiedTimeMs = nextLocalModifiedTimeMs();
      if (stagedAttachmentIndex?.attachmentDirectory !== attachmentDirectory) {
        stagedAttachmentIndexFlight?.pendingAttachments.push({
          fileName,
          modifiedTimeMs,
          path: stagedPath,
        });
        return;
      }
      addIndexedStagedAttachment(
        stagedAttachmentIndex,
        readStagedAttachmentOriginalName({ path: stagedPath, fileName }),
        {
          entry: { path: stagedPath, fileName },
          modifiedTimeMs,
        },
      );
    });
  const stageBytes = ({ name, bytes }: { name: string; bytes: Uint8Array }) =>
    Effect.gen(function* () {
      if (!bytes.length || bytes.length > LOCAL_ATTACHMENT_BYTE_LIMIT)
        return yield* new HostValidationError({
          field: "base64Data",
          message: "The attachment must contain between 1 byte and 32 MiB.",
        });
      const attachmentDirectory = localAttachmentPort.stageDirectory();
      yield* localAttachmentPort.ensureDirectory(attachmentDirectory);
      const fileName = `${attachmentIdFactory()}-${sanitizeAttachmentFilename(name)}`;
      const stagedPath = localAttachmentPort.joinPath(attachmentDirectory, fileName);
      yield* localAttachmentPort.writeFile(stagedPath, bytes);
      yield* addStagedAttachmentToLoadedIndex(attachmentDirectory, fileName, stagedPath);
      return { path: stagedPath };
    });
  const inspectFile = (trimmedPath: string, attachmentDirectory: string) =>
    Effect.gen(function* () {
      const stageDirectory = yield* localAttachmentPort.canonicalizePath(attachmentDirectory).pipe(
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
        isWithinDirectory(localAttachmentPort, stageDirectory, canonicalPath)
      )
        return located;
      const queueDirectory = localAttachmentPort.queueDirectory?.();
      if (info.isFile && queueDirectory) {
        const canonicalQueueDirectory = yield* localAttachmentPort
          .canonicalizePath(queueDirectory)
          .pipe(Effect.catchIf(isMissingAttachmentPath, () => Effect.succeed(null)));
        if (
          canonicalQueueDirectory &&
          isWithinDirectory(localAttachmentPort, canonicalQueueDirectory, canonicalPath)
        )
          return located;
      }
      return yield* new HostValidationError({
        message: LOCAL_ATTACHMENT_NOT_STAGED_MESSAGE,
        field: "path",
        details: { reason: LOCAL_ATTACHMENT_UNAVAILABLE_REASON },
      });
    });
  const locate = (input: LocalAttachmentResolveInput) =>
    Effect.gen(function* () {
      const trimmedPath = input.path.trim();
      const attachmentDirectory = localAttachmentPort.stageDirectory();
      if (localAttachmentPort.isAbsolutePath(trimmedPath))
        return yield* inspectFile(trimmedPath, attachmentDirectory);
      const lookupToken = yield* Effect.try({
        try: () => sanitizeAttachmentLookupToken(trimmedPath),
        catch: (cause) =>
          new HostValidationError({
            message: errorMessage(cause),
            cause,
            details: { field: "path" },
          }),
      });
      const index = yield* getStagedAttachmentIndex(attachmentDirectory);
      const match = yield* resolveIndexedStagedAttachment(localAttachmentPort, index, lookupToken);
      return yield* inspectFile(match.entry.path, attachmentDirectory);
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
    readImage: (input) => readLocalImage(localAttachmentPort, input),
  };
};
