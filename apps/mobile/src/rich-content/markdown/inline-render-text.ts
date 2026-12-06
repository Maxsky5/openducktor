/**
 * The characters that a native text view draws for inline Markdown. The inline renderer uses
 * these rules, and a cited passage counts its offset with them, so the offset matches the lines
 * that the text view lays out. This module has no React Native import, so tests run it under Bun.
 */
import type { Nodes } from "mdast";

/** `prose-code:px-1`: nested text has no padding, so thin spaces keep the room around code. */
export const INLINE_CODE_PAD = " ";

/** The text of an image inside a link or emphasis. A paragraph shows its own images as blocks. */
export const inlineImageText = (alt: string | null | undefined): string => `[${alt || "Image"}]`;

/** The text that a view draws for a node without inline children, or null for a parent. */
const leafText = (node: Nodes): string | null => {
  switch (node.type) {
    case "text":
    case "html":
      return node.value;
    case "inlineCode":
    case "inlineMath":
      return `${INLINE_CODE_PAD}${node.value}${INLINE_CODE_PAD}`;
    case "break":
      return "\n";
    case "image":
    case "imageReference":
      return inlineImageText(node.alt);
    case "footnoteReference":
      return node.label ?? node.identifier;
    default:
      return null;
  }
};

/** Where the drawn text of a leaf starts before its value: after the pad of code and math. */
const valueStart = (node: Nodes): number =>
  node.type === "inlineCode" || node.type === "inlineMath" ? INLINE_CODE_PAD.length : 0;

/**
 * The offset in the drawn text of `nodes` of the character at `offset` in the value of `node`, or
 * null when the nodes do not hold `node`.
 */
export const renderedInlineOffset = (
  nodes: readonly Nodes[],
  start: { readonly node: Nodes; readonly offset: number },
): number | null => {
  let length = 0;
  const visit = (node: Nodes): boolean => {
    if (node === start.node) {
      length += valueStart(node) + start.offset;
      return true;
    }
    const text = leafText(node);
    if (text !== null) {
      length += text.length;
      return false;
    }
    return "children" in node && node.children.some(visit);
  };
  return nodes.some(visit) ? length : null;
};
