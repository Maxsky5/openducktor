import type { Nodes } from "mdast";
import { type ComponentRef, use, useCallback, useEffect, useMemo, useRef } from "react";
import type { Text, TextLayoutEvent } from "react-native";
import { lineAt, type TextLine } from "./citation-text";
import { renderedInlineOffset } from "./inline-render-text";
import { MarkdownMarkRevealContext, MarkdownMarkStartContext } from "./markdown-context";

/** Whether two node lists hold the same nodes, so a new list of the same nodes shows the same text. */
const sameNodes = (left: readonly Nodes[], right: readonly Nodes[]): boolean =>
  left === right ||
  (left.length === right.length && left.every((node, index) => node === right[index]));

/**
 * The props of a text view that shows `nodes` after `leading` characters, such as an opening quote
 * mark, so it reports the line where a cited passage starts. Null for a text view that does not
 * show the start, so other views add no layout event.
 */
export const useMarkLine = (
  nodes: readonly Nodes[],
  leading: number,
): {
  ref: React.RefObject<ComponentRef<typeof Text> | null>;
  onTextLayout: (event: TextLayoutEvent) => void;
} | null => {
  const start = use(MarkdownMarkStartContext);
  const reveal = use(MarkdownMarkRevealContext);
  const offset = useMemo(() => {
    if (start === null) return null;
    const inNodes = renderedInlineOffset(nodes, start);
    return inNodes === null ? null : leading + inNodes;
  }, [leading, nodes, start]);
  const ref = useRef<ComponentRef<typeof Text>>(null);
  // A list can reuse this view for another text. The lines of the last layout keep the nodes that
  // they show, so the view never reports the lines of an earlier text.
  const layout = useRef<{ nodes: readonly Nodes[]; lines: readonly TextLine[] } | null>(null);
  const report = useCallback(() => {
    const view = ref.current;
    const laidOut = layout.current;
    if (offset === null || reveal === null || view === null) return;
    if (laidOut === null || !sameNodes(laidOut.nodes, nodes)) return;
    const line = lineAt(laidOut.lines, offset);
    reveal({ view, top: line?.y ?? 0, height: line?.height ?? null });
  }, [nodes, offset, reveal]);
  // The text can lay out before the mark comes, so a new mark reports the lines that it knows.
  // Each opened citation gives a new start, so the line reports again, also when the user opens
  // the same passage after scrolling away from it.
  useEffect(report, [report, start]);
  const onTextLayout = useCallback(
    (event: TextLayoutEvent) => {
      layout.current = { nodes, lines: event.nativeEvent.lines };
      report();
    },
    [nodes, report],
  );
  return offset === null ? null : { ref, onTextLayout };
};
