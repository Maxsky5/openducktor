import type {
  DiffLineAnnotation,
  FileDiffMetadata,
  Hunk,
  SelectedLineRange,
  SelectionSide,
} from "@pierre/diffs";
import { getFiletypeFromFileName } from "@pierre/diffs";
import { setBoundedMapEntry } from "@openducktor/core";
import { fnv1a32 } from "@openducktor/frontend-core/lib/fnv1a";
import { z } from "zod";
import type {
  InlineCommentContextLine,
  InlineCommentDraft,
  InlineCommentSide,
} from "@openducktor/frontend-core/drafts/inline-comment-draft-store";
import {
  buildInlineCommentContext,
  inlineCommentMatchesLines,
} from "@openducktor/frontend-core/drafts/inline-comment-placement";
import { parseRenderablePatch, selectRenderableDiff } from "./renderable-patch";

const MAX_RENDERABLE_DIFF_CACHE_ENTRIES = 64;

export type PierreDiffSelection = {
  selectedLines: SelectedLineRange;
  side: InlineCommentSide;
  startLine: number;
  endLine: number;
  codeContext: InlineCommentContextLine[];
  language: string | null;
};

export const hunkActionAnnotationMetadataSchema = z.object({
  kind: z.literal("hunk-actions"),
  hunkIndex: z.number().int().nonnegative(),
});

type HunkActionAnnotationMetadata = z.infer<typeof hunkActionAnnotationMetadataSchema>;

type RenderableFileDiff = {
  fileDiff: FileDiffMetadata | null;
  fallbackPatch: string;
};

type DiffSideLine = {
  lineNumber: number;
  text: string;
};

const resolveHunkActionAnchor = (
  hunk: Hunk,
  hunkIndex: number,
): DiffLineAnnotation<HunkActionAnnotationMetadata> | null => {
  let currentAdditionLine = hunk.additionStart;
  let currentDeletionLine = hunk.deletionStart;
  let lastAdditionLine: number | null = null;
  let lastDeletionLine: number | null = null;

  for (const segment of hunk.hunkContent) {
    if (segment.type === "context") {
      currentAdditionLine += segment.lines;
      currentDeletionLine += segment.lines;
      continue;
    }

    if (segment.additions > 0) {
      lastAdditionLine = currentAdditionLine + segment.additions - 1;
      currentAdditionLine += segment.additions;
    }

    if (segment.deletions > 0) {
      lastDeletionLine = currentDeletionLine + segment.deletions - 1;
      currentDeletionLine += segment.deletions;
    }
  }

  if (lastAdditionLine != null) {
    return {
      side: "additions",
      lineNumber: lastAdditionLine,
      metadata: { kind: "hunk-actions", hunkIndex },
    };
  }

  if (lastDeletionLine != null) {
    return {
      side: "deletions",
      lineNumber: lastDeletionLine,
      metadata: { kind: "hunk-actions", hunkIndex },
    };
  }

  return null;
};

export const getHunkActionAnnotations = (
  fileDiff: FileDiffMetadata,
): DiffLineAnnotation<HunkActionAnnotationMetadata>[] => {
  return fileDiff.hunks.flatMap(
    (hunk, hunkIndex) => resolveHunkActionAnchor(hunk, hunkIndex) ?? [],
  );
};

const normalizeDiffLineText = (value: string): string => value.replace(/\n$/, "");

const renderableFileDiffCache = new Map<string, RenderableFileDiff>();
const largeDiffCache = new Map<string, RenderableFileDiff>();

const workerCacheKeyForRenderableDiff = (filePath: string, normalizedPatch: string): string => {
  const patchHash = fnv1a32(normalizedPatch);
  const patchLength = normalizedPatch.length.toString(36);
  return `renderable-diff:${patchHash}:${patchLength}:${filePath}`;
};

