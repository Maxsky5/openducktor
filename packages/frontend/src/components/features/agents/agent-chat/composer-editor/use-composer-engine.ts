import { Editor, Node } from "@tiptap/core";
import { UndoRedo } from "@tiptap/extensions/undo-redo";
import { type RefObject, useLayoutEffect, useReducer, useRef, useState } from "react";
import { createChipNode, createShownChips, type ShownChips } from "./composer-chip-node";
import { EDITOR_TEXT_ALIGNMENT } from "./composer-placeholder";

const ComposerDocumentNode = Node.create({ name: "doc", topNode: true, content: "paragraph+" });
const ComposerParagraphNode = Node.create({
  name: "paragraph",
  content: "inline*",
  parseHTML: () => [{ tag: "p" }],
  renderHTML: () => ["p", ["span", { class: EDITOR_TEXT_ALIGNMENT }, 0]],
});
const ComposerTextNode = Node.create({ name: "text", group: "inline" });

/** The styles that the engine needs. Its own style sheet also turns off the ligatures of the font. */
export const ENGINE_CLASS_NAME =
  "relative whitespace-pre-wrap break-words [&_.ProseMirror-separator]:inline! [&_.ProseMirror-separator]:size-0!";

const createEditor = (chips: ShownChips): Editor =>
  new Editor({
    element: null,
    injectCSS: false,
    extensions: [
      ComposerDocumentNode,
      ComposerParagraphNode,
      ComposerTextNode,
      createChipNode(chips),
      UndoRedo,
    ],
  });

export type ComposerEngine = {
  editor: Editor;
  /** The element that holds the text. */
  hostRef: RefObject<HTMLDivElement | null>;
  chips: ShownChips;
};

/**
 * Creates the editing engine and mounts it in the host element. A hidden session view runs the
 * cleanup of its effects and comes back later. The engine keeps its text, caret, and undo history
 * without a view, and a removed composer leaves nothing behind.
 */
export const useComposerEngine = (): ComposerEngine => {
  const [chips] = useState(createShownChips);
  const [editor] = useState(() => createEditor(chips));
  const hostRef = useRef<HTMLDivElement>(null);
  const [, renderChips] = useReducer((count: number) => count + 1, 0);
  const isShownRef = useRef(false);
  useLayoutEffect(() => {
    isShownRef.current = true;
    if (editor.isDestroyed) {
      if (!hostRef.current) throw new Error("The composer editor has no element.");
      editor.mount(hostRef.current);
      // The first paint shows the chips that the new view adds.
      renderChips();
    }
    return () => {
      isShownRef.current = false;
      // Strict Mode runs the effects twice in one commit. The view and its focus stay then.
      queueMicrotask(() => {
        if (!isShownRef.current) editor.unmount();
      });
    };
  }, [editor]);
  return { editor, hostRef, chips };
};
