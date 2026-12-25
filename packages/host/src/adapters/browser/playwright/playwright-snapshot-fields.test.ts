import { describe, expect, test } from "bun:test";
import { markRequiredSnapshotFields, snapshotFieldRefs } from "./playwright-snapshot-fields";

const SNAPSHOT = [
  '- heading "Sign up" [level=1] [ref=e1]',
  '- textbox "Email" [required] [ref=e2]',
  '- radio "Monthly" [ref=e3]',
  '- button "Create account" [ref=e4]',
  '  - slider "Seats" [ref=e5]: "3"',
].join("\n");

describe("snapshot fields", () => {
  test("lists only the fields whose required state Playwright does not print, in page order", () => {
    expect(snapshotFieldRefs(SNAPSHOT)).toEqual(["e3", "e5"]);
  });

  test("marks the required fields and keeps the other lines", () => {
    expect(markRequiredSnapshotFields(SNAPSHOT, new Set(["e3"]))).toBe(
      [
        '- heading "Sign up" [level=1] [ref=e1]',
        '- textbox "Email" [required] [ref=e2]',
        '- radio "Monthly" [required] [ref=e3]',
        '- button "Create account" [ref=e4]',
        '  - slider "Seats" [ref=e5]: "3"',
      ].join("\n"),
    );
    expect(markRequiredSnapshotFields(SNAPSHOT, new Set())).toBe(SNAPSHOT);
  });
});