export const getRenderableFileDiff = (patch: string, filePath: string) => {
  const cacheKey = `${filePath}\u0000${patch}`;
  const large = patch.length > 64 * 1024;
  const cache = large ? largeDiffCache : renderableFileDiffCache;
  const cached = cache.get(cacheKey);
  if (cached) {
    cache.delete(cacheKey);
    cache.set(cacheKey, cached);
    return cached;
  }

  const normalizedPatch = selectRenderableDiff(patch, filePath);
  const parsed = normalizedPatch ? parseRenderablePatch(normalizedPatch) : null;
  const fileDiff: FileDiffMetadata | null =
    parsed && normalizedPatch
      ? {
          ...parsed,
          lang: getFiletypeFromFileName(filePath),
          cacheKey: workerCacheKeyForRenderableDiff(filePath, normalizedPatch),
        }
      : null;
  const result = {
    fileDiff,
    fallbackPatch: normalizedPatch ?? patch,
  } satisfies RenderableFileDiff;

  setBoundedMapEntry(cache, cacheKey, result, large ? 3 : MAX_RENDERABLE_DIFF_CACHE_ENTRIES);

  return result;
};

/** Puts the ends of a selection in document order. An upward drag starts at the lower line. */
const normalizeSelectedLineRange = ({
  start,
  end,
  side,
  endSide = side,
}: SelectedLineRange): SelectedLineRange => {
  const [firstSide, lastSide] = start <= end ? [side, endSide] : [endSide, side];
  const range: SelectedLineRange = { start: Math.min(start, end), end: Math.max(start, end) };
  if (firstSide) range.side = firstSide;
  if (lastSide) range.endSide = lastSide;
  return range;
};

const buildSideLines = (fileDiff: FileDiffMetadata, side: SelectionSide): DiffSideLine[] => {
  const isDeletions = side === "deletions";
  const lines = isDeletions ? fileDiff.deletionLines : fileDiff.additionLines;
  const sideLines: DiffSideLine[] = [];

  for (const hunk of fileDiff.hunks) {
    let lineNumber = isDeletions ? hunk.deletionStart : hunk.additionStart;
    for (const content of hunk.hunkContent) {
      const firstLine = isDeletions ? content.deletionLineIndex : content.additionLineIndex;
      const count = content.type === "context" ? content.lines : content[side];
      for (let index = 0; index < count; index += 1) {
        sideLines.push({
          lineNumber: lineNumber + index,
          text: normalizeDiffLineText(lines[firstLine + index] ?? ""),
        });
      }
      lineNumber += count;
    }
  }

  return sideLines;
};

export const buildPierreDiffSelection = (
  fileDiff: FileDiffMetadata,
  selectedLines: SelectedLineRange | null,
): PierreDiffSelection | null => {
  if (selectedLines == null) {
    return null;
  }

  const normalizedSelection = normalizeSelectedLineRange(selectedLines);
  const startSide = normalizedSelection.side ?? "additions";
  const endSide = normalizedSelection.endSide ?? startSide;
  if (startSide !== endSide) {
    return null;
  }

  const codeContext = buildInlineCommentContext(
    buildSideLines(fileDiff, startSide),
    normalizedSelection.start,
    normalizedSelection.end,
  );
  if (codeContext === null) {
    return null;
  }

  return {
    selectedLines: normalizedSelection,
    side: startSide === "deletions" ? "old" : "new",
    startLine: normalizedSelection.start,
    endLine: normalizedSelection.end,
    codeContext,
    language: fileDiff.lang ?? null,
  };
};

/**
 * The text of each line on one side of a parsed diff. The parsed diff comes from a cache, so all
 * comments of a file share one map for each side.
 */
const sideTexts = new WeakMap<FileDiffMetadata, Map<SelectionSide, Map<number, string>>>();
const sideTextByLine = (fileDiff: FileDiffMetadata, side: SelectionSide): Map<number, string> => {
  let bySide = sideTexts.get(fileDiff);
  if (!bySide) {
    bySide = new Map();
    sideTexts.set(fileDiff, bySide);
  }
  let textByLine = bySide.get(side);
  if (!textByLine) {
    textByLine = new Map(
      buildSideLines(fileDiff, side).map((line) => [line.lineNumber, line.text]),
    );
    bySide.set(side, textByLine);
  }
  return textByLine;
};

/**
 * True when the commented lines still hold the captured text on the same side of this diff.
 * A comment that fails this check must not attach to other content at the same line numbers.
 */
export const commentMatchesDiff = (
  patch: string,
  filePath: string,
  comment: Pick<InlineCommentDraft, "side" | "startLine" | "endLine" | "codeContext">,
): boolean => {
  const { fileDiff } = getRenderableFileDiff(patch, filePath);
  if (fileDiff == null) return false;
  return inlineCommentMatchesLines(
    sideTextByLine(fileDiff, comment.side === "old" ? "deletions" : "additions"),
    comment,
  );
};
