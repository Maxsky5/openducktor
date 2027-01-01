import { act } from "@testing-library/react";
import type { Editor } from "@tiptap/core";
import { TextSelection } from "@tiptap/pm/state";
import { CHIP_NODE, textToSlice } from "./composer-document";

/**
 * Reads and types in the editor for tests. Happy DOM has no text editing, so these helpers use the
 * engine, and the tests of other modules do not.
 */

export const getEditorRoot = (container: HTMLElement): HTMLElement => {
  const editorRoot = container.querySelector("[data-composer-editor]");
  if (!(editorRoot instanceof HTMLElement)) {
    throw new Error("Expected the composer editor");
  }
  return editorRoot;
};

/** The editor behind a text field. Tiptap puts it on the element for tests. */
export const editorOf = (container: HTMLElement): Editor => {
  const root: HTMLElement & { editor?: Editor } = getEditorRoot(container);
  if (!root.editor) throw new Error("Expected a composer editor");
  return root.editor;
};

/** The text that the editor shows, with its line breaks, up to `end`. */
export const composerText = (container: HTMLElement, end?: number): string => {
  const { doc } = editorOf(container).state;
  return doc.textBetween(0, end ?? doc.content.size, "\n");
};

export const textBeforeCaret = (container: HTMLElement): string =>
  composerText(container, editorOf(container).state.selection.head);

/** Types over the text after the last chip, as the browser reports typed text. */
export const typeIntoComposer = (container: HTMLElement, value: string): void => {
  const { view } = editorOf(container);
  act(() => {
    if (!view.hasFocus()) view.focus();
    const { doc, schema, tr } = view.state;
    let start = 1;
    doc.descendants((node, position) => {
      if (node.type.name === CHIP_NODE) start = position + node.nodeSize;
    });
    tr.setSelection(TextSelection.create(doc, start, doc.content.size - 1));
    tr.replaceSelection(textToSlice(schema, value));
    view.dispatch(tr);
  });
};
