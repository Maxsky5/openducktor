import "@openducktor/frontend-core/test-support/dom-environment";
import { describe, expect, test } from "bun:test";
import { act, renderHook } from "@testing-library/react";
import type { Nodes } from "mdast";
import type { ReactNode } from "react";
import type { CitationMarkStart } from "./citation-text";
import {
  type MarkdownMarkLayout,
  MarkdownMarkRevealContext,
  MarkdownMarkStartContext,
} from "./markdown-context";
import { useMarkLine } from "./use-mark-line";

const node: Nodes = { type: "text", value: "The sync copied tags without their note link." };
const nodes = [node];
const startAt = (offset: number): CitationMarkStart => ({
  blockIndex: 0,
  node,
  offset,
  inText: true,
});

describe("useMarkLine", () => {
  test("reports the line again for each opened citation, also for the same passage", () => {
    const reports: MarkdownMarkLayout[] = [];
    const reveal = (mark: MarkdownMarkLayout | null) => {
      if (mark !== null) reports.push(mark);
    };
    let start = startAt(29);
    const wrapper = ({ children }: { children: ReactNode }) => (
      <MarkdownMarkRevealContext value={reveal}>
        <MarkdownMarkStartContext value={start}>{children}</MarkdownMarkStartContext>
      </MarkdownMarkRevealContext>
    );
    const { result, rerender } = renderHook(() => useMarkLine(nodes, 0), { wrapper });
    const markLine = result.current;
    if (markLine === null) throw new Error("The text view holds the start of the passage.");
    // SAFETY: The hook only passes the view on to the reveal.
    (markLine.ref as { current: unknown }).current = { text: "view" };
    const layout = {
      nativeEvent: {
        lines: [{ text: "The sync copied tags without their note link.", y: 4, height: 20 }],
      },
    };
    // SAFETY: The hook reads only the lines of the layout event.
    act(() => markLine.onTextLayout(layout as never));
    expect(reports).toHaveLength(1);
    expect(reports[0]).toMatchObject({ top: 4, height: 20 });

    // The user opens the same passage again, after scrolling away from it.
    start = startAt(29);
    rerender();
    expect(reports).toHaveLength(2);
  });

  test("does not report the lines of the text that a reused view showed before", () => {
    const reports: MarkdownMarkLayout[] = [];
    const reveal = (mark: MarkdownMarkLayout | null) => {
      if (mark !== null) reports.push(mark);
    };
    const earlierNode: Nodes = { type: "text", value: "An earlier reply.\nIts second line." };
    let shown: Nodes[] = [earlierNode];
    let start: CitationMarkStart = { blockIndex: 0, node: earlierNode, offset: 3, inText: true };
    const wrapper = ({ children }: { children: ReactNode }) => (
      <MarkdownMarkRevealContext value={reveal}>
        <MarkdownMarkStartContext value={start}>{children}</MarkdownMarkStartContext>
      </MarkdownMarkRevealContext>
    );
    const { result, rerender } = renderHook(() => useMarkLine(shown, 0), { wrapper });
    const earlier = result.current;
    if (earlier === null) throw new Error("The text view holds the start of the passage.");
    // SAFETY: The hook only passes the view on to the reveal.
    (earlier.ref as { current: unknown }).current = { text: "view" };
    const earlierLayout = {
      nativeEvent: {
        lines: [
          { text: "An earlier reply.\n", y: 0, height: 20 },
          { text: "Its second line.", y: 20, height: 20 },
        ],
      },
    };
    // SAFETY: The hook reads only the lines of the layout event.
    act(() => earlier.onTextLayout(earlierLayout as never));
    expect(reports).toHaveLength(1);

    // The list reuses the view for another reply, where the user opened a passage on line 1.
    shown = nodes;
    start = startAt(29);
    rerender();
    expect(reports).toHaveLength(1);

    const next = result.current;
    if (next === null) throw new Error("The text view holds the start of the passage.");
    const layout = {
      nativeEvent: {
        lines: [{ text: "The sync copied tags without their note link.", y: 4, height: 20 }],
      },
    };
    // SAFETY: The hook reads only the lines of the layout event.
    act(() => next.onTextLayout(layout as never));
    expect(reports).toHaveLength(2);
    expect(reports[1]).toMatchObject({ top: 4, height: 20 });
  });
});
