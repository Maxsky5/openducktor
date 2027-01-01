import type { EditorView } from "@tiptap/pm/view";
import { dispatchUndoStep } from "./composer-document";

/**
 * The start of the line on screen that holds the caret. Only the browser knows where a long line
 * wraps, so it moves its own selection there and back.
 */
const readLineStart = (view: EditorView): number | null => {
  const selection = view.dom.ownerDocument.getSelection();
  const { anchorNode, anchorOffset } = selection ?? {};
  if (!selection || !anchorNode || anchorOffset === undefined) return null;
  selection.modify("extend", "backward", "lineboundary");
  const { focusNode, focusOffset } = selection;
  if (!focusNode || selection.isCollapsed) return null;
  const position = view.posAtDOM(focusNode, focusOffset);
  selection.collapse(anchorNode, anchorOffset);
  return Math.max(position, view.state.selection.$from.start());
};

/**
 * Command+Backspace: deletes the text and the chips between the start of the line on screen and the
 * caret, as one undo step. Returns false at the start of a line, where the key acts as Backspace.
 */
export const deleteToLineStart = (view: EditorView): boolean => {
  const { state } = view;
  if (!state.selection.empty) return false;
  const caret = state.selection.from;
  const lineStart = readLineStart(view);
  if (lineStart === null || lineStart >= caret) return false;
  dispatchUndoStep(view, state.tr.delete(lineStart, caret));
  return true;
};
