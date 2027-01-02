import { describe, expect, test } from "bun:test";
import type { RoutineSchedule } from "@openducktor/contracts";
import { Result } from "effect";
import { dueTimesOf, planSchedule, readScheduleText, writeScheduleText } from "./routine-schedule";

const paris = "Europe/Paris";
const at = (iso: string) => Date.parse(iso);
const due = (schedule: RoutineSchedule) => Result.getOrThrow(dueTimesOf(schedule));
const nextTimes = (schedule: RoutineSchedule, after: string, count: number) => {
  const times: string[] = [];
  let last = at(after);
  for (let index = 0; index < count; index += 1) {
    const next = due(schedule).next(last);
    if (next === null) break;
    times.push(new Date(next).toISOString());
    last = next;
  }
  return times;
};
const daily = (time: string, timeZone = paris): RoutineSchedule => ({
  kind: "daily",
  time,
  timeZone,
});
const cron = (expression: string, timeZone = "UTC"): RoutineSchedule => ({
  kind: "cron",
  expression,
  timeZone,
});

describe("due times", () => {
  test("a daily time in a gap runs at the first valid time, once", () => {
    // Paris skips 02:00 through 02:59 on 28 March 2027.
    expect(nextTimes(daily("02:30"), "2027-03-26T12:00:00Z", 3)).toEqual([
      "2027-03-27T01:30:00.000Z",
      "2027-03-28T01:00:00.000Z",
      "2027-03-29T00:30:00.000Z",
    ]);
  });

  test("a repeated time runs at its first occurrence only", () => {
    // Paris repeats 02:00 through 02:59 on 31 October 2027.
    expect(nextTimes(daily("02:30"), "2027-10-30T12:00:00Z", 2)).toEqual([
      "2027-10-31T00:30:00.000Z",
      "2027-11-01T01:30:00.000Z",
    ]);
    // An instant in the second occurrence does not bring the time back.
    expect(nextTimes(daily("02:30"), "2027-10-31T01:10:00Z", 1)).toEqual([
      "2027-11-01T01:30:00.000Z",
    ]);
  });

  test("planned times that move to the same moment give one run", () => {
    const schedule = cron("0,15,30 2,3 * * *", paris);
    expect(nextTimes(schedule, "2027-03-28T00:00:00Z", 3)).toEqual([
      "2027-03-28T01:00:00.000Z",
      "2027-03-28T01:15:00.000Z",
      "2027-03-28T01:30:00.000Z",
    ]);
    expect(
      due(schedule).latest(at("2027-03-28T00:00:00Z"), at("2027-03-28T01:20:00Z"), 100),
    ).toEqual([at("2027-03-28T01:00:00Z"), at("2027-03-28T01:15:00Z")]);
  });

  test("an hourly schedule has one run less when an hour repeats", () => {
    expect(
      nextTimes({ kind: "hourly", minute: 0, timeZone: paris }, "2027-10-30T23:30:00Z", 3),
    ).toEqual(["2027-10-31T00:00:00.000Z", "2027-10-31T02:00:00.000Z", "2027-10-31T03:00:00.000Z"]);
  });

  test("a half-hour clock change gives the exact end of its gap", () => {
    // Lord Howe Island skips 02:00 through 02:29 on 3 October 2027.
    expect(nextTimes(daily("02:10", "Australia/Lord_Howe"), "2027-10-02T00:00:00Z", 1)).toEqual([
      "2027-10-02T15:30:00.000Z",
    ]);
  });

  test("a weekly schedule uses the days of its own time zone", () => {
    const schedule: RoutineSchedule = {
      kind: "weekly",
      days: ["monday"],
      time: "08:00",
      timeZone: "Asia/Tokyo",
    };
    expect(nextTimes(schedule, "2027-01-01T00:00:00Z", 2)).toEqual([
      "2027-01-03T23:00:00.000Z",
      "2027-01-10T23:00:00.000Z",
    ]);
  });

  test("a cron expression with both day fields runs on either day", () => {
    expect(nextTimes(cron("0 9 15 * 1"), "2027-01-11T10:00:00Z", 3)).toEqual([
      "2027-01-15T09:00:00.000Z",
      "2027-01-18T09:00:00.000Z",
      "2027-01-25T09:00:00.000Z",
    ]);
  });

  test("29 February on one weekday is found after 40 years", () => {
    expect(nextTimes(cron("0 9 29 2 */6"), "2032-03-01T00:00:00Z", 2)).toEqual([
      // `*/6` is Sunday and Saturday.
      "2048-02-29T09:00:00.000Z",
      "2060-02-29T09:00:00.000Z",
    ]);
    // 2100 has no 29 February, so the longest gap crosses it. `*/7` is Sunday.
    expect(nextTimes(cron("0 9 29 2 */7"), "2088-03-01T00:00:00Z", 1)).toEqual([
      "2128-02-29T09:00:00.000Z",
    ]);
  });

  test("the newest passed due times stay within the limit, oldest first", () => {
    expect(
      due(cron("* * * * *")).latest(at("2020-01-01T00:00:00Z"), at("2027-01-01T00:00:30Z"), 3),
    ).toEqual([at("2026-12-31T23:58:00Z"), at("2026-12-31T23:59:00Z"), at("2027-01-01T00:00:00Z")]);
  });
});

