import {
  isOdtBrowserToolName,
  type AgentComputerUse,
  type AgentNativeFileReference,
  type AgentToolResultContent,
} from "@openducktor/contracts";
import { extractRasterDataUriMime, isRasterToolImageMime } from "@openducktor/core";
import { basenameForPath, normalizePathForComparison } from "@openducktor/path-support";
import type { ToolRunRow } from "../transcript/tool-runs";
import type { ToolMeta } from "./agent-chat-message-card-model.types";
import { computerUseScreenshotUri } from "./agent-chat-tool-presentation";
import { browserToolScreenshotPaths, resolveLocalImageFilePath } from "./local-image-path";
import { readOdtToolName } from "./odt-tool-call";
import { extractPathFromInput } from "./tool-input-utils";
import { isToolMessageActive, isToolMessageFailure } from "./tool-lifecycle";

export type LocalFileToolImage = {
  readonly kind: "local_file";
  readonly id: string;
  readonly path: string;
  readonly name: string;
  /** True while only running calls read this path; UI holds a placeholder without fetching yet. */
  readonly pending: boolean;
};

export type DataUriToolImage = {
  readonly kind: "data_uri";
  readonly id: string;
  readonly uri: string;
  readonly mediaType: string;
  readonly name: string;
  readonly filePath?: string | undefined;
  readonly width?: number | undefined;
  readonly height?: number | undefined;
  readonly unavailableLabel?: string | undefined;
};

export type DeferredToolImage = {
  readonly kind: "deferred_tool_image";
  readonly id: string;
  readonly callId: string;
  readonly meta: ToolMeta;
  readonly imageIndex: number;
  readonly mediaType: string;
  readonly name: string;
  /** Where the full tool part stores the image bytes. Defaults to `result_content`. */
  readonly source?: "result_content" | "computer_use" | undefined;
};

export type UnavailableToolImage = {
  readonly kind: "unavailable";
  readonly id: string;
  readonly name: string;
  readonly reason: string;
};

export type ToolImageSource =
  | LocalFileToolImage
  | DataUriToolImage
  | DeferredToolImage
  | UnavailableToolImage;

const EMPTY_TOOL_IMAGES: readonly ToolImageSource[] = [];
const EMPTY_COMPUTER_USE_IMAGES: readonly (DataUriToolImage | DeferredToolImage)[] = [];

const readInlineImageDataUri = (file: AgentNativeFileReference): string | null => {
  if (file.unavailableReason) return null;
  if (file.downloadUri && extractRasterDataUriMime(file.downloadUri) !== null) {
    return file.downloadUri;
  }
  if (file.uri && extractRasterDataUriMime(file.uri) !== null) return file.uri;
  return null;
};

const resultContentImageMime = (file: AgentNativeFileReference): string | null => {
  if (file.mime && isRasterToolImageMime(file.mime)) {
    return file.mime.trim().toLowerCase();
  }
  return extractRasterDataUriMime(file.downloadUri) ?? extractRasterDataUriMime(file.uri);
};

const fileNameOf = (filePath: string): string => basenameForPath(filePath) || "image";

const computerUseImagesCache = new WeakMap<
  ToolMeta,
  readonly (DataUriToolImage | DeferredToolImage)[]
>();

/** Builds cached inline or deferred screenshot entries for a Computer Use tool call. */
export const computerUseToolImages = (
  meta: ToolMeta,
): readonly (DataUriToolImage | DeferredToolImage)[] => {
  const cached = computerUseImagesCache.get(meta);
  if (cached) return cached;
  const screenshots = meta.computerUse?.images;
  if (screenshots && screenshots.length > 0) {
    const images: DataUriToolImage[] = screenshots.map((image, index) => ({
      kind: "data_uri",
      id: `cua:${meta.callId}:${index}`,
      uri: computerUseScreenshotUri(image),
      mediaType: image.mimeType,
      name: `Computer Use screenshot ${index + 1}`,
      unavailableLabel: `Screenshot ${index + 1} is unavailable.`,
    }));
    computerUseImagesCache.set(meta, images);
    return images;
  }
  const omitted = meta.computerUse?.omittedImages;
  if (omitted && omitted.length > 0 && meta.detailsOmitted?.output === true) {
    const deferred: DeferredToolImage[] = omitted.map((image, index) => ({
      kind: "deferred_tool_image",
      id: `cua:${meta.callId}:${index}`,
      callId: meta.callId,
      meta,
      imageIndex: index,
      mediaType: image.mimeType,
      name: `Computer Use screenshot ${index + 1}`,
      source: "computer_use",
    }));
    computerUseImagesCache.set(meta, deferred);
    return deferred;
  }
  computerUseImagesCache.set(meta, EMPTY_COMPUTER_USE_IMAGES);
  return EMPTY_COMPUTER_USE_IMAGES;
};

