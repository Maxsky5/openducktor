import {
  TASK_ASSET_MAX_FILE_BYTES,
  type TaskAssetDiscardStagedInput,
  type TaskAssetStageInput,
  type TaskAssetStageResult,
  type TaskAssetMediaType,
  taskAssetMediaTypeSchema,
  taskAssetStageInputSchema,
} from "@openducktor/contracts";
import { Effect } from "effect";
import { fileTypeFromBuffer } from "file-type";
import { decodeStrictBase64 } from "../../domain/strict-base64";
import type { TaskAssetFilePort } from "../../ports/task-asset-file-port";
import { TaskAssetError, taskAssetValidationError } from "../../effect/task-asset-error";

export type StagedTaskAsset = TaskAssetStageResult & { workspaceId: string };

export type TaskAssetStagingService = {
  stage(input: TaskAssetStageInput): Effect.Effect<TaskAssetStageResult, TaskAssetError>;
  discard(input: TaskAssetDiscardStagedInput): Effect.Effect<void, TaskAssetError>;
  getStagedAssets(input: {
    workspaceId: string;
    assetIds: string[];
  }): Effect.Effect<StagedTaskAsset[], TaskAssetError>;
  startupSweep(): Effect.Effect<number, TaskAssetError>;
  shutdownCleanup(): Effect.Effect<void, TaskAssetError>;
};

const PNG_END_CHUNK = Buffer.from([0, 0, 0, 0, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82]);
const JPEG_END_MARKER = Buffer.from([0xff, 0xd9]);

const hasJpegEnd = (bytes: Buffer): boolean => {
  // Skip the segments before the image data, because an EXIF thumbnail has its own end marker.
  let offset = 2;
  while (offset + 4 <= bytes.length && bytes[offset] === 0xff && bytes[offset + 1] !== 0xda) {
    // A marker can have more than one 0xff before it.
    offset += bytes[offset + 1] === 0xff ? 1 : 2 + bytes.readUInt16BE(offset + 2);
  }
  return bytes.includes(JPEG_END_MARKER, offset);
};

const hasGifEnd = (bytes: Buffer): boolean => {
  const colorTableBytes = (flags = 0) => (flags & 0x80 ? 3 * 2 ** ((flags & 7) + 1) : 0);
  let offset = 13 + colorTableBytes(bytes[10]);
  while (offset < bytes.length) {
    const block = bytes[offset];
    if (block === 0x3b) return true;
    if (block === 0x21) offset += 2;
    else if (block === 0x2c) offset += 11 + colorTableBytes(bytes[offset + 9]);
    else {
      // GIF87a tells a decoder to ignore other bytes between blocks.
      offset += 1;
      continue;
    }
    // Data sub-blocks follow. Each one starts with its length, and an empty one ends the list.
    for (let length = bytes[offset]; length; length = bytes[offset]) offset += 1 + length;
    offset += 1;
  }
  return false;
};

/** Decoders ignore data after the end of an image, and some cameras write data there. */
const hasImageEnd = (bytes: Buffer, mediaType: TaskAssetMediaType): boolean => {
  switch (mediaType) {
    case "image/png":
      return bytes.includes(PNG_END_CHUNK);
    case "image/jpeg":
      return hasJpegEnd(bytes);
    case "image/gif":
      return hasGifEnd(bytes);
    case "image/webp":
      return bytes.length >= 12 && bytes.readUInt32LE(4) + 8 <= bytes.length;
  }
};

const sanitizeOriginalName = (originalName: string): string => {
  const cleaned = Array.from(originalName)
    .filter((character) => {
      const codePoint = character.codePointAt(0) ?? 0;
      return codePoint >= 0x20 && codePoint !== 0x7f;
    })
    .join("");
  const sanitized = cleaned.split(/[\\/]/).at(-1)?.trim();
  return sanitized || "image";
};

export const createTaskAssetStagingService = (
  filePort: TaskAssetFilePort,
): TaskAssetStagingService => {
  const staged = new Map<string, StagedTaskAsset>();
  const getStagedAssets = (input: { workspaceId: string; assetIds: string[] }) =>
    Effect.gen(function* () {
      const assets: StagedTaskAsset[] = [];
      for (const assetId of input.assetIds) {
        const asset = staged.get(assetId);
        if (!asset) {
          return yield* taskAssetValidationError(`Task asset ${assetId} is not staged.`, [assetId]);
        }
        if (asset.workspaceId !== input.workspaceId) {
          return yield* taskAssetValidationError(
            `Task asset ${assetId} does not belong to the same workspace.`,
            [assetId],
          );
        }
        assets.push(asset);
      }
      return assets;
    });

  return {
    stage(input) {
      return Effect.gen(function* () {
        const parsed = taskAssetStageInputSchema.safeParse(input);
        if (!parsed.success) {
          return yield* taskAssetValidationError(
            `Invalid task asset upload: ${parsed.error.message}`,
          );
        }
        const decoded = decodeStrictBase64(parsed.data.bytesBase64, TASK_ASSET_MAX_FILE_BYTES);
        if (!decoded.ok) {
          return yield* taskAssetValidationError(
            decoded.reason === "too_large"
              ? "Task description images must be 10 MiB or smaller."
              : "Task description image data must be valid base64.",
          );
        }
        const { bytes } = decoded;
        const detected = yield* Effect.tryPromise({
          try: () => fileTypeFromBuffer(bytes),
          catch: (cause) =>
            new TaskAssetError({
              operation: "stage",
              code: "validation",
              assetIds: [],
              failedPhase: "sniff_media_type",
              durableState: "unchanged",
              retryAllowed: true,
              message: "Failed to inspect the uploaded image content.",
              cause,
            }),
        });
        const verifiedMediaType = taskAssetMediaTypeSchema.safeParse(detected?.mime);
        if (!verifiedMediaType.success) {
          return yield* taskAssetValidationError(
            "Task description images must be valid PNG, JPEG, WebP, or GIF files.",
          );
        }
        if (verifiedMediaType.data !== parsed.data.declaredMediaType) {
          return yield* taskAssetValidationError(
            `The declared media type ${parsed.data.declaredMediaType} does not match the verified ${verifiedMediaType.data} content.`,
          );
        }
        if (!hasImageEnd(bytes, verifiedMediaType.data)) {
          return yield* taskAssetValidationError("The uploaded image is truncated or malformed.");
        }

        const assetId = crypto.randomUUID();
        const result: TaskAssetStageResult = {
          assetId,
          scope: parsed.data.scope,
          originalName: sanitizeOriginalName(parsed.data.originalName),
          verifiedMediaType: verifiedMediaType.data,
          byteSize: bytes.byteLength,
        };
        yield* filePort.stage({ workspaceId: parsed.data.workspaceId, assetId, bytes });
        staged.set(assetId, { ...result, workspaceId: parsed.data.workspaceId });
        return result;
      });
    },
    discard(input) {
      return Effect.gen(function* () {
        const assets = yield* getStagedAssets(input);
        yield* filePort.removeStaged({
          workspaceId: input.workspaceId,
          assetIds: assets.map((asset) => asset.assetId),
        });
        for (const asset of assets) {
          staged.delete(asset.assetId);
        }
      });
    },
    getStagedAssets,
    startupSweep() {
      return filePort.clearStaging().pipe(Effect.tap(() => Effect.sync(() => staged.clear())));
    },
    shutdownCleanup() {
      return filePort
        .cleanupCurrentOwner()
        .pipe(Effect.tap(() => Effect.sync(() => staged.clear())));
    },
  };
};
