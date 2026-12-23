import { LEFTOVER_FILE_COUNT_LIMIT } from "@openducktor/contracts";
import { expect, test } from "bun:test";
import { cleanupFileLines } from "./task-close-copy";

test("names the files that Git no longer tracks apart from the uncommitted files", () => {
  const impact = { uncommittedFileCount: 5, leftoverFileCount: 3 };

  expect(cleanupFileLines(impact, true)).toEqual([
    "Git no longer tracks the task folder. Its 3 files will be permanently deleted.",
    "2 uncommitted files will be lost.",
  ]);
  expect(cleanupFileLines(impact, false)).toEqual([
    "Git no longer tracks the task folder. Its 3 files will be kept.",
    "2 uncommitted files will be kept.",
  ]);
  expect(cleanupFileLines({ uncommittedFileCount: 0, leftoverFileCount: 0 }, true)).toEqual([]);
});

test("does not claim an exact number when the host stopped its count", () => {
  const count = LEFTOVER_FILE_COUNT_LIMIT;

  expect(cleanupFileLines({ uncommittedFileCount: count, leftoverFileCount: count }, true)).toEqual(
    ["Git no longer tracks the task folder. Its 1000 or more files will be permanently deleted."],
  );
});
