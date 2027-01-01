import type { WebContents } from "electron";
import type { EditHistoryCommand } from "./main-menu-template";

type HistoryTarget = Pick<WebContents, EditHistoryCommand>;
type HistoryPage = HistoryTarget & Pick<WebContents, "executeJavaScript">;

const INPUT_TYPES = { undo: "historyUndo", redo: "historyRedo" } as const;

/**
 * Sends the input event of the command to the focused editor of the page. An editor with its own
 * history takes the event. `guest` means that a `<webview>` of the page has the focus.
 */
const offerToEditor = (command: EditHistoryCommand): string => `(() => {
  const focused = document.activeElement;
  if (focused?.localName === "webview") return "guest";
  if (!focused?.isContentEditable) return "page";
  const event = new InputEvent("beforeinput", {
    inputType: ${JSON.stringify(INPUT_TYPES[command])}, bubbles: true, cancelable: true,
  });
  return focused.dispatchEvent(event) ? "page" : "done";
})()`;

/**
 * Runs Undo or Redo of the Edit menu. Chromium does not run its command while its own history is
 * empty, for example after a paste that an editor made itself, so the focused editor gets the
 * command first.
 */
export const runEditHistoryCommand = async (
  command: EditHistoryCommand,
  /** The page of the focused app window, or null for another window, such as the developer tools. */
  page: HistoryPage | null,
  readFocusedContents: () => HistoryTarget | null,
): Promise<void> => {
  const target = page ? await page.executeJavaScript(offerToEditor(command)) : "guest";
  if (target === "page") page?.[command]();
  else if (target === "guest") readFocusedContents()?.[command]();
};
