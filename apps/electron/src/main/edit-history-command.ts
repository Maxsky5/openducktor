import type { WebContents } from "electron";
import type { EditHistoryCommand } from "./main-menu-template";

type HistoryTarget = Pick<WebContents, EditHistoryCommand>;
type HistoryPage = HistoryTarget & Pick<WebContents, "executeJavaScript">;

const INPUT_TYPES = { undo: "historyUndo", redo: "historyRedo" } as const;

/**
 * Sends the input event of the command to the focused editor of the page. An editor with its own
 * history takes the event. Returns true when an editor took it.
 */
const offerToEditor = (command: EditHistoryCommand): string => `(() => {
  const focused = document.activeElement;
  return Boolean(focused?.isContentEditable) && !focused.dispatchEvent(new InputEvent("beforeinput", {
    inputType: ${JSON.stringify(INPUT_TYPES[command])}, bubbles: true, cancelable: true,
  }));
})()`;

/**
 * Runs Undo or Redo of the Edit menu on the contents that have the keyboard focus. Chromium does not
 * run its command while its own history is empty, for example after a paste that an editor made
 * itself, so an editor of the app page gets the command first. The page of a browser tab and the
 * developer tools are other contents. The app page keeps its active element while they have the
 * focus, so it must not get the command then.
 */
export const runEditHistoryCommand = async (
  command: EditHistoryCommand,
  /** The page of the focused app window, or null for another window, such as the developer tools. */
  page: HistoryPage | null,
  focused: HistoryTarget | null,
): Promise<void> => {
  if (page && focused === page && (await page.executeJavaScript(offerToEditor(command)))) return;
  focused?.[command]();
};
