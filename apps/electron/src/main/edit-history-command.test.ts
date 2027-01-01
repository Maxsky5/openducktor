import { expect, mock, test } from "bun:test";
import { runEditHistoryCommand } from "./edit-history-command";

const runUndo = async (answer: string, hasPage = true) => {
  const page = {
    executeJavaScript: mock(async (_code: string) => answer),
    undo: mock(() => {}),
    redo: mock(() => {}),
  };
  const guest = { undo: mock(() => {}), redo: mock(() => {}) };
  await runEditHistoryCommand("undo", hasPage ? page : null, () => guest);
  return { page: page.undo.mock.calls.length, guest: guest.undo.mock.calls.length };
};

test("runs Undo of Chromium only where no editor of the page took the command", async () => {
  expect(await runUndo("done")).toEqual({ page: 0, guest: 0 });
  expect(await runUndo("page")).toEqual({ page: 1, guest: 0 });
  expect(await runUndo("guest")).toEqual({ page: 0, guest: 1 });
  expect(await runUndo("page", false)).toEqual({ page: 0, guest: 1 });
});
