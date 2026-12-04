import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { isComposerCaretOnEdgeLine } from "./agent-chat-composer-caret-line";
import { setCaretOffsetWithinElement } from "./agent-chat-composer-selection";

const rect = (top: number, height: number, width = 100): DOMRect =>
  new DOMRect(0, top, width, height);

const rectList = (rects: DOMRect[]): DOMRectList => {
  const list: DOMRectList = {
    length: rects.length,
    item: (index: number) => rects[index] ?? null,
    [Symbol.iterator]: () => rects[Symbol.iterator](),
  };
  for (let index = 0; index < rects.length; index += 1) {
    const entry = rects[index];
    if (entry) {
      list[index] = entry;
    }
  }
  return list;
};

const mountTextSegment = (text: string, segmentId: string) => {
  const root = document.createElement("div");
  root.setAttribute("data-composer-content-root", "");
  root.setAttribute("contenteditable", "true");
  const segment = document.createElement("span");
  segment.dataset.textSegmentId = segmentId;
  const textNode = document.createTextNode(text);
  segment.append(textNode);
  root.append(segment);
  document.body.append(root);
  return { root, segment, textNode };
};

const setTextRange = (textNode: Text, start: number, end = start): Selection => {
  const selection = globalThis.getSelection?.();
  if (!selection) {
    throw new Error("Expected selection");
  }
  const range = document.createRange();
  range.setStart(textNode, start);
  range.setEnd(textNode, end);
  selection.removeAllRanges();
  selection.addRange(range);
  return selection;
};

afterEach(() => {
  document.body.replaceChildren();
  const selection = globalThis.getSelection?.();
  selection?.removeAllRanges();
});

