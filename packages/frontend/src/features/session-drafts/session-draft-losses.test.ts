import { expect, test } from "bun:test";
import { describeDraftLosses, losesDraftWork } from "./session-draft-losses";

const NOTHING = {
  isEdited: false,
  unsavedFiles: 0,
  runningCommands: 0,
  comments: 0,
  annotations: 0,
};

test.each([
  [{ ...NOTHING, isEdited: true }, "This removes your unsent message and configuration choices."],
  [{ ...NOTHING, runningCommands: 1 }, "This stops 1 running command."],
  [
    { isEdited: true, unsavedFiles: 2, runningCommands: 3, comments: 1, annotations: 2 },
    "This removes your unsent message and configuration choices, 2 files with unsaved edits, 1 pending diff comment, and 2 pending page annotations. This stops 3 running commands.",
  ],
])("the discard question names what goes away: %j", (losses, text) => {
  expect(losesDraftWork(losses)).toBe(true);
  expect(describeDraftLosses(losses)).toBe(text);
});

test("a draft with idle terminals and pages only needs no question", () => {
  expect(losesDraftWork(NOTHING)).toBe(false);
});
