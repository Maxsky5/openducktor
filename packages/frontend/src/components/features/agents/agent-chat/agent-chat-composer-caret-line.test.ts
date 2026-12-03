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

afterEach(() => {
  document.body.replaceChildren();
  const selection = globalThis.getSelection?.();
  selection?.removeAllRanges();
});

describe("agent-chat-composer-caret-line", () => {
  test("checks whether a collapsed caret sits on the first or last visual line", () => {
    const root = document.createElement("div");
    root.setAttribute("data-composer-content-root", "");
    root.setAttribute("contenteditable", "true");
    const segment = document.createElement("span");
    segment.dataset.textSegmentId = "seg-1";
    const textNode = document.createTextNode("line 1\nline 2\nline 3");
    segment.append(textNode);
    root.append(segment);
    document.body.append(root);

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
      const selection = globalThis.getSelection?.();
      if (!selection) throw new Error("Expected selection");

      const caret = document.createRange();
      caret.setStart(textNode, 0);
      caret.collapse(true);
      selection.removeAllRanges();
      selection.addRange(caret);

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
      const expanded = document.createRange();
      expanded.setStart(textNode, 0);
      expanded.setEnd(textNode, 4);
      selection.removeAllRanges();
      selection.addRange(expanded);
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
    const root = document.createElement("div");
    root.setAttribute("data-composer-content-root", "");
    root.setAttribute("contenteditable", "true");
    const segment = document.createElement("span");
    segment.dataset.textSegmentId = "seg-wrap";
    const textNode = document.createTextNode("alpha beta gamma delta epsilon zeta eta");
    segment.append(textNode);
    root.append(segment);
    document.body.append(root);

    const wrapOffset = 23;
    const line1Rect = rect(13, 17);
    const line2Rect = rect(37, 17);
    let affinity: "upstream" | "downstream" = "upstream";
    let addRangeCalls = 0;

    const selection = globalThis.getSelection?.();
    if (!selection) throw new Error("Expected selection");

    const setCollapsed = (offset: number): void => {
      const range = document.createRange();
      range.setStart(textNode, offset);
      range.collapse(true);
      selection.removeAllRanges();
      selection.addRange(range);
    };

    const setRange = (start: number, end: number): void => {
      const range = document.createRange();
      range.setStart(textNode, start);
      range.setEnd(textNode, end);
      selection.removeAllRanges();
      selection.addRange(range);
    };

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
          setRange(0, wrapOffset);
        }
        return;
      }
      if (alter === "extend" && direction === "forward") {
        if (current.startOffset === wrapOffset && affinity === "downstream") {
          setRange(wrapOffset, textNode.length);
        }
        return;
      }
      if (alter === "move" && direction === "forward") {
        affinity = "upstream";
        setCollapsed(wrapOffset);
        return;
      }
      if (alter === "move" && direction === "backward") {
        affinity = "downstream";
        setCollapsed(wrapOffset);
      }
    };

    try {
      // End of line 1 at wrapOffset (upstream affinity)
      affinity = "upstream";
      setCollapsed(wrapOffset);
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
      setCollapsed(wrapOffset);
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
      setCollapsed(5);
      expect(isComposerCaretOnEdgeLine(root, "first")).toBe(true);
      expect(modifyCalls).toBe(0);
    } finally {
      selection.modify = originalModify;
      addRangeSpy.mockRestore();
      clientRectsSpy.mockRestore();
    }
  });

  test("probes soft wraps with forward-back line moves to preserve vertical column in two-line drafts", () => {
    const root = document.createElement("div");
    root.setAttribute("data-composer-content-root", "");
    root.setAttribute("contenteditable", "true");
    const segment = document.createElement("span");
    segment.dataset.textSegmentId = "seg-2line-wrap";
    const text = "hi Supercalifragilisticexpialidocious";
    const textNode = document.createTextNode(text);
    segment.append(textNode);
    root.append(segment);
    document.body.append(root);

    const wrapOffset = text.indexOf("Super");
    const line1Rect = rect(13, 17);
    const line2Rect = rect(37, 17);
    let affinity: "upstream" | "downstream" = "upstream";
    let moveLastLineToEnd = true;
    const modifyCalls: Array<[string | undefined, string | undefined, string | undefined]> = [];

    const selection = globalThis.getSelection?.();
    if (!selection) throw new Error("Expected selection");

    const setCollapsed = (offset: number): void => {
      const range = document.createRange();
      range.setStart(textNode, offset);
      range.collapse(true);
      selection.removeAllRanges();
      selection.addRange(range);
    };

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
          setCollapsed(23);
          return;
        }
        if (currentOffset === wrapOffset && affinity === "downstream" && moveLastLineToEnd) {
          setCollapsed(text.length);
        }
        return;
      }
      if (direction === "backward") {
        if (currentOffset === 23) {
          affinity = "upstream";
          setCollapsed(wrapOffset);
          return;
        }
        setCollapsed(0);
      }
    };

    try {
      // End of short line 1 at wrapOffset (upstream): forward to col 23 and back without lineboundary
      affinity = "upstream";
      setCollapsed(wrapOffset);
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
      // Only the 4 simulated setCollapsed calls inside selection.modify, no extra restore addRange.
      expect(addRangeSpy.mock.calls.length - addRangeBefore).toBe(4);

      // Start of line 2 at wrapOffset (downstream), macOS behavior (forward moves to line end)
      affinity = "downstream";
      moveLastLineToEnd = true;
      setCollapsed(wrapOffset);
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
      setCollapsed(wrapOffset);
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
    const root = document.createElement("div");
    root.setAttribute("data-composer-content-root", "");
    root.setAttribute("contenteditable", "true");
    const segment = document.createElement("span");
    segment.dataset.textSegmentId = "seg-nested-wrap";
    const text = "alpha beta gamma delta epsilon zeta";
    const textNode = document.createTextNode(text);
    segment.append(textNode);
    root.append(segment);
    document.body.append(root);

    const wrap1 = 11;
    const wrap2 = 23;
    const line1Rect = rect(13, 17);
    const line2Rect = rect(37, 17);
    const line3Rect = rect(61, 17);
    const modifyCalls: Array<[string | undefined, string | undefined, string | undefined]> = [];

    const selection = globalThis.getSelection?.();
    if (!selection) throw new Error("Expected selection");

    const setRange = (start: number, end: number): void => {
      const range = document.createRange();
      range.setStart(textNode, start);
      range.setEnd(textNode, end);
      selection.removeAllRanges();
      selection.addRange(range);
    };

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
          setRange(wrap2, wrap2);
        } else if (direction === "backward") {
          setRange(wrap1, wrap1);
        }
        return;
      }
      if (granularity === "lineboundary") {
        if (alter === "extend" && direction === "forward") {
          setRange(wrap1, wrap2);
        } else if (alter === "move" && direction === "backward") {
          setRange(wrap1, wrap1);
        }
      }
    };

    try {
      setRange(wrap1, wrap1);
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
    const root = document.createElement("div");
    root.setAttribute("data-composer-content-root", "");
    root.setAttribute("contenteditable", "true");
    const segment = document.createElement("span");
    segment.dataset.textSegmentId = "seg-blank";
    const textNode = document.createTextNode("line1\n\nline3");
    segment.append(textNode);
    root.append(segment);
    document.body.append(root);

    const line1 = rect(13, 17);
    const line2 = rect(37, 17, 0);
    const line3 = rect(61, 17);

    const clientRectsSpy = spyOn(Range.prototype, "getClientRects").mockImplementation(function (
      this: Range,
    ) {
      if (this.startContainer === root) {
        return rectList([line1, line2, line3]);
      }
      if (this.collapsed) {
        return rectList([]);
      }
      if (this.startContainer === textNode && this.startOffset === 6 && this.endOffset === 7) {
        return rectList([line2]);
      }
      return rectList([]);
    });
    const rangeBoundSpy = spyOn(Range.prototype, "getBoundingClientRect").mockImplementation(() =>
      rect(0, 0, 0),
    );
    const segBoundSpy = spyOn(segment, "getBoundingClientRect").mockImplementation(() =>
      rect(13, 65),
    );

    try {
      const selection = globalThis.getSelection?.();
      if (!selection) throw new Error("Expected selection");
      const caret = document.createRange();
      caret.setStart(textNode, 6);
      caret.collapse(true);
      selection.removeAllRanges();
      selection.addRange(caret);

      expect(isComposerCaretOnEdgeLine(root, "first")).toBe(false);
      expect(isComposerCaretOnEdgeLine(root, "last")).toBe(false);
    } finally {
      clientRectsSpy.mockRestore();
      rangeBoundSpy.mockRestore();
      segBoundSpy.mockRestore();
    }
  });
});