describe("agent-chat-composer-caret-line", () => {
  test("checks whether a collapsed caret sits on the first or last visual line", () => {
    const { root, textNode } = mountTextSegment("line 1\nline 2\nline 3", "seg-1");

    const lineRects = [rect(12, 20), rect(36, 20), rect(60, 20)];
    let activeCaretRect: DOMRect | null = lineRects[0] ?? null;

    const clientRectsSpy = spyOn(Range.prototype, "getClientRects").mockImplementation(function (
      this: Range,
    ) {
      if (this.collapsed) {
        return rectList(activeCaretRect ? [activeCaretRect] : []);
      }
      return rectList(lineRects);
    });

    try {
      setTextRange(textNode, 0);

      // First visual line
      activeCaretRect = rect(12, 20, 0);
      expect(isComposerCaretOnEdgeLine(root, "first")).toBe(true);
      expect(isComposerCaretOnEdgeLine(root, "last")).toBe(false);

      // Middle visual line
      activeCaretRect = rect(36, 20, 0);
      expect(isComposerCaretOnEdgeLine(root, "first")).toBe(false);
      expect(isComposerCaretOnEdgeLine(root, "last")).toBe(false);

      // Last visual line (including a zero-width trailing blank line sentinel)
      activeCaretRect = rect(60, 20, 0);
      expect(isComposerCaretOnEdgeLine(root, "first")).toBe(false);
      expect(isComposerCaretOnEdgeLine(root, "last")).toBe(true);

      // Non-collapsed selection is never on an edge caret line
      setTextRange(textNode, 0, 4);
      expect(isComposerCaretOnEdgeLine(root, "first")).toBe(false);
      expect(isComposerCaretOnEdgeLine(root, "last")).toBe(false);
    } finally {
      clientRectsSpy.mockRestore();
    }
  });

  test("measures the holding text segment when a collapsed caret next to a chip has no range rect", () => {
    const root = document.createElement("div");
    root.setAttribute("data-composer-content-root", "");
    root.setAttribute("contenteditable", "true");
    const before = document.createElement("span");
    before.dataset.textSegmentId = "before";
    before.textContent = "Line 1\n";
    const chip = document.createElement("span");
    chip.dataset.chipSegmentId = "chip-1";
    chip.setAttribute("contenteditable", "false");
    const after = document.createElement("span");
    after.dataset.textSegmentId = "after";
    root.append(before, chip, after);
    document.body.append(root);

    let contentLineRects = [rect(10, 24)];
    let afterRect = rect(22, 0, 1);

    const clientRectsSpy = spyOn(Range.prototype, "getClientRects").mockImplementation(function (
      this: Range,
    ) {
      return this.collapsed ? rectList([]) : rectList(contentLineRects);
    });
    const rangeBoundSpy = spyOn(Range.prototype, "getBoundingClientRect").mockImplementation(() =>
      rect(0, 0, 0),
    );
    const afterBoundSpy = spyOn(after, "getBoundingClientRect").mockImplementation(() => afterRect);

    try {
      setCaretOffsetWithinElement(after, 0);

      // Single line ending with a taller 24px chip and a 0-height aligned empty span
      expect(isComposerCaretOnEdgeLine(root, "first")).toBe(true);
      expect(isComposerCaretOnEdgeLine(root, "last")).toBe(true);

      // Second line ending with a chip after text on line 1
      contentLineRects = [rect(12, 20), rect(34, 24)];
      afterRect = rect(46, 0, 1);
      expect(isComposerCaretOnEdgeLine(root, "first")).toBe(false);
      expect(isComposerCaretOnEdgeLine(root, "last")).toBe(true);
    } finally {
      clientRectsSpy.mockRestore();
      rangeBoundSpy.mockRestore();
      afterBoundSpy.mockRestore();
    }
  });

  test("distinguishes both sides of the same soft-wrap offset via selection.modify and preserves caret affinity", () => {
    const { root, textNode } = mountTextSegment(
      "alpha beta gamma delta epsilon zeta eta",
      "seg-wrap",
    );

    const wrapOffset = 23;
    const line1Rect = rect(13, 17);
    const line2Rect = rect(37, 17);
    let affinity: "upstream" | "downstream" = "upstream";
    let addRangeCalls = 0;

    const selection = setTextRange(textNode, wrapOffset);
    const originalModify = selection.modify;
    const addRangeSpy = spyOn(selection, "addRange");
    const clientRectsSpy = spyOn(Range.prototype, "getClientRects").mockImplementation(function (
      this: Range,
    ) {
      if (this.startContainer === root) {
        return rectList([line1Rect, line2Rect]);
      }
      if (this.collapsed) {
        // Simulates Chromium reporting both line rects for the shared wrap offset.
        return rectList([line1Rect, line2Rect]);
      }
      if (this.endOffset <= wrapOffset) {
        return rectList([line1Rect]);
      }
      if (this.startOffset >= wrapOffset) {
        return rectList([line2Rect]);
      }
      return rectList([line1Rect, line2Rect]);
    });

    selection.modify = (alter?: string, direction?: string, granularity?: string) => {
      if (granularity !== "lineboundary") return;
      const current = selection.getRangeAt(0);
      if (alter === "extend" && direction === "backward") {
        if (current.startOffset === wrapOffset && affinity === "upstream") {
          setTextRange(textNode, 0, wrapOffset);
        }
        return;
      }
      if (alter === "extend" && direction === "forward") {
        if (current.startOffset === wrapOffset && affinity === "downstream") {
          setTextRange(textNode, wrapOffset, textNode.length);
        }
        return;
      }
      if (alter === "move" && direction === "forward") {
        affinity = "upstream";
        setTextRange(textNode, wrapOffset);
        return;
      }
      if (alter === "move" && direction === "backward") {
        affinity = "downstream";
        setTextRange(textNode, wrapOffset);
      }
    };

    try {
      // End of line 1 at wrapOffset (upstream affinity)
      affinity = "upstream";
      setTextRange(textNode, wrapOffset);
      addRangeCalls = addRangeSpy.mock.calls.length;
      expect(isComposerCaretOnEdgeLine(root, "first")).toBe(true);
      expect(isComposerCaretOnEdgeLine(root, "last")).toBe(false);
      // Restored via modify("move", "forward", "lineboundary") without resetting affinity via extra addRange.
      expect(affinity).toBe("upstream");
      expect(selection.isCollapsed).toBe(true);
      expect(selection.anchorOffset).toBe(wrapOffset);
      expect(addRangeSpy.mock.calls.length - addRangeCalls).toBe(4);

      // Start of line 2 at the exact same wrapOffset (downstream affinity)
      affinity = "downstream";
      setTextRange(textNode, wrapOffset);
      expect(isComposerCaretOnEdgeLine(root, "first")).toBe(false);
      expect(isComposerCaretOnEdgeLine(root, "last")).toBe(true);
      expect(affinity).toBe("downstream");
      expect(selection.isCollapsed).toBe(true);
      expect(selection.anchorOffset).toBe(wrapOffset);

      // An interior offset does not touch Selection.modify, preserving vertical navigation column.
      let modifyCalls = 0;
      selection.modify = () => {
        modifyCalls += 1;
      };
      setTextRange(textNode, 5);
      expect(isComposerCaretOnEdgeLine(root, "first")).toBe(true);
      expect(modifyCalls).toBe(0);
    } finally {
      selection.modify = originalModify;
      addRangeSpy.mockRestore();
      clientRectsSpy.mockRestore();
    }
  });

  test("probes soft wraps with forward-back line moves to preserve vertical column in two-line drafts", () => {
    const text = "hi Supercalifragilisticexpialidocious";
    const { root, textNode } = mountTextSegment(text, "seg-2line-wrap");

    const wrapOffset = text.indexOf("Super");
    const line1Rect = rect(13, 17);
    const line2Rect = rect(37, 17);
    let affinity: "upstream" | "downstream" = "upstream";
    let moveLastLineToEnd = true;
    const modifyCalls: Array<[string | undefined, string | undefined, string | undefined]> = [];

    const selection = setTextRange(textNode, wrapOffset);
    const originalModify = selection.modify;
    const addRangeSpy = spyOn(selection, "addRange");
    const clientRectsSpy = spyOn(Range.prototype, "getClientRects").mockImplementation(function (
      this: Range,
    ) {
      if (this.startContainer === root) {
        return rectList([line1Rect, line2Rect]);
      }
      if (this.collapsed) {
        if (this.startOffset < wrapOffset) return rectList([line1Rect]);
        if (this.startOffset === wrapOffset) return rectList([line1Rect, line2Rect]);
        return rectList([line2Rect]);
      }
      if (this.endOffset <= wrapOffset) return rectList([line1Rect]);
      if (this.startOffset >= wrapOffset) return rectList([line2Rect]);
      return rectList([line1Rect, line2Rect]);
    });

    selection.modify = (alter?: string, direction?: string, granularity?: string) => {
      modifyCalls.push([alter, direction, granularity]);
      if (alter !== "move" || granularity !== "line") {
        throw new Error(`Unexpected modify call: ${alter} ${direction} ${granularity}`);
      }
      const currentOffset = selection.getRangeAt(0).startOffset;
      if (direction === "forward") {
        if (currentOffset === wrapOffset && affinity === "upstream") {
          setTextRange(textNode, 23);
          return;
        }
        if (currentOffset === wrapOffset && affinity === "downstream" && moveLastLineToEnd) {
          setTextRange(textNode, text.length);
        }
        return;
      }
      if (direction === "backward") {
        if (currentOffset === 23) {
          affinity = "upstream";
          setTextRange(textNode, wrapOffset);
          return;
        }
        setTextRange(textNode, 0);
      }
    };

    try {
      // End of short line 1 at wrapOffset (upstream): forward to col 23 and back without lineboundary
      affinity = "upstream";
      setTextRange(textNode, wrapOffset);
      modifyCalls.length = 0;
      const addRangeBefore = addRangeSpy.mock.calls.length;
      expect(isComposerCaretOnEdgeLine(root, "last")).toBe(false);
      expect(isComposerCaretOnEdgeLine(root, "first")).toBe(true);
      expect(modifyCalls).toEqual([
        ["move", "forward", "line"],
        ["move", "backward", "line"],
        ["move", "forward", "line"],
        ["move", "backward", "line"],
      ]);
      expect(affinity).toBe("upstream");
      expect(selection.anchorOffset).toBe(wrapOffset);
      // Only the 4 simulated setTextRange calls inside selection.modify, no extra restore addRange.
      expect(addRangeSpy.mock.calls.length - addRangeBefore).toBe(4);

      // Start of line 2 at wrapOffset (downstream), macOS behavior (forward moves to line end)
      affinity = "downstream";
      moveLastLineToEnd = true;
      setTextRange(textNode, wrapOffset);
      modifyCalls.length = 0;
      expect(isComposerCaretOnEdgeLine(root, "last")).toBe(true);
      expect(isComposerCaretOnEdgeLine(root, "first")).toBe(false);
      expect(modifyCalls).toEqual([
        ["move", "forward", "line"],
        ["move", "backward", "line"],
        ["move", "forward", "line"],
        ["move", "backward", "line"],
      ]);
      expect(selection.anchorOffset).toBe(wrapOffset);

      // Start of line 2 at wrapOffset (downstream), non-macOS behavior (forward stays on last line)
      affinity = "downstream";
      moveLastLineToEnd = false;
      setTextRange(textNode, wrapOffset);
      modifyCalls.length = 0;
      expect(isComposerCaretOnEdgeLine(root, "last")).toBe(true);
      expect(isComposerCaretOnEdgeLine(root, "first")).toBe(false);
      expect(modifyCalls).toEqual([
        ["move", "forward", "line"],
        ["move", "backward", "line"],
        ["move", "forward", "line"],
        ["move", "backward", "line"],
      ]);
      expect(selection.anchorOffset).toBe(wrapOffset);
    } finally {
      selection.modify = originalModify;
      addRangeSpy.mockRestore();
      clientRectsSpy.mockRestore();
    }
  });

  test("falls back to lineboundary when a first-edge vertical probe lands on another soft-wrap boundary", () => {
    const { root, textNode } = mountTextSegment(
      "alpha beta gamma delta epsilon zeta",
      "seg-nested-wrap",
    );

    const wrap1 = 11;
    const wrap2 = 23;
    const line1Rect = rect(13, 17);
    const line2Rect = rect(37, 17);
    const line3Rect = rect(61, 17);
    const modifyCalls: Array<[string | undefined, string | undefined, string | undefined]> = [];

    const selection = setTextRange(textNode, wrap1);
    const originalModify = selection.modify;
    const clientRectsSpy = spyOn(Range.prototype, "getClientRects").mockImplementation(function (
      this: Range,
    ) {
      if (this.startContainer === root) {
        return rectList([line1Rect, line2Rect, line3Rect]);
      }
      if (this.collapsed) {
        // Both wrap offsets report the upper rect first, which would misclassify wrap2 without neighbor check.
        if (this.startOffset === wrap1) return rectList([line1Rect, line2Rect]);
        if (this.startOffset === wrap2) return rectList([line2Rect, line3Rect]);
        return rectList([line2Rect]);
      }
      if (this.endOffset <= wrap1) return rectList([line1Rect]);
      if (this.startOffset >= wrap1 && this.endOffset <= wrap2) return rectList([line2Rect]);
      if (this.startOffset >= wrap2) return rectList([line3Rect]);
      return rectList([line1Rect, line2Rect, line3Rect]);
    });

    selection.modify = (alter?: string, direction?: string, granularity?: string) => {
      modifyCalls.push([alter, direction, granularity]);
      if (granularity === "line") {
        if (direction === "forward") {
          // Moving down from start of line 2 (wrap1) lands on start of line 3 (wrap2).
          setTextRange(textNode, wrap2);
        } else if (direction === "backward") {
          setTextRange(textNode, wrap1);
        }
        return;
      }
      if (granularity === "lineboundary") {
        if (alter === "extend" && direction === "forward") {
          setTextRange(textNode, wrap1, wrap2);
        } else if (alter === "move" && direction === "backward") {
          setTextRange(textNode, wrap1);
        }
      }
    };

    try {
      setTextRange(textNode, wrap1);
      expect(isComposerCaretOnEdgeLine(root, "first")).toBe(false);
      expect(modifyCalls).toEqual([
        ["move", "forward", "line"],
        ["move", "backward", "line"],
        ["extend", "backward", "lineboundary"],
        ["extend", "forward", "lineboundary"],
        ["move", "backward", "lineboundary"],
      ]);
      expect(selection.isCollapsed).toBe(true);
      expect(selection.anchorOffset).toBe(wrap1);
    } finally {
      selection.modify = originalModify;
      clientRectsSpy.mockRestore();
    }
  });

  test("measures the newline character on a blank line when a collapsed caret reports no rect", () => {
    const { root, segment, textNode } = mountTextSegment("\nline2\n\nline4", "seg-blank");

    const line1 = rect(13, 17, 0);
    const line2 = rect(37, 17);
    const line3 = rect(61, 17, 0);
    const line4 = rect(85, 17);

    const clientRectsSpy = spyOn(Range.prototype, "getClientRects").mockImplementation(function (
      this: Range,
    ) {
      if (this.startContainer === root) {
        return rectList([line1, line2, line3, line4]);
      }
      if (this.collapsed) {
        return rectList([]);
      }
      if (this.startContainer === textNode && this.startOffset === 0 && this.endOffset === 1) {
        return rectList([line1]);
      }
      if (this.startContainer === textNode && this.startOffset === 7 && this.endOffset === 8) {
        return rectList([line3]);
      }
      return rectList([]);
    });
    const rangeBoundSpy = spyOn(Range.prototype, "getBoundingClientRect").mockImplementation(() =>
      rect(0, 0, 0),
    );
    const segBoundSpy = spyOn(segment, "getBoundingClientRect").mockImplementation(() =>
      rect(13, 89),
    );

    try {
      // Leading blank line: positive edge check ensures the newline char fallback actually ran.
      setTextRange(textNode, 0);
      expect(isComposerCaretOnEdgeLine(root, "first")).toBe(true);
      expect(isComposerCaretOnEdgeLine(root, "last")).toBe(false);

      // Middle blank line: negative check for both edges.
      setTextRange(textNode, 7);
      expect(isComposerCaretOnEdgeLine(root, "first")).toBe(false);
      expect(isComposerCaretOnEdgeLine(root, "last")).toBe(false);
    } finally {
      clientRectsSpy.mockRestore();
      rangeBoundSpy.mockRestore();
      segBoundSpy.mockRestore();
    }
  });

  test("uses the edge line fragment rect for element-anchored carets on a wrapped text segment", () => {
    const { root, segment } = mountTextSegment(
      "first wrapped line second wrapped line",
      "seg-wrap",
    );

    const firstLine = rect(13, 20, 120);
    const lastLine = rect(37, 20, 110);
    const rangeClientRectsSpy = spyOn(Range.prototype, "getClientRects").mockImplementation(
      function (this: Range) {
        if (this.startContainer === root) {
          return rectList([firstLine, lastLine]);
        }
        return rectList([]);
      },
    );
    const rangeBoundSpy = spyOn(Range.prototype, "getBoundingClientRect").mockImplementation(() =>
      rect(0, 0, 0),
    );
    const segClientRectsSpy = spyOn(segment, "getClientRects").mockImplementation(() =>
      rectList([firstLine, lastLine]),
    );
    const segBoundSpy = spyOn(segment, "getBoundingClientRect").mockImplementation(() =>
      rect(13, 44, 120),
    );

    try {
      const selection = globalThis.getSelection?.();
      if (!selection) {
        throw new Error("Expected selection");
      }

      const startRange = document.createRange();
      startRange.setStart(segment, 0);
      startRange.collapse(true);
      selection.removeAllRanges();
      selection.addRange(startRange);
      expect(isComposerCaretOnEdgeLine(root, "first")).toBe(true);
      expect(isComposerCaretOnEdgeLine(root, "last")).toBe(false);

      const endRange = document.createRange();
      endRange.setStart(segment, segment.childNodes.length);
      endRange.collapse(true);
      selection.removeAllRanges();
      selection.addRange(endRange);
      expect(isComposerCaretOnEdgeLine(root, "first")).toBe(false);
      expect(isComposerCaretOnEdgeLine(root, "last")).toBe(true);
    } finally {
      rangeClientRectsSpy.mockRestore();
      rangeBoundSpy.mockRestore();
      segClientRectsSpy.mockRestore();
      segBoundSpy.mockRestore();
    }
  });

  test("resolves element-anchored carets directly on contentRoot next to chips on single and multiline drafts", () => {
    const root = document.createElement("div");
    root.setAttribute("data-composer-content-root", "");
    root.setAttribute("contenteditable", "true");
    const before = document.createElement("span");
    before.dataset.textSegmentId = "before";
    before.textContent = "Line 1\n";
    const chip = document.createElement("span");
    chip.dataset.chipSegmentId = "chip-1";
    chip.setAttribute("contenteditable", "false");
    const after = document.createElement("span");
    after.dataset.textSegmentId = "after";
    root.append(before, chip, after);
    document.body.append(root);

    let contentLineRects = [rect(10, 24)];
    const beforeClientRectsSpy = spyOn(before, "getClientRects").mockImplementation(() =>
      rectList([rect(12, 20)]),
    );
    const chipClientRectsSpy = spyOn(chip, "getClientRects").mockImplementation(() =>
      rectList([rect(34, 24)]),
    );
    const afterClientRectsSpy = spyOn(after, "getClientRects").mockImplementation(() =>
      rectList([]),
    );
    const afterBoundSpy = spyOn(after, "getBoundingClientRect").mockImplementation(() =>
      rect(46, 0, 1),
    );
    const clientRectsSpy = spyOn(Range.prototype, "getClientRects").mockImplementation(function (
      this: Range,
    ) {
      return this.collapsed ? rectList([]) : rectList(contentLineRects);
    });
    const rangeBoundSpy = spyOn(Range.prototype, "getBoundingClientRect").mockImplementation(() =>
      rect(0, 0, 0),
    );

    const placeRootCaret = (offset: number): void => {
      const selection = globalThis.getSelection?.();
      if (!selection) throw new Error("Expected selection");
      const range = document.createRange();
      range.setStart(root, offset);
      range.collapse(true);
      selection.removeAllRanges();
      selection.addRange(range);
    };

    try {
      // Single-line content returns true immediately for a root-anchored caret.
      placeRootCaret(1);
      expect(isComposerCaretOnEdgeLine(root, "first")).toBe(true);
      expect(isComposerCaretOnEdgeLine(root, "last")).toBe(true);

      // Multiline content: root caret at index 0 is on line 1; index 1 (before chip) and index 3 (end) are on line 2.
      contentLineRects = [rect(12, 20), rect(34, 24)];
      placeRootCaret(0);
      expect(isComposerCaretOnEdgeLine(root, "first")).toBe(true);
      expect(isComposerCaretOnEdgeLine(root, "last")).toBe(false);

      placeRootCaret(1);
      expect(isComposerCaretOnEdgeLine(root, "first")).toBe(false);
      expect(isComposerCaretOnEdgeLine(root, "last")).toBe(true);

      placeRootCaret(3);
      expect(isComposerCaretOnEdgeLine(root, "first")).toBe(false);
      expect(isComposerCaretOnEdgeLine(root, "last")).toBe(true);
    } finally {
      beforeClientRectsSpy.mockRestore();
      chipClientRectsSpy.mockRestore();
      afterClientRectsSpy.mockRestore();
      afterBoundSpy.mockRestore();
      clientRectsSpy.mockRestore();
      rangeBoundSpy.mockRestore();
    }
  });

  test("falls back safely when a last-line probe does not land before savedRange and clones restored ranges", () => {
    const text = "hi Supercalifragilisticexpialidocious";
    const { root, textNode } = mountTextSegment(text, "seg-safe-fallback");
    const wrapOffset = text.indexOf("Super");
    const line1Rect = rect(13, 17);
    const line2Rect = rect(37, 17);

    const selection = setTextRange(textNode, wrapOffset);
    const originalModify = selection.modify;
    const originalAddRange = selection.addRange.bind(selection);
    const addedRanges: Range[] = [];
    const addRangeSpy = spyOn(selection, "addRange").mockImplementation((range: Range) => {
      addedRanges.push(range);
      originalAddRange(range);
    });
    const clientRectsSpy = spyOn(Range.prototype, "getClientRects").mockImplementation(function (
      this: Range,
    ) {
      if (this.startContainer === root) return rectList([line1Rect, line2Rect]);
      if (this.collapsed) return rectList([line1Rect, line2Rect]);
      if (this.endOffset <= wrapOffset) return rectList([line1Rect]);
      if (this.startOffset >= wrapOffset) return rectList([line2Rect]);
      return rectList([line1Rect, line2Rect]);
    });

    selection.modify = (alter?: string, direction?: string, granularity?: string) => {
      if (granularity === "line") {
        // Simulate an unexpected anchor shift after wrapOffset (not strictly before savedRange).
        if (direction === "forward") setTextRange(textNode, 10);
        if (direction === "backward") setTextRange(textNode, wrapOffset + 1);
        return;
      }
      if (granularity === "lineboundary") {
        // Mutate the previously added range in-place to simulate Gecko Range aliasing.
        const lastAdded = addedRanges.at(-1);
        if (alter === "extend" && direction === "backward") {
          lastAdded?.setStart(textNode, 0);
          setTextRange(textNode, 0, wrapOffset);
        } else if (alter === "move" && direction === "forward") {
          setTextRange(textNode, wrapOffset);
        }
      }
    };

    try {
      setTextRange(textNode, wrapOffset);
      // Should NOT misclassify as last line; falls back to lineboundary -> line 1 (false for "last").
      expect(isComposerCaretOnEdgeLine(root, "last")).toBe(false);
      expect(selection.isCollapsed).toBe(true);
      expect(selection.anchorOffset).toBe(wrapOffset);
    } finally {
      selection.modify = originalModify;
      addRangeSpy.mockRestore();
      clientRectsSpy.mockRestore();
    }
  });
});