type CachedToolCallImages = {
  readonly workingDirectory: string | null;
  readonly images: readonly ToolImageSource[];
};

const toolCallImagesCache = new WeakMap<ToolMeta, CachedToolCallImages>();

const computeToolCallImages = (
  meta: ToolMeta,
  workingDirectory: string | null,
): readonly ToolImageSource[] => {
  if (meta.denial || isToolMessageFailure(meta)) return EMPTY_TOOL_IMAGES;

  const active = isToolMessageActive(meta);

  if (meta.toolType === "read") {
    const rawPath = extractPathFromInput(meta.input);
    const resolved = rawPath ? resolveLocalImageFilePath(rawPath, workingDirectory) : null;
    if (resolved !== null) {
      return [
        {
          kind: "local_file",
          id: `local:${normalizePathForComparison(resolved)}`,
          path: resolved,
          name: fileNameOf(resolved),
          pending: active,
        },
      ];
    }
  }

  const odtTool = readOdtToolName(meta.tool);
  if (odtTool !== null && isOdtBrowserToolName(odtTool)) {
    const browserPaths = browserToolScreenshotPaths(meta.output);
    if (browserPaths.length > 0) {
      return browserPaths.map((filePath) => ({
        kind: "local_file",
        id: `local:${normalizePathForComparison(filePath)}`,
        path: filePath,
        name: fileNameOf(filePath),
        pending: false,
      }));
    }
  }

  if (
    meta.toolType === "computer_use" &&
    (meta.computerUse?.images?.length || meta.computerUse?.omittedImages?.length)
  ) {
    return computerUseToolImages(meta);
  }

  if (!meta.resultContent || meta.resultContent.length === 0) return EMPTY_TOOL_IMAGES;

  const images: ToolImageSource[] = [];
  let imageIndex = 0;
  for (const item of meta.resultContent) {
    if (item.kind !== "file") continue;
    const { file } = item;
    const mediaType = resultContentImageMime(file);
    if (mediaType === null) continue;

    const currentIndex = imageIndex;
    imageIndex += 1;
    const name = file.name?.trim() || `Image ${currentIndex + 1}`;

    if (file.unavailableReason) {
      images.push({
        kind: "unavailable",
        id: `unavailable:${meta.callId}:${currentIndex}`,
        name,
        reason: file.unavailableReason,
      });
      continue;
    }

    const inlineUri = readInlineImageDataUri(file);
    if (inlineUri !== null) {
      images.push({
        kind: "data_uri",
        id: `tool-img:${meta.callId}:${currentIndex}`,
        uri: inlineUri,
        mediaType,
        name,
      });
      continue;
    }

    if (file.uri) {
      const localPath = resolveLocalImageFilePath(file.uri, workingDirectory);
      if (localPath !== null) {
        images.push({
          kind: "local_file",
          id: `local:${normalizePathForComparison(localPath)}`,
          path: localPath,
          name: file.name?.trim() || fileNameOf(localPath),
          pending: active,
        });
      }
      continue;
    }

    if (!file.downloadUri && meta.detailsOmitted?.output === true) {
      images.push({
        kind: "deferred_tool_image",
        id: `deferred:${meta.callId}:${currentIndex}`,
        callId: meta.callId,
        meta,
        imageIndex: currentIndex,
        mediaType,
        name,
      });
    }
  }

  return images.length > 0 ? images : EMPTY_TOOL_IMAGES;
};

/**
 * Extracts previewable images referenced or returned by one tool call:
 * - file reads (`Read`, `read`, `read_file`, `view_image`) targeting a host image file;
 * - saved screenshots of `odt_browser_*` calls;
 * - screenshots of `computer_use` calls;
 * - raster image files in `resultContent` (inline data URI, local path, or deferred compact-history slot).
 */
