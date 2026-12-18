import { describe, expect, test } from "bun:test";
import { customSnoozeStart } from "@openducktor/frontend-core/sessions/navigation/session-snooze";
import {
  customSnoozeFieldLabels,
  customSnoozeFieldsDate,
  withPickedDate,
  withPickedTime,
} from "./custom-snooze-form";

// A Monday at 2:00 PM in the time zone of the device.
const NOW = new Date(2026, 9, 19, 14, 0).getTime();

describe("custom snooze form", () => {
  test("starts the pickers at tomorrow, 9:00 AM", () => {
    expect(customSnoozeFieldsDate(customSnoozeStart(NOW)).getTime()).toBe(
      new Date(2026, 9, 20, 9, 0).getTime(),
    );
  });

  test("keeps the time when the date changes, and the date when the time changes", () => {
    const start = customSnoozeStart(NOW);
    const date = withPickedDate(start, new Date(2026, 11, 3, 23, 59));
    expect(date).toEqual({ date: "2026-12-03", time: "09:00" });
    expect(withPickedTime(date, new Date(2027, 0, 1, 7, 5))).toEqual({
      date: "2026-12-03",
      time: "07:05",
    });
  });

  test("shows the fields in the format of the device", () => {
    const value = new Date(2026, 9, 20, 9, 0);
    expect(customSnoozeFieldLabels({ date: "2026-10-20", time: "09:00" })).toEqual({
      date: new Intl.DateTimeFormat(undefined, { dateStyle: "medium" }).format(value),
      time: new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" }).format(
        value,
      ),
    });
  });
});
