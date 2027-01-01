import { pageDocument, pageRoot } from "./page-runtime";

type KeyMessage =
  | { type: "insert_text"; text: string }
  | { type: "key"; key: "Backspace" | "Enter" }
  | { type: "focus"; active: boolean };

/** The device edits the composition locally. Only the committed text crosses the page channel. */
export function createBrowserKeyboard(post: (message: KeyMessage) => void) {
  const field = pageDocument.createElement("textarea");
  field.setAttribute("aria-label", "Type on the live page");
  field.setAttribute("autocomplete", "off");
  field.setAttribute("autocorrect", "off");
  field.setAttribute("autocapitalize", "off");
  field.setAttribute("spellcheck", "false");
  pageRoot().append(field);
  let composing = false;
  const commit = (text: string) => {
    field.value = "";
    if (text) post({ type: "insert_text", text });
  };
  field.addEventListener("compositionstart", () => {
    composing = true;
  });
  field.addEventListener("compositionend", (event) => {
    composing = false;
    commit(event.data);
  });
  field.addEventListener("beforeinput", (event) => {
    if (composing || event.isComposing) return;
    const type = event.inputType;
    if (
      type !== "deleteContentBackward" &&
      type !== "insertLineBreak" &&
      type !== "insertParagraph"
    )
      return;
    event.preventDefault();
    post({ type: "key", key: type === "deleteContentBackward" ? "Backspace" : "Enter" });
  });
  field.addEventListener("input", (event) => {
    if (composing || event.isComposing) return;
    // Some keyboards send the final composition input after compositionend.
    if (event.inputType === "insertFromComposition" || event.inputType === "insertCompositionText")
      field.value = "";
    else commit(field.value);
  });
  field.addEventListener("focus", () => post({ type: "focus", active: true }));
  field.addEventListener("blur", () => post({ type: "focus", active: false }));
  return (open: boolean) => (open ? field.focus() : field.blur());
}
