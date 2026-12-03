import {
  getClosestTextSegmentElement,
  getComposerContentRoot,
  isComposerChipElement,
} from "./agent-chat-composer-selection";

const LINE_EDGE_TOLERANCE_PX = 1;

type ContentVerticalBounds = {
  minBottom: number;
  maxTop: number;
};

type SoftWrapBoundary = {
  beforeRect: DOMRect;
  afterRect: DOMRect;
};

type SelectionRestore = {
  isAtSavedPosition: () => boolean;
  isBeforeSavedPosition: () => boolean;
  restoreExactRange: () => void;
};

type BoundaryProbeResult = { kind: "collapsed" } | { kind: "measured"; rect: DOMRect | null };

const createSelectionRestore = (selection: Selection, savedRange: Range): SelectionRestore => ({
  isAtSavedPosition: (): boolean =>
    selection.isCollapsed &&
    selection.anchorNode === savedRange.startContainer &&
    selection.anchorOffset === savedRange.startOffset,
  isBeforeSavedPosition: (): boolean =>
    selection.rangeCount > 0 &&
    selection.isCollapsed &&
    selection.getRangeAt(0).compareBoundaryPoints(Range.START_TO_START, savedRange) < 0,
  restoreExactRange: (): void => {
    selection.removeAllRanges();
    selection.addRange(savedRange.cloneRange());
  },
});

const isNodeInsideRoot = (node: Node, root: HTMLElement): boolean =>
  node === root || root.contains(node);

const hasRectHeight = (rect: DOMRect | undefined): rect is DOMRect =>
  rect !== undefined && rect.height > 0;

const hasMeasuredRect = (rect: DOMRect | undefined): rect is DOMRect =>
  rect !== undefined && (rect.height > 0 || rect.width > 0);

const readHeightRectEdge = (rects: DOMRectList, edge: "start" | "end"): DOMRect | null => {
  if (edge === "start") {
    for (let index = 0; index < rects.length; index += 1) {
      const rect = rects[index];
      if (hasRectHeight(rect)) {
        return rect;
      }
    }
    return null;
  }

  for (let index = rects.length - 1; index >= 0; index -= 1) {
    const rect = rects[index];
    if (hasRectHeight(rect)) {
      return rect;
    }
  }
  return null;
};

const readContentVerticalBounds = (contentRoot: HTMLElement): ContentVerticalBounds | null => {
  const contentRange = contentRoot.ownerDocument.createRange();
  contentRange.selectNodeContents(contentRoot);
  const rects = contentRange.getClientRects();
  let minBottom = Number.POSITIVE_INFINITY;
  let maxTop = Number.NEGATIVE_INFINITY;
  let found = false;

  for (let index = 0; index < rects.length; index += 1) {
    const rect = rects[index];
    if (!hasRectHeight(rect)) {
      continue;
    }
    found = true;
    if (rect.bottom < minBottom) {
      minBottom = rect.bottom;
    }
    if (rect.top > maxTop) {
      maxTop = rect.top;
    }
  }

  return found ? { minBottom, maxTop } : null;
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
  if (!isNodeInsideRoot(range.commonAncestorContainer, contentRoot)) {
    return null;
  }

  return readHeightRectEdge(range.getClientRects(), edge);
};

const isRectOnEdge = (
  caretRect: DOMRect,
  bounds: ContentVerticalBounds,
  edge: "first" | "last",
): boolean => {
  if (edge === "first") {
    return bounds.minBottom > caretRect.top + LINE_EDGE_TOLERANCE_PX;
  }
  return bounds.maxTop < caretRect.bottom - LINE_EDGE_TOLERANCE_PX;
};

const isRectBelowLine = (rect: DOMRect, refRect: DOMRect): boolean =>
  rect.top >= refRect.bottom - LINE_EDGE_TOLERANCE_PX;

const readCharRect = (textNode: Text, offset: number, ownerDocument: Document): DOMRect | null => {
  const charRange = ownerDocument.createRange();
  charRange.setStart(textNode, offset);
  charRange.setEnd(textNode, offset + 1);
  return readHeightRectEdge(charRange.getClientRects(), "start");
};