export const extractToolCallImages = (
  meta: ToolMeta,
  workingDirectory?: string | null,
): readonly ToolImageSource[] => {
  const normalizedDir = workingDirectory ?? null;
  const cached = toolCallImagesCache.get(meta);
  if (cached && cached.workingDirectory === normalizedDir) {
    return cached.images;
  }
  const images = computeToolCallImages(meta, normalizedDir);
  toolCallImagesCache.set(meta, { workingDirectory: normalizedDir, images });
  return images;
};

/**
 * Extracts all inline raster image data URIs from `resultContent` keyed by image slot index,
 * used when loading a full `AgentToolPart` for compact-history calls in one pass.
 */
export const extractToolPartDataUris = (
  resultContent: readonly AgentToolResultContent[] | undefined,
): ReadonlyMap<number, string> => {
  const uris = new Map<number, string>();
  if (!resultContent) return uris;
  let imageIndex = 0;
  for (const item of resultContent) {
    if (item.kind !== "file") continue;
    const { file } = item;
    if (resultContentImageMime(file) === null) continue;
    const inlineUri = readInlineImageDataUri(file);
    if (inlineUri !== null) {
      uris.set(imageIndex, inlineUri);
    }
    imageIndex += 1;
  }
  return uris;
};

/** Extracts Computer Use screenshot data URIs keyed by image slot index from a full tool part. */
export const extractComputerUseDataUris = (
  computerUse: AgentComputerUse | undefined,
): ReadonlyMap<number, string> => {
  const uris = new Map<number, string>();
  const images = computerUse?.images;
  if (!images) return uris;
  for (let index = 0; index < images.length; index += 1) {
    const image = images[index];
    if (image) {
      uris.set(index, computerUseScreenshotUri(image));
    }
  }
  return uris;
};

/**
 * Distinct images viewed or returned across a `ToolRun`, in viewing order.
 * Repeated reads of the same file keep its first slot and stay `pending` only while every read of
 * that file is still running.
 */
export const readToolRunImages = (
  rows: readonly ToolRunRow[],
  workingDirectory?: string | null,
): readonly ToolImageSource[] => {
  const ordered: ToolImageSource[] = [];
  const indexById = new Map<string, number>();

  for (const row of rows) {
    const rowImages = extractToolCallImages(row.message.meta, workingDirectory);
    for (const image of rowImages) {
      const existingIndex = indexById.get(image.id);
      if (existingIndex === undefined) {
        indexById.set(image.id, ordered.length);
        ordered.push(image);
        continue;
      }
      const existing = ordered[existingIndex];
      if (existing?.kind === "local_file" && image.kind === "local_file") {
        ordered[existingIndex] = {
          ...existing,
          pending: existing.pending && image.pending,
        };
      }
    }
  }

  return ordered.length > 0 ? ordered : EMPTY_TOOL_IMAGES;
};

const isToolImageSourceEqual = (left: ToolImageSource, right: ToolImageSource): boolean => {
  if (left === right) return true;
  if (left.kind !== right.kind || left.id !== right.id || left.name !== right.name) return false;
  switch (left.kind) {
    case "local_file":
      return (
        right.kind === "local_file" && left.path === right.path && left.pending === right.pending
      );
    case "data_uri":
      return (
        right.kind === "data_uri" &&
        left.uri === right.uri &&
        left.mediaType === right.mediaType &&
        left.filePath === right.filePath &&
        left.width === right.width &&
        left.height === right.height &&
        left.unavailableLabel === right.unavailableLabel
      );
    case "deferred_tool_image":
      return (
        right.kind === "deferred_tool_image" &&
        left.callId === right.callId &&
        left.imageIndex === right.imageIndex &&
        left.mediaType === right.mediaType &&
        left.source === right.source &&
        left.meta === right.meta
      );
    case "unavailable":
      return right.kind === "unavailable" && left.reason === right.reason;
  }
};

/** Value equality for ordered `ToolImageSource` lists so image strips skip no-op re-renders. */
export const areToolImageSourcesEqual = (
  left: readonly ToolImageSource[],
  right: readonly ToolImageSource[],
): boolean => {
  if (left === right) return true;
  if (left.length !== right.length) return false;
  for (let index = 0; index < left.length; index += 1) {
    const leftItem = left[index];
    const rightItem = right[index];
    if (!leftItem || !rightItem || !isToolImageSourceEqual(leftItem, rightItem)) {
      return false;
    }
  }
  return true;
};
