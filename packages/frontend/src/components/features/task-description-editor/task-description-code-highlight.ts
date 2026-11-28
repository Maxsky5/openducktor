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

/** A colored part of a code block. The offsets start at the first character of the code. */
type StyledRange = { from: number; to: number; attrs: DecorationAttrs };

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

/** ProseMirror nodes do not change, so an edit tokenizes only the code block that it changes. */
const rangesOfNode = new WeakMap<ProseMirrorNode, StyledRange[]>();

const styledRanges = (node: ProseMirrorNode, highlighter: CodeHighlighter): StyledRange[] => {
  const cached = rangesOfNode.get(node);
  if (cached) return cached;
  const language = codeBlockLanguage(node);
  const lines = language === null ? null : highlighter.tokenize(node.textContent, language);
  const ranges =
    lines === null
      ? []
      : lines.flat().flatMap((token) =>
          token.htmlStyle
            ? [
                {
                  from: token.offset,
                  to: token.offset + token.content.length,
                  attrs: styleAttrs(token.htmlStyle),
                },
              ]
            : [],
        );
  rangesOfNode.set(node, ranges);
  return ranges;
};

const blockDecorations = (
  node: ProseMirrorNode,
  position: number,
  highlighter: CodeHighlighter,
): Decoration[] =>
  styledRanges(node, highlighter).map((range) =>
    Decoration.inline(position + 1 + range.from, position + 1 + range.to, range.attrs),
  );

const forEachCodeBlock = (
  doc: ProseMirrorNode,
  from: number,
  to: number,
  visit: (node: ProseMirrorNode, position: number) => void,
): void => {
  doc.nodesBetween(from, to, (node, position) => {
    if (node.type.name !== "codeBlock") return !node.isTextblock;
    visit(node, position);
    return false;
  });
};

const allDecorations = (doc: ProseMirrorNode): DecorationSet => {
  const highlighter = codeHighlighter.getState();
  if (highlighter.status !== "ready") return DecorationSet.empty;
  const decorations: Decoration[] = [];
  forEachCodeBlock(doc, 0, doc.content.size, (node, position) => {
    decorations.push(...blockDecorations(node, position, highlighter.value));
  });
  return DecorationSet.create(doc, decorations);
};

/** Maps the decorations through an edit, and colors again only the code blocks that it changed. */
const editedDecorations = (transaction: Transaction, decorations: DecorationSet): DecorationSet => {
  const highlighter = codeHighlighter.getState();
  if (highlighter.status !== "ready") return decorations;
  const { doc, mapping } = transaction;
  let next = decorations.map(mapping, doc);
  mapping.maps.forEach((stepMap, index) => {
    const later = mapping.slice(index + 1);
    stepMap.forEach((_oldStart, _oldEnd, newStart, newEnd) => {
      forEachCodeBlock(doc, later.map(newStart, -1), later.map(newEnd, 1), (node, position) => {
        next = next
          .remove(next.find(position, position + node.nodeSize))
          .add(doc, blockDecorations(node, position, highlighter.value));
      });
    });
  });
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
