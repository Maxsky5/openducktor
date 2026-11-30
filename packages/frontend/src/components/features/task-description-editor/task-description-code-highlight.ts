/**
 * Colors the code blocks of the visual editor with the highlighter and themes of the Markdown
 * views. ProseMirror owns the text of a code block, so the colors are inline decorations.
 */
import { skipTrailingNodeMeta } from "@tiptap/extensions";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { Plugin, PluginKey, type Transaction } from "@tiptap/pm/state";
import { Decoration, type DecorationAttrs, DecorationSet } from "@tiptap/pm/view";
import { z } from "zod";
import { type CodeHighlighter, codeHighlighter } from "@/components/ui/markdown-code";

const codeHighlightKey = new PluginKey<DecorationSet>("taskDescriptionCodeHighlight");

const LANGUAGE = z.string().min(1);

/** The language of a code block, or `null` for a fence without a language. */
export const codeBlockLanguage = (node: ProseMirrorNode): string | null => {
  const language = LANGUAGE.safeParse(node.attrs.language);
  return language.success ? language.data : null;
};

/** Equal token runs share one style map, so each map gets one style attribute. */
const attrsOfStyle = new WeakMap<Record<string, string>, DecorationAttrs>();

const styleAttrs = (htmlStyle: Record<string, string>): DecorationAttrs => {
  const cached = attrsOfStyle.get(htmlStyle);
  if (cached) return cached;
  const style = Object.entries(htmlStyle)
    .map(([property, value]) => `${property}:${value}`)
    .join(";");
  const attrs = { style };
  attrsOfStyle.set(htmlStyle, attrs);
  return attrs;
};

/** The colors of one code block. A block without a known language gets none. */
const blockDecorations = (
  node: ProseMirrorNode,
  position: number,
  highlighter: CodeHighlighter,
): Decoration[] => {
  const language = codeBlockLanguage(node);
  const lines = language === null ? null : highlighter.tokenize(node.textContent, language);
  if (lines === null) return [];
  const start = position + 1;
  return lines.flat().flatMap((token) => {
    if (!token.htmlStyle) return [];
    const from = start + token.offset;
    return [Decoration.inline(from, from + token.content.length, styleAttrs(token.htmlStyle))];
  });
};

const allDecorations = (doc: ProseMirrorNode): DecorationSet => {
  const highlighter = codeHighlighter.getState();
  if (highlighter.status !== "ready") return DecorationSet.empty;
  const decorations: Decoration[] = [];
  doc.descendants((node, position) => {
    if (node.type.name !== "codeBlock") return !node.isTextblock;
    decorations.push(...blockDecorations(node, position, highlighter.value));
    return false;
  });
  return DecorationSet.create(doc, decorations);
};

/** The text blocks that an edit changed, by their position after the edit. */
const editedTextblocks = ({ doc, mapping }: Transaction): Map<number, ProseMirrorNode> => {
  const blocks = new Map<number, ProseMirrorNode>();
  mapping.maps.forEach((stepMap, index) => {
    const later = mapping.slice(index + 1);
    stepMap.forEach((_oldStart, _oldEnd, newStart, newEnd) => {
      doc.nodesBetween(later.map(newStart, -1), later.map(newEnd, 1), (node, position) => {
        if (!node.isTextblock) return true;
        blocks.set(position, node);
        return false;
      });
    });
  });
  return blocks;
};

/**
 * Maps the colors through an edit. Each text block that the edit changed loses its old colors,
 * also a code block that became a paragraph. Each changed code block gets new colors.
 */
const editedDecorations = (transaction: Transaction, decorations: DecorationSet): DecorationSet => {
  const highlighter = codeHighlighter.getState();
  if (highlighter.status !== "ready") return decorations;
  const { doc } = transaction;
  let next = decorations.map(transaction.mapping, doc);
  for (const [position, node] of editedTextblocks(transaction)) {
    next = next.remove(next.find(position, position + node.nodeSize));
    if (node.type.name === "codeBlock") {
      next = next.add(doc, blockDecorations(node, position, highlighter.value));
    }
  }
  return next;
};

/** The code block node view starts the load of the highlighter. The plugin colors the code. */
export const createCodeHighlightPlugin = (): Plugin<DecorationSet> =>
  new Plugin<DecorationSet>({
    key: codeHighlightKey,
    state: {
      init: (_config, state) => allDecorations(state.doc),
      apply: (transaction, decorations) => {
        if (transaction.getMeta(codeHighlightKey)) return allDecorations(transaction.doc);
        return transaction.docChanged ? editedDecorations(transaction, decorations) : decorations;
      },
    },
    props: {
      decorations: (state) => codeHighlightKey.getState(state),
    },
    view: (view) => ({
      // The refresh is no edit, so it must not add the trailing paragraph of Tiptap.
      destroy: codeHighlighter.subscribe(() => {
        view.dispatch(
          view.state.tr.setMeta(codeHighlightKey, true).setMeta(skipTrailingNodeMeta, true),
        );
      }),
    }),
  });
