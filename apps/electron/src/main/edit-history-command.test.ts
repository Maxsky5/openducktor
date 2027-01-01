import { expect, mock, test } from "bun:test";
import { runInNewContext } from "node:vm";
import { runEditHistoryCommand } from "./edit-history-command";

class HistoryEvent {
  readonly inputType: string;
  constructor(_type: string, { inputType }: { inputType: string }) {
    this.inputType = inputType;
  }
}

type FocusedElement = {
  isContentEditable: boolean;
  dispatchEvent?: (event: HistoryEvent) => boolean;
};

/** A page that runs the code that the main process sends, with `focused` as its active element. */
const createPage = (focused: FocusedElement | null = null) => ({
  executeJavaScript: async (code: string): Promise<boolean> =>
    Boolean(
      runInNewContext(code, { document: { activeElement: focused }, InputEvent: HistoryEvent }),
    ),
  undo: mock(() => {}),
  redo: mock(() => {}),
});

/** An element with the focus. `takes` tells if it has an editor that cancels the event. */
const createEditable = (takes: boolean) => {
  const received: string[] = [];
  return {
    received,
    isContentEditable: true,
    dispatchEvent: ({ inputType }: HistoryEvent): boolean => {
      received.push(inputType);
      return !takes;
    },
  };
};

test("an editor with its own history gets the command in place of Chromium", async () => {
  const editor = createEditable(true);
  const page = createPage(editor);
  await runEditHistoryCommand("undo", page, page);
  await runEditHistoryCommand("redo", page, page);
  expect(editor.received).toEqual(["historyUndo", "historyRedo"]);
  expect(page.undo).not.toHaveBeenCalled();
  expect(page.redo).not.toHaveBeenCalled();
});

test.each([
  ["an editable element without an own history", createEditable(false)],
  ["another element", { isContentEditable: false }],
  ["no element", null],
])("Chromium runs the command for %s", async (_name, focused) => {
  const page = createPage(focused);
  await runEditHistoryCommand("undo", page, page);
  expect(page.undo).toHaveBeenCalledTimes(1);
});

test("a browser tab with the focus gets the command, and the editor of the app does not", async () => {
  const editor = createEditable(true);
  const browserTab = createPage();
  await runEditHistoryCommand("undo", createPage(editor), browserTab);
  expect(browserTab.undo).toHaveBeenCalledTimes(1);
  expect(editor.received).toEqual([]);
});

test("developer tools in their own window get the command", async () => {
  const developerTools = createPage();
  await runEditHistoryCommand("undo", null, developerTools);
  expect(developerTools.undo).toHaveBeenCalledTimes(1);
});
