import {
  odtToolErrorPayloadSchema,
  type AgentToolData,
  type AgentToolResultContent,
} from "@openducktor/contracts";
import {
  compactSingleLineText,
  extractRasterDataUriMime,
  extractSavedBrowserScreenshotUrls,
  extractToolErrorPreviewLine,
  isCancelledToolErrorText,
  isRasterToolImageMime,
} from "@openducktor/core";
import type { JSONType } from "zod";

/** Maximum length of generic tool strings in `compact` history mode. */
export const COMPACT_TOOL_STRING_LENGTH = 256;
const COMPACT_INPUT_STRING_LENGTH = 512;
const COMPACT_SHELL_COMMAND_LENGTH = 2048;
const COMPACT_INLINE_CARD_INPUT_LENGTH = 16 * 1024;
const COMPACT_ERROR_PREVIEW_LENGTH = 260;

const SHELL_COMMAND_INPUT_KEYS = new Set(["command", "cmd"]);
const KEPT_TOOL_METADATA_KEYS = new Set(["exit", "backgroundTaskStatus"]);

export const isRasterImageFile = (
  file: Extract<AgentToolResultContent, { kind: "file" }>["file"],
): boolean => {
  if (file.mime && isRasterToolImageMime(file.mime)) return true;
  if (extractRasterDataUriMime(file.downloadUri) !== null) return true;
  if (extractRasterDataUriMime(file.uri) !== null) return true;
  return false;
};

