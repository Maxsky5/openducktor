import { expect, test } from "bun:test";
import { createRoutineRunFixture } from "../test-support/routine-fixture";
import {
  foreignTimeZoneText,
  deviceTimeZone,
  routineDay,
  routineMoment,
  routineRunNote,
} from "./routine-labels";

const now = Date.parse("2027-01-05T22:30:00.000Z");

test.each([
  ["2027-01-05T07:00:00.000Z", "Today at 08:00"],
  // The next day in Paris, and the same day in UTC.
  ["2027-01-05T23:10:00.000Z", "Tomorrow at 00:10"],
  ["2027-01-04T07:00:00.000Z", "Yesterday at 08:00"],
  ["2027-01-11T07:00:00.000Z", "Monday at 08:00"],
  ["2027-01-12T07:00:00.000Z", "Jan 12 at 08:00"],
  ["2027-01-01T07:00:00.000Z", "Jan 1 at 08:00"],
  ["2026-12-31T07:00:00.000Z", "Dec 31 at 08:00"],
  ["2026-01-04T07:00:00.000Z", "Jan 4, 2026 at 08:00"],
])("%s reads as %s in Paris", (instant, text) => {
  expect(routineMoment(instant, now, "Europe/Paris")).toBe(text);
});

test("the history names each day", () => {
  expect(routineDay("2027-01-04T07:00:00.000Z", now, "Europe/Paris")).toBe("Yesterday");
  expect(routineDay("2027-01-03T07:00:00.000Z", now, "Europe/Paris")).toBe("Sunday, January 3");
});

test("a schedule names its place only when it is not in the time zone of the device", () => {
  expect(foreignTimeZoneText(deviceTimeZone())).toBeNull();
  expect(foreignTimeZoneText("America/Argentina/Buenos_Aires")).toBe("Buenos Aires time");
});

test("the history tells a manual run and a late start", () => {
  const at = "2027-01-05T07:00:00.000Z";
  const note = (run: Parameters<typeof createRoutineRunFixture>[0]) =>
    routineRunNote(createRoutineRunFixture({ at, dueAt: at, ...run }));
  expect(note({ startedAt: "2027-01-05T07:00:04.000Z" })).toBeNull();
  expect(note({ startedAt: "2027-01-05T10:20:00.000Z" })).toMatch(/^Started at \d\d:20$/);
  expect(note({ startedAt: null })).toBeNull();
  expect(note({ trigger: "manual", dueAt: null })).toBe("Run now");
});