const readElementEdgeRect = (element: HTMLElement, edge: "start" | "end"): DOMRect | null => {
  const clientRect = readHeightRectEdge(element.getClientRects(), edge);
  if (clientRect) {
    return clientRect;
  }
  const boundingRect = element.getBoundingClientRect();
  return hasMeasuredRect(boundingRect) ? boundingRect : null;
};

const readRootChildCaretRect = (contentRoot: HTMLElement, childOffset: number): DOMRect | null => {
  const nextChild = contentRoot.childNodes[childOffset];
  if (nextChild instanceof HTMLElement) {
    const rect = readElementEdgeRect(nextChild, "start");
    if (rect) {
      return rect;
    }
  }
  const previousChild = childOffset > 0 ? contentRoot.childNodes[childOffset - 1] : undefined;
  if (previousChild instanceof HTMLElement) {
    const rect = readElementEdgeRect(previousChild, "end");
    if (rect) {
      return rect;
    }
  }
  return null;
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
  // Check chip boundaries first at text edges so carets at start/end of a plain segment bail out
  // without allocating a Range for the opposite character.
  if (offset === 0) {
    const beforeRect = readAdjacentChipRect(textNode, "before", contentRoot);
    if (!beforeRect) {
      return null;
    }
    const afterRect =
      text.length > 0
        ? readCharRect(textNode, 0, ownerDocument)
        : readAdjacentChipRect(textNode, "after", contentRoot);
    return afterRect ? { beforeRect, afterRect } : null;
  }

  if (offset === text.length) {
    const afterRect = readAdjacentChipRect(textNode, "after", contentRoot);
    if (!afterRect) {
      return null;
    }
    const beforeRect = readCharRect(textNode, offset - 1, ownerDocument);
    return beforeRect ? { beforeRect, afterRect } : null;
  }

  const beforeRect = readCharRect(textNode, offset - 1, ownerDocument);
  if (!beforeRect) {
    return null;
  }
  const afterRect = readCharRect(textNode, offset, ownerDocument);
  return afterRect ? { beforeRect, afterRect } : null;
};

// Detects when a caret offset straddles a soft wrap whose two sides disagree on `edge`.
// Only that boundary needs Selection.modify; skipping it elsewhere preserves vertical goal column.
const readAmbiguousSoftWrapBoundary = (
  caretRange: Range,
  contentRoot: HTMLElement,
  bounds: ContentVerticalBounds,
  edge: "first" | "last",
): SoftWrapBoundary | null => {
  const neighbors = readSoftWrapNeighborRects(caretRange, contentRoot);
  if (!neighbors) {
    return null;
  }

  return isRectOnEdge(neighbors.beforeRect, bounds, edge) !==
    isRectOnEdge(neighbors.afterRect, bounds, edge)
    ? neighbors
    : null;
};