export const compactResultFile = (
  content: Extract<AgentToolResultContent, { kind: "file" }>,
  markCut: () => void,
): Extract<AgentToolResultContent, { kind: "file" }> => {
  const file = { ...content.file };
  const downloadDataMime = extractRasterDataUriMime(file.downloadUri) ?? undefined;
  const inferredMime =
    file.mime ?? downloadDataMime ?? extractRasterDataUriMime(file.uri) ?? undefined;
  if (file.downloadUri !== undefined) {
    markCut();
    delete file.downloadUri;
  }
  if (
    file.uri !== undefined &&
    (file.uri.startsWith("data:") ||
      (downloadDataMime !== undefined && /^https?:\/\//i.test(file.uri)))
  ) {
    markCut();
    delete file.uri;
  }
  if (!file.mime && inferredMime) file.mime = inferredMime;
  if (!file.uri && !file.downloadUri && !file.name && !file.unavailableReason) {
    file.name = "attachment";
  }
  return { kind: "file", file };
};

export const extractDeferredRasterFiles = (
  resultContent: readonly AgentToolResultContent[] | undefined,
  markCut: () => void,
): AgentToolResultContent[] | undefined => {
  if (!resultContent || resultContent.length === 0) return undefined;
  const kept: AgentToolResultContent[] = [];
  for (const item of resultContent) {
    if (item.kind === "text") {
      if (item.text.length > 0) markCut();
      continue;
    }
    if (isRasterImageFile(item.file)) {
      kept.push(compactResultFile(item, markCut));
    } else {
      markCut();
    }
  }
  return kept.length > 0 ? kept : undefined;
};

export const pruneToolMetadata = (
  metadata: AgentToolData | undefined,
): AgentToolData | undefined => {
  if (!metadata) return undefined;
  const kept: AgentToolData = {};
  let hasKept = false;
  for (const [key, value] of Object.entries(metadata)) {
    if (value === undefined || !KEPT_TOOL_METADATA_KEYS.has(key)) continue;
    kept[key] = value;
    hasKept = true;
  }
  return hasKept ? kept : undefined;
};

const preserveErrorPhasePreview = (source: string): string => {
  const firstLine = source.trimStart().split("\n", 1)[0] ?? "";
  if (isCancelledToolErrorText(source)) {
    const clipped = compactSingleLineText(firstLine, COMPACT_ERROR_PREVIEW_LENGTH);
    if (isCancelledToolErrorText(clipped)) return clipped;
    const prefix = "Cancelled: ";
    return `${prefix}${compactSingleLineText(firstLine, COMPACT_ERROR_PREVIEW_LENGTH - prefix.length)}`;
  }
  const preview = extractToolErrorPreviewLine(source);
  if (isCancelledToolErrorText(preview)) {
    // Keep failed calls from flipping to cancelled when a later line contains "aborted"/"stopped".
    const safeFirst =
      firstLine.trim().length > 0 && !isCancelledToolErrorText(firstLine)
        ? firstLine
        : `Failed: ${preview}`;
    return compactSingleLineText(safeFirst, COMPACT_ERROR_PREVIEW_LENGTH);
  }
  return compactSingleLineText(preview, COMPACT_ERROR_PREVIEW_LENGTH);
};

export const compactErrorText = (text: string, markCut: () => void): string => {
  if (text.length <= COMPACT_ERROR_PREVIEW_LENGTH) return text;
  const trimmed = text.trim();
  if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
    try {
      const parsed: unknown = JSON.parse(trimmed);
      const odtError = odtToolErrorPayloadSchema.safeParse(parsed);
      if (odtError.success) {
        markCut();
        return JSON.stringify({
          ok: false,
          error: {
            code: odtError.data.error.code,
            message: compactSingleLineText(odtError.data.error.message, 220),
          },
        });
      }
      // Non-ODT JSON errors show a generic summary until opened; keep valid JSON marker.
      markCut();
      return "{}";
    } catch {
      // Fall through to plain-text failure line extraction.
    }
  }
  markCut();
  return preserveErrorPhasePreview(text);
};

export const compactBrowserOutput = (output: string, markCut: () => void): string => {
  if (output.length <= COMPACT_TOOL_STRING_LENGTH) return output;
  markCut();
  const head = output.slice(0, COMPACT_TOOL_STRING_LENGTH);
  const allUrls = extractSavedBrowserScreenshotUrls(output);
  if (allUrls.length === 0) return head;
  const headUrls = new Set(extractSavedBrowserScreenshotUrls(head));
  const missingMarkers = allUrls
    .filter((url) => !headUrls.has(url))
    .map((url) => `Saved to ${url}.`);
  return missingMarkers.length > 0 ? `${head}\n${missingMarkers.join("\n")}` : head;
};

/** Cuts a shell command but keeps its count of lines, because the row of the call shows the count. */
const cutShellCommand = (command: string): string => {
  const rest = command.slice(COMPACT_SHELL_COMMAND_LENGTH);
  const lineBreaks = rest.replaceAll(/[^\n]/g, "");
  return `${command.slice(0, COMPACT_SHELL_COMMAND_LENGTH)}${lineBreaks}${rest.endsWith("\n") ? "" : "…"}`;
};

export const compactToolInput = (
  input: AgentToolData,
  options: {
    omitKeys?: ReadonlySet<string> | undefined;
    inlineCardKeys?: ReadonlySet<string> | undefined;
    markCut: () => void;
  },
): AgentToolData | undefined => {
  const shortenValue = (
    value: JSONType,
    maxLength: number,
    cut = (text: string): string => text.slice(0, maxLength),
  ): JSONType => {
    // oxlint-disable-next-line anti-slop/no-runtime-typeof -- Validated JSON value.
    if (typeof value === "string") {
      if (value.length <= maxLength) return value;
      options.markCut();
      return cut(value);
    }
    if (Array.isArray(value)) {
      return value.map((item) => shortenValue(item, COMPACT_TOOL_STRING_LENGTH));
    }
    // oxlint-disable-next-line anti-slop/no-runtime-typeof -- Validated JSON value.
    if (value === null || typeof value !== "object") return value;
    const compacted: AgentToolData = {};
    for (const [key, entryValue] of Object.entries(value)) {
      compacted[key] = shortenValue(entryValue, COMPACT_TOOL_STRING_LENGTH);
    }
    return compacted;
  };

  const result: AgentToolData = {};
  let hasEntries = false;
  for (const [key, value] of Object.entries(input)) {
    if (options.omitKeys?.has(key)) {
      options.markCut();
      continue;
    }
    if (options.inlineCardKeys?.has(key)) {
      result[key] = shortenValue(value, COMPACT_INLINE_CARD_INPUT_LENGTH);
    } else if (SHELL_COMMAND_INPUT_KEYS.has(key)) {
      result[key] = shortenValue(value, COMPACT_SHELL_COMMAND_LENGTH, cutShellCommand);
    } else {
      result[key] = shortenValue(value, COMPACT_INPUT_STRING_LENGTH);
    }
    hasEntries = true;
  }
  return hasEntries ? result : undefined;
};
