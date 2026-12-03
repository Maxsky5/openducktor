import {
  getClosestTextSegmentElement,
  getComposerContentRoot,
  isComposerChipElement,
} from "./agent-chat-composer-selection";

const LINE_EDGE_TOLERANCE_PX = 1;

type SoftWrapBoundary = {
  beforeRect: DOMRect;
  afterRect: DOMRect;
};

type SelectionRestore = {
  isAtSavedPosition: () => boolean;
  restoreExactRange: () => void;
};

const createSelectionRestore = (selection: Selection, caretRange: Range): SelectionRestore => {
  const savedRange = caretRange.cloneRange();
  return {
    isAtSavedPosition: (): boolean =>
      selection.isCollapsed &&
      selection.anchorNode === savedRange.startContainer &&
      selection.anchorOffset === savedRange.startOffset,
    restoreExactRange: (): void => {
      selection.removeAllRanges();
      selection.addRange(savedRange);
    },
  };
};

const hasRectHeight = (rect: DOMRect | undefined): rect is DOMRect =>
  rect !== undefined && rect.height > 0;

const hasMeasuredRect = (rect: DOMRect | undefined): rect is DOMRect =>
  rect !== undefined && (rect.height > 0 || rect.width > 0);

const readFirstHeightRect = (rects: DOMRectList): DOMRect | null => {
  for (const rect of Array.from(rects)) {
    if (hasRectHeight(rect)) {
      return rect;
    }
  }
  return null;
};

const readExtendedLineRect = (
  selection: Selection,
  contentRoot: HTMLElement,
  edge: "start" | "end",
): DOMRect | null => {
  if (selection.rangeCount === 0) {
    return null;
  }

  const range = selection.getRangeAt(0);
  if (
    range.commonAncestorContainer !== contentRoot &&
    !contentRoot.contains(range.commonAncestorContainer)
  ) {
    return null;
  }

  const rects = Array.from(range.getClientRects()).filter(hasRectHeight);
  if (rects.length === 0) {
    return null;
  }
  return edge === "end" ? (rects[rects.length - 1] ?? null) : (rects[0] ?? null);
};

const isRectOnEdge = (
  caretRect: DOMRect,
  contentRects: readonly DOMRect[],
  edge: "first" | "last",
): boolean => {
  if (edge === "first") {
    return !contentRects.some((rect) => rect.bottom <= caretRect.top + LINE_EDGE_TOLERANCE_PX);
  }
  return !contentRects.some((rect) => rect.top >= caretRect.bottom - LINE_EDGE_TOLERANCE_PX);
};

const isRectBelowLine = (rect: DOMRect, refRect: DOMRect): boolean =>
  rect.top >= refRect.bottom - LINE_EDGE_TOLERANCE_PX;

const readCharRect = (textNode: Text, offset: number, ownerDocument: Document): DOMRect | null => {
  const charRange = ownerDocument.createRange();
  charRange.setStart(textNode, offset);
  charRange.setEnd(textNode, offset + 1);
  return readFirstHeightRect(charRange.getClientRects());
};

const readAdjacentChipRect = (
  textNode: Text,
  side: "before" | "after",
  contentRoot: HTMLElement,
): DOMRect | null => {
  const textSegment = getClosestTextSegmentElement(textNode, contentRoot);
  if (!textSegment) {
    return null;
  }
  const sibling =
    side === "before" ? textSegment.previousElementSibling : textSegment.nextElementSibling;
  if (!(sibling instanceof HTMLElement) || !isComposerChipElement(sibling)) {
    return null;
  }
  const rect = sibling.getBoundingClientRect();
  return hasRectHeight(rect) ? rect : null;
};

const readSoftWrapNeighborRects = (
  caretRange: Range,
  contentRoot: HTMLElement,
): SoftWrapBoundary | null => {
  if (!(caretRange.startContainer instanceof Text)) {
    return null;
  }
  const textNode = caretRange.startContainer;
  const offset = caretRange.startOffset;
  const text = textNode.data;
  if (
    (offset > 0 && text[offset - 1] === "\n") ||
    (offset < text.length && text[offset] === "\n")
  ) {
    return null;
  }

  const ownerDocument = contentRoot.ownerDocument;
  const beforeRect =
    offset > 0
      ? readCharRect(textNode, offset - 1, ownerDocument)
      : readAdjacentChipRect(textNode, "before", contentRoot);
  const afterRect =
    offset < text.length
      ? readCharRect(textNode, offset, ownerDocument)
      : readAdjacentChipRect(textNode, "after", contentRoot);
  if (!beforeRect || !afterRect) {
    return null;
  }
  return { beforeRect, afterRect };
};