const readCollapsedCaretRect = (caretRange: Range, contentRoot: HTMLElement): DOMRect | null => {
  const directRect = readHeightRectEdge(caretRange.getClientRects(), "start");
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

  // Element-anchored carets (empty text segments next to chips, or directly on contentRoot)
  // can report no range rect; fall back to the segment or adjacent child element rect.
  if (!(caretRange.startContainer instanceof Text)) {
    const segmentElement = getClosestTextSegmentElement(caretRange.startContainer, contentRoot);
    if (segmentElement) {
      const segmentEdge =
        caretRange.startContainer === segmentElement && caretRange.startOffset === 0
          ? "start"
          : "end";
      const segmentRect = readElementEdgeRect(segmentElement, segmentEdge);
      if (segmentRect) {
        return segmentRect;
      }
    }
    if (caretRange.startContainer === contentRoot) {
      return readRootChildCaretRect(contentRoot, caretRange.startOffset);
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
  restore: SelectionRestore,
  boundary: SoftWrapBoundary,
  bounds: ContentVerticalBounds,
  edge: "first" | "last",
  contentRoot: HTMLElement,
): boolean | null => {
  const { isAtSavedPosition, isBeforeSavedPosition, restoreExactRange } = restore;
  const afterIsLastLine = isRectOnEdge(boundary.afterRect, bounds, "last");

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
        if (stayedAfterForward) {
          return null;
        }
        return edge === "first";
      }
      const movedBeforeSaved = isBeforeSavedPosition();
      restoreExactRange();
      return movedBeforeSaved ? edge === "last" : null;
    }

    // 3+-line `edge === "first"` wrap: at least one visual line exists below `afterRect`.
    const movedRange =
      selection.rangeCount > 0 && selection.isCollapsed ? selection.getRangeAt(0) : null;
    const movedBelowAfter =
      movedRange !== null && isNodeInsideRoot(movedRange.startContainer, contentRoot)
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

// Fallback when a vertical line probe is inconclusive (nested wrap or narrow-to-wide line wrap).
// Extends within the current visual line via Selection.modify so caret affinity picks the side,
// then restores the exact position and affinity.
const readVisualLineCaretRect = (
  selection: Selection,
  restore: SelectionRestore,
  contentRoot: HTMLElement,
): DOMRect | null => {
  const { isAtSavedPosition, restoreExactRange } = restore;
  const restoreIfMoved = (): void => {
    if (!isAtSavedPosition()) {
      restoreExactRange();
    }
  };
  const probeBoundary = (
    extendDirection: "backward" | "forward",
    restoreDirection: "forward" | "backward",
    edge: "start" | "end",
  ): BoundaryProbeResult => {
    selection.modify("extend", extendDirection, "lineboundary");
    if (selection.isCollapsed) {
      restoreIfMoved();
      return { kind: "collapsed" };
    }
    const rect = readExtendedLineRect(selection, contentRoot, edge);
    selection.modify("move", restoreDirection, "lineboundary");
    restoreIfMoved();
    return { kind: "measured", rect };
  };

  try {
    const backward = probeBoundary("backward", "forward", "end");
    if (backward.kind === "measured") {
      return backward.rect;
    }
    const forward = probeBoundary("forward", "backward", "start");
    return forward.kind === "measured" ? forward.rect : null;
  } catch {
    restoreExactRange();
    return null;
  }
};

/** Tells if a collapsed caret sits on the first or last visual line of the editor content. */
export const isComposerCaretOnEdgeLine = (root: HTMLElement, edge: "first" | "last"): boolean => {
  const contentRoot = getComposerContentRoot(root);
  const selection = root.ownerDocument.defaultView?.getSelection() ?? globalThis.getSelection?.();
  if (!contentRoot || !selection || selection.rangeCount === 0 || !selection.isCollapsed) {
    return false;
  }

  const caretRange = selection.getRangeAt(0).cloneRange();
  if (!isNodeInsideRoot(caretRange.startContainer, contentRoot)) {
    return false;
  }

  const bounds = readContentVerticalBounds(contentRoot);
  if (!bounds) {
    return false;
  }

  const isMultiline = bounds.minBottom <= bounds.maxTop + LINE_EDGE_TOLERANCE_PX;
  if (!isMultiline) {
    return true;
  }

  if (selection.modify !== undefined) {
    const ambiguousBoundary = readAmbiguousSoftWrapBoundary(caretRange, contentRoot, bounds, edge);
    if (ambiguousBoundary) {
      const restore = createSelectionRestore(selection, caretRange);
      const probedEdge = probeVerticalWrapEdge(
        selection,
        restore,
        ambiguousBoundary,
        bounds,
        edge,
        contentRoot,
      );
      if (probedEdge !== null) {
        return probedEdge;
      }
      const visualRect = readVisualLineCaretRect(selection, restore, contentRoot);
      if (visualRect) {
        return isRectOnEdge(visualRect, bounds, edge);
      }
    }
  }

  const caretRect = readCollapsedCaretRect(caretRange, contentRoot);
  if (!caretRect) {
    return false;
  }

  return isRectOnEdge(caretRect, bounds, edge);
};
