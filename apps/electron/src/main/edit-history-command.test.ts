import { expect, mock, test } from "bun:test";
import { runEditHistoryCommand } from "./edit-history-command";

const createContents = (editorTakesCommand = false) => ({
  executeJavaScript: mock(async (_code: string) => editorTakesCommand),
  undo: mock(() => {}),
  redo: mock(() => {}),
});

test("an editor of the app page that takes the command replaces the one of Chromium", async () => {
  const editorPage = createContents(true);
  await runEditHistoryCommand("undo", editorPage, editorPage);
  expect(editorPage.executeJavaScript.mock.calls[0]?.[0]).toContain("historyUndo");
  expect(editorPage.undo).not.toHaveBeenCalled();

  const page = createContents();
  await runEditHistoryCommand("redo", page, page);
  expect(page.redo).toHaveBeenCalledTimes(1);
});

test("a browser tab with the focus gets the command, and the app page does not", async () => {
  const page = createContents(true);
  const browserTab = createContents();
  await runEditHistoryCommand("undo", page, browserTab);
  expect(browserTab.undo).toHaveBeenCalledTimes(1);
  expect(page.executeJavaScript).not.toHaveBeenCalled();

  const developerTools = createContents();
  await runEditHistoryCommand("undo", null, developerTools);
  expect(developerTools.undo).toHaveBeenCalledTimes(1);
});