// Detects when a caret offset straddles a soft wrap whose two sides disagree on `edge`.
// Only that boundary needs Selection.modify; skipping it elsewhere preserves vertical goal column.
const readAmbiguousSoftWrapBoundary = (
  caretRange: Range,
  contentRoot: HTMLElement,
  contentRects: readonly DOMRect[],
  edge: "first" | "last",
): SoftWrapBoundary | null => {
  const neighbors = readSoftWrapNeighborRects(caretRange, contentRoot);
  if (!neighbors) {
    return null;
  }

  return isRectOnEdge(neighbors.beforeRect, contentRects, edge) !==
    isRectOnEdge(neighbors.afterRect, contentRects, edge)
    ? neighbors
    : null;
};

const readCollapsedCaretRect = (caretRange: Range, contentRoot: HTMLElement): DOMRect | null => {
  const directRect = readFirstHeightRect(caretRange.getClientRects());
  if (directRect) {
    return directRect;
  }

  const boundingRect = caretRange.getBoundingClientRect();
  if (hasRectHeight(boundingRect)) {
    return boundingRect;
  }

  // On an empty line in Chromium, a collapsed caret at `\n` can report no rect; measure the `\n`.
  if (
    caretRange.startContainer instanceof Text &&
    caretRange.startOffset < caretRange.startContainer.length
  ) {
    const charRect = readCharRect(
      caretRange.startContainer,
      caretRange.startOffset,
      contentRoot.ownerDocument,
    );
    if (charRect) {
      return charRect;
    }
  }

  // An empty text segment next to a chip has no text node, so the collapsed caret has no rect.
  if (!(caretRange.startContainer instanceof Text)) {
    const segmentElement = getClosestTextSegmentElement(caretRange.startContainer, contentRoot);
    if (segmentElement) {
      const segmentRect = segmentElement.getBoundingClientRect();
      if (hasMeasuredRect(segmentRect)) {
        return segmentRect;
      }
    }
  }

  return null;
};

const classifyMovedCaretBelowLine = (
  movedRange: Range,
  refRect: DOMRect,
  contentRoot: HTMLElement,
): boolean | null => {
  const neighbors = readSoftWrapNeighborRects(movedRange, contentRoot);
  if (
    neighbors &&
    isRectBelowLine(neighbors.beforeRect, refRect) !== isRectBelowLine(neighbors.afterRect, refRect)
  ) {
    return null;
  }

  const movedRect = readCollapsedCaretRect(movedRange, contentRoot);
  if (!movedRect) {
    return null;
  }
  return isRectBelowLine(movedRect, refRect);
};

// Moves one visual line forward and back to distinguish both sides of an ambiguous soft wrap
// without clearing the browser's preferred vertical navigation column (unlike lineboundary probes).
const probeVerticalWrapEdge = (
  selection: Selection,
  caretRange: Range,
  boundary: SoftWrapBoundary,
  contentRects: readonly DOMRect[],
  edge: "first" | "last",
  contentRoot: HTMLElement,
): boolean | null => {
  if (selection.modify === undefined) {
    return null;
  }

  const { isAtSavedPosition, restoreExactRange } = createSelectionRestore(selection, caretRange);
  const afterIsLastLine = isRectOnEdge(boundary.afterRect, contentRects, "last");

  try {
    selection.modify("move", "forward", "line");

    if (afterIsLastLine) {
      // Covers every `edge === "last"` wrap (2+ lines) and 2-line `edge === "first"` wraps.
      // From `beforeRect` (upstream), forward moves onto the last line and backward returns to
      // `savedRange` with the preferred vertical column intact. From `afterRect` (downstream on
      // the last line), forward stays on or hits the end of the last line with x = 0 and backward
      // lands at the start of `beforeRect`, strictly before `savedRange`.
      const stayedAfterForward = isAtSavedPosition();
      selection.modify("move", "backward", "line");
      if (isAtSavedPosition()) {
        return stayedAfterForward ? null : edge === "first";
      }
      restoreExactRange();
      return edge === "last";
    }

    // 3+-line `edge === "first"` wrap: at least one visual line exists below `afterRect`.
    const movedRange =
      selection.rangeCount > 0 && selection.isCollapsed ? selection.getRangeAt(0) : null;
    const isInsideContent =
      movedRange !== null &&
      (movedRange.startContainer === contentRoot ||
        contentRoot.contains(movedRange.startContainer));
    const movedBelowAfter = isInsideContent
      ? classifyMovedCaretBelowLine(movedRange, boundary.afterRect, contentRoot)
      : null;

    selection.modify("move", "backward", "line");
    if (!isAtSavedPosition()) {
      restoreExactRange();
      return null;
    }

    return movedBelowAfter === null ? null : !movedBelowAfter;
  } catch {
    restoreExactRange();
    return null;
  }
};