describe("plan schedule", () => {
  const now = at("2027-01-01T12:00:00Z");
  test.each([
    [{ kind: "once", localDateTime: "2027-01-01T12:59", timeZone: paris }, "localDateTime"],
    [{ kind: "once", localDateTime: "2027-02-30T10:00", timeZone: paris }, "localDateTime"],
    [cron("0 0 30 2 *"), "expression"],
    [cron("0 0 0 * * *"), "expression"],
    [cron("61 * * * *"), "expression"],
    [daily("08:00", "Mars/Base"), "timeZone"],
  ] satisfies [RoutineSchedule, string][])("refuses %o", (schedule, field) => {
    const result = planSchedule(schedule, now);
    expect(Result.isFailure(result) && result.failure.field).toBe(field);
  });

  test("accepts a one-time date in the future of its time zone", () => {
    const result = planSchedule(
      { kind: "once", localDateTime: "2027-01-01T13:01", timeZone: paris },
      now,
    );
    expect(Result.getOrThrow(result).nextRunAt).toBe(at("2027-01-01T12:01:00Z"));
  });
});

test.each([
  [
    { kind: "once", localDateTime: "2027-01-05T22:00", timeZone: paris },
    "Once on Jan 5, 2027 at 22:00",
  ],
  [{ kind: "hourly", minute: 5, timeZone: paris }, "Every hour at :05"],
  [daily("08:00"), "Every day at 08:00"],
  [
    {
      kind: "weekly",
      days: ["friday", "monday", "tuesday", "wednesday", "thursday"],
      time: "08:00",
      timeZone: paris,
    },
    "On weekdays at 08:00",
  ],
  [
    { kind: "weekly", days: ["thursday", "monday"], time: "09:30", timeZone: paris },
    "Every Monday and Thursday at 09:30",
  ],
  [cron(" */15  9-17 * * 1-5 "), "*/15 9-17 * * 1-5"],
] satisfies [RoutineSchedule, string][])("describes %o", (schedule, text) => {
  expect(due(schedule).text).toBe(text);
});

test.each([
  ["0 8 * * *", daily("08:00"), "0 8 * * *"],
  ["15 * * * *", { kind: "hourly", minute: 15, timeZone: paris }, "15 * * * *"],
  [
    "30 9 * * MON-WED",
    { kind: "weekly", days: ["monday", "tuesday", "wednesday"], time: "09:30", timeZone: paris },
    "30 9 * * 1,2,3",
  ],
  ["0 8 * * 0-6", daily("08:00"), "0 8 * * *"],
  ["0 9 1 * *", cron("0 9 1 * *", paris), "0 9 1 * *"],
  ["0 9,18 * * *", cron("0 9,18 * * *", paris), "0 9,18 * * *"],
  ["15 * * * 1", cron("15 * * * 1", paris), "15 * * * 1"],
  ["* * * * *", cron("* * * * *", paris), "* * * * *"],
  [
    "2031-03-05T22:00",
    { kind: "once", localDateTime: "2031-03-05T22:00", timeZone: paris },
    "2031-03-05T22:00",
  ],
] satisfies [string, RoutineSchedule, string][])(
  "the schedule text %s of an agent becomes the choice of the page",
  (text, schedule, written) => {
    expect(Result.getOrThrow(readScheduleText(text, paris))).toEqual(schedule);
    expect(writeScheduleText(schedule)).toBe(`${written} ${paris}`);
  },
);

test("a time zone at the end of a schedule text replaces the default", () => {
  const read = (text: string) => Result.getOrThrow(readScheduleText(text, paris)).timeZone;
  expect(read("0 9 * * MON America/Argentina/Buenos_Aires")).toBe("America/Argentina/Buenos_Aires");
  expect(read("2031-03-05T22:00 UTC")).toBe("UTC");
  expect(read("0 9 * * MON")).toBe(paris);
});

test.each(["every day", "0 0 8 * * *", "2031-03-05T22:00Z", "2031-03-05"])(
  "the schedule text %s is refused",
  (text) => {
    expect(Result.isFailure(readScheduleText(text, paris))).toBe(true);
  },
);
