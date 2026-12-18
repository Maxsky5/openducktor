import { describe, expect, mock, test } from "bun:test";
import { customSnoozeStart } from "@openducktor/frontend-core/sessions/navigation/session-snooze";
import {
  customSnoozeFieldLabels,
  customSnoozeFieldsDate,
  customSnoozeStatus,
  submitCustomSnooze,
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

  test("states when the session wakes, or why the picked time cannot be used", () => {
    expect(customSnoozeStatus(customSnoozeStart(NOW), NOW)).toMatch(
      /^Wakes Tue .+, or earlier when it needs you\.$/,
    );
    expect(customSnoozeStatus({ date: "2026-10-19", time: "13:00" }, NOW)).toBe(
      "Pick a time in the future.",
    );
  });

  test("snoozes until the picked time", async () => {
    const snooze = mock(async (_wakeAt: number) => {});
    expect(
      await submitCustomSnooze({ fields: { date: "2026-10-20", time: "09:30" }, now: NOW, snooze }),
    ).toBeNull();
    expect(snooze).toHaveBeenCalledWith(new Date(2026, 9, 20, 9, 30).getTime());
  });

  test("asks for a time in the future without a host command", async () => {
    const snooze = mock(async (_wakeAt: number) => {});
    expect(
      await submitCustomSnooze({ fields: { date: "2026-10-19", time: "14:00" }, now: NOW, snooze }),
    ).toBe("Pick a time in the future.");
    expect(snooze).not.toHaveBeenCalled();
  });

  test("returns the reason of the host when it refuses the snooze", async () => {
    const result = await submitCustomSnooze({
      fields: { date: "2026-10-20", time: "09:00" },
      now: NOW,
      snooze: async () => {
        throw new Error("The session no longer exists.");
      },
    });
    expect(result).toBe("The session no longer exists.");
  });
});
