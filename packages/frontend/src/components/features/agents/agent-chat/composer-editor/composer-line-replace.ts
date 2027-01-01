import { closeHistory } from "@tiptap/pm/history";
import type { EditorView } from "@tiptap/pm/view";

/**
 * Text that replaces a selection over several lines without an ordinary key press. ProseMirror
 * handles this only for ordinary keys. For other text, the browser removes the lines itself, and
 * the new text or the end of the composition gets lost.
 */

/** A selection of the whole document is over lines too, also when the document has one line. */
const isOverLines = ({ state: { selection } }: EditorView): boolean => {
  const { empty, $from, $to } = selection;
  return !empty && !($from.parent.isTextblock && $from.sameParent($to));
};

/** Inserts text such as an emoji of the system panel or dictated text. */
export const insertOverLines = (view: EditorView, event: InputEvent): boolean => {
  if (event.inputType !== "insertText" || !event.data || !isOverLines(view)) return false;
  event.preventDefault();
  view.dispatch(view.state.tr.insertText(event.data).scrollIntoView());
  return true;
};

/** Tells if the key starts an accent, or text of an input method editor. */
const startsComposition = ({ key, keyCode, ctrlKey, metaKey }: KeyboardEvent): boolean =>
  key === "Dead" ||
  key === "Process" ||
  (keyCode === 229 && key.length === 1 && !ctrlKey && !metaKey);

/** Removes the selected lines before a composition starts, so it starts at a caret. */
export const deleteLinesBeforeComposition = (view: EditorView, event: KeyboardEvent): void => {
  if (startsComposition(event) && isOverLines(view))
    view.dispatch(closeHistory(view.state.tr.deleteSelection()));
};
