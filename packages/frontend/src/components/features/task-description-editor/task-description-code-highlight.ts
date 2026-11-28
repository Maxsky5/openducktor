/**
 * Colors the code blocks of the visual editor with the highlighter and themes of the Markdown
 * views. ProseMirror owns the text of a code block, so the colors are inline decorations.
 */
import { Extension } from "@tiptap/core";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import { z } from "zod";
import {
  type CodeHighlighter,
  readCodeHighlighter,
  subscribeCodeHighlighter,
} from "@/components/ui/markdown-code";

/** A colored part of a code block. The offsets start at the first character of the code. */
type StyledRange = { from: number; to: number; style: string };

const codeHighlightKey = new PluginKey<DecorationSet>("taskDescriptionCodeHighlight");

/** ProseMirror nodes do not change, so an edit tokenizes only the code block that it changes. */
const rangesOfNode = new WeakMap<ProseMirrorNode, StyledRange[]>();

/** The language of a code block, or `null` for a fence without a language. */
export const codeBlockLanguage = (node: ProseMirrorNode): string | null => {
  const language = z.string().min(1).safeParse(node.attrs.language);
  return language.success ? language.data : null;
};

const styledRanges = (node: ProseMirrorNode, highlighter: CodeHighlighter): StyledRange[] => {
  const cached = rangesOfNode.get(node);
  if (cached) return cached;
  const language = codeBlockLanguage(node);
  const lines = language ? highlighter.tokenize(node.textContent, language) : null;
  const ranges = (lines ?? []).flat().flatMap((token) => {
    const style = Object.entries(token.htmlStyle ?? {})
      .map(([property, value]) => `${property}:${value}`)
      .join(";");
    return style ? [{ from: token.offset, to: token.offset + token.content.length, style }] : [];
  });
  rangesOfNode.set(node, ranges);
  return ranges;
};

const highlightDecorations = (doc: ProseMirrorNode): DecorationSet => {
  const highlighter = readCodeHighlighter();
  if (highlighter.status !== "ready") return DecorationSet.empty;
  const decorations: Decoration[] = [];
  doc.descendants((node, position) => {
    if (node.type.name !== "codeBlock") return !node.isTextblock;
    const start = position + 1;
    for (const range of styledRanges(node, highlighter.value)) {
      decorations.push(
        Decoration.inline(start + range.from, start + range.to, { style: range.style }),
      );
    }
    return false;
  });
  return DecorationSet.create(doc, decorations);
};

/**
 * The code block node view starts the load of the highlighter. The plugin colors the code when
 * the highlighter is ready.
 */
export const TaskDescriptionCodeHighlight = Extension.create({
  name: "taskDescriptionCodeHighlight",

  addProseMirrorPlugins() {
    return [
      new Plugin<DecorationSet>({
        key: codeHighlightKey,
        state: {
          init: (_config, state) => highlightDecorations(state.doc),
          apply: (transaction, decorations) =>
            transaction.docChanged || transaction.getMeta(codeHighlightKey)
              ? highlightDecorations(transaction.doc)
              : decorations,
        },
        props: {
          decorations: (state) => codeHighlightKey.getState(state),
        },
        view: (view) => {
          const unsubscribe = subscribeCodeHighlighter(() => {
            view.dispatch(view.state.tr.setMeta(codeHighlightKey, true));
          });
          return {
            destroy: () => {
              unsubscribe();
            },
          };
        },
      }),
    ];
  },
});