// Fallback when a vertical line probe is inconclusive (nested wrap or stubbed line granularity).
// Extends within the current visual line via Selection.modify so caret affinity picks the side,
// then restores the exact position and affinity.
const readVisualLineCaretRect = (
  selection: Selection,
  caretRange: Range,
  contentRoot: HTMLElement,
): DOMRect | null => {
  if (selection.modify === undefined) {
    return null;
  }

  const { isAtSavedPosition, restoreExactRange } = createSelectionRestore(selection, caretRange);

  try {
    selection.modify("extend", "backward", "lineboundary");
    if (!selection.isCollapsed) {
      const rect = readExtendedLineRect(selection, contentRoot, "end");
      selection.modify("move", "forward", "lineboundary");
      if (!isAtSavedPosition()) {
        restoreExactRange();
      }
      if (rect) {
        return rect;
      }
    } else {
      if (!isAtSavedPosition()) {
        restoreExactRange();
      }
      selection.modify("extend", "forward", "lineboundary");
      if (!selection.isCollapsed) {
        const rect = readExtendedLineRect(selection, contentRoot, "start");
        selection.modify("move", "backward", "lineboundary");
        if (!isAtSavedPosition()) {
          restoreExactRange();
        }
        if (rect) {
          return rect;
        }
      } else if (!isAtSavedPosition()) {
        restoreExactRange();
      }
    }
  } catch {
    restoreExactRange();
  }

  return null;
};

/** Tells if a collapsed caret sits on the first or last visual line of the editor content. */
export const isComposerCaretOnEdgeLine = (root: HTMLElement, edge: "first" | "last"): boolean => {
  const contentRoot = getComposerContentRoot(root);
  const selection = root.ownerDocument.defaultView?.getSelection() ?? globalThis.getSelection?.();
  if (!contentRoot || !selection || selection.rangeCount === 0 || !selection.isCollapsed) {
    return false;
  }

  const caretRange = selection.getRangeAt(0);
  if (
    caretRange.startContainer !== contentRoot &&
    !contentRoot.contains(caretRange.startContainer)
  ) {
    return false;
  }

  const contentRange = contentRoot.ownerDocument.createRange();
  contentRange.selectNodeContents(contentRoot);
  const contentRects = Array.from(contentRange.getClientRects()).filter(hasRectHeight);
  if (contentRects.length === 0) {
    return false;
  }

  const ambiguousBoundary =
    selection.modify !== undefined
      ? readAmbiguousSoftWrapBoundary(caretRange, contentRoot, contentRects, edge)
      : null;
  if (ambiguousBoundary) {
    const probedEdge = probeVerticalWrapEdge(
      selection,
      caretRange,
      ambiguousBoundary,
      contentRects,
      edge,
      contentRoot,
    );
    if (probedEdge !== null) {
      return probedEdge;
    }
  }

  const caretRect = ambiguousBoundary
    ? (readVisualLineCaretRect(selection, caretRange, contentRoot) ??
      readCollapsedCaretRect(caretRange, contentRoot))
    : readCollapsedCaretRect(caretRange, contentRoot);
  if (!caretRect) {
    return false;
  }

  return isRectOnEdge(caretRect, contentRects, edge);
};
