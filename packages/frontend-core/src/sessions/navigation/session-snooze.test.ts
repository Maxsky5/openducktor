import { describe, expect, mock, test } from "bun:test";
import {
  customSnoozeStart,
  customSnoozeStatus,
  customSnoozeWakeAt,
  customSnoozeWakeText,
  formatSessionWakeTime,
  sessionEntrySnoozeAction,
  sessionSnoozeChoices,
  sessionSnoozeText,
  sessionSnoozeTimeLeft,
  submitCustomSnooze,
} from "./session-snooze";

const HOUR = 60 * 60_000;
// Thursday, December 17, 2026, local time.
const at = (day: number, hour: number, minute = 0) =>
  new Date(2026, 11, day, hour, minute).getTime();
const wakeTimes = (now: number) =>
  Object.fromEntries(
    sessionSnoozeChoices(now).map((choice) => [
      choice.id,
      "wakeAt" in choice ? choice.wakeAt : "dialog",
    ]),
  );

describe("sessionSnoozeChoices", () => {
  test("offers every choice in order before 6:00 PM on a weekday", () => {
    const now = at(17, 10, 30);
    expect(sessionSnoozeChoices(now).map((choice) => choice.label)).toEqual([
      "1 hour",
      "3 hours",
      "This evening",
      "Tomorrow",
      "Next week",
      "Indefinitely",
      "Custom…",
    ]);
    expect(wakeTimes(now)).toEqual({
      "1h": now + HOUR,
      "3h": now + 3 * HOUR,
      evening: at(17, 18),
      tomorrow: at(18, 9),
      next_week: at(21, 9),
      indefinite: null,
      custom: "dialog",
    });
  });

  test("hides This evening from 6:00 PM", () => {
    expect(wakeTimes(at(17, 18))).not.toHaveProperty("evening");
  });

  test("wakes next week on the Monday 7 days later on a Monday", () => {
    expect(wakeTimes(at(21, 8)).next_week).toBe(at(28, 9));
  });

  test("shows only Tomorrow on a Sunday, because Next week has the same time", () => {
    const choices = wakeTimes(at(20, 12));
    expect(choices.tomorrow).toBe(at(21, 9));
    expect(choices).not.toHaveProperty("next_week");
  });
});

describe("custom snooze", () => {
  test("starts at tomorrow, 9:00 AM", () => {
    expect(customSnoozeStart(at(31, 23))).toEqual({ date: "2027-01-01", time: "09:00" });
  });

  test("accepts only a time in the future", () => {
    const now = at(17, 10);
    expect(customSnoozeWakeAt({ date: "2026-12-17", time: "10:01" }, now)).toEqual({
      wakeAt: at(17, 10, 1),
    });
    expect(customSnoozeWakeAt({ date: "2026-12-17", time: "10:00" }, now)).toEqual({
      error: "Pick a time in the future.",
    });
    expect(customSnoozeWakeAt({ date: "", time: "10:00" }, now)).toEqual({
      error: "Pick a date and a time.",
    });
  });

  describe("form", () => {
    // A Monday at 2:00 PM in the time zone of the device.
    const NOW = new Date(2026, 9, 19, 14, 0).getTime();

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
        await submitCustomSnooze({
          fields: { date: "2026-10-20", time: "09:30" },
          now: NOW,
          snooze,
        }),
      ).toBeNull();
      expect(snooze).toHaveBeenCalledWith(new Date(2026, 9, 20, 9, 30).getTime());
    });

    test("asks for a time in the future without a host command", async () => {
      const snooze = mock(async (_wakeAt: number) => {});
      expect(
        await submitCustomSnooze({
          fields: { date: "2026-10-19", time: "14:00" },
          now: NOW,
          snooze,
        }),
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
});

describe("snooze labels", () => {
  test.each([
    [at(17, 8, 45), "45m"],
    [at(17, 9, 29) + 30_000, "1m"],
    [at(17, 6, 30), "3h"],
    [at(17, 6, 29), "4h"],
    [at(15, 9, 30), "2d"],
    [at(17, 9, 31), "now"],
  ])("rounds the time left up (now %p)", (now, label) => {
    expect(sessionSnoozeTimeLeft({ snoozedAt: 0, wakeAt: at(17, 9, 30) }, now)).toBe(label);
  });

  test("counts a new snooze from its start when the minute clock lags", () => {
    const snoozedAt = at(17, 9, 0) + 30_000;
    const snooze = { snoozedAt, wakeAt: snoozedAt + 60 * 60_000 };
    // The row clock last ticked before the snooze, so the plain difference is 61 minutes.
    expect(sessionSnoozeTimeLeft(snooze, at(17, 9, 0))).toBe("1h");
  });

  test("states the wake time of the custom fields", () => {
    const time = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" });
    expect(customSnoozeWakeText(at(18, 9), at(17, 10))).toBe(
      `Wakes Fri ${time.format(at(18, 9))}, or earlier when it needs you.`,
    );
  });

  test("shows no time left for a snooze until the session needs you", () => {
    expect(sessionSnoozeTimeLeft({ snoozedAt: 0, wakeAt: null }, at(17, 9))).toBeNull();
    expect(sessionSnoozeText({ snoozedAt: 0, wakeAt: null }, at(17, 9))).toBe(
      "Snoozed indefinitely",
    );
  });

  test("names the day of a wake time after today", () => {
    const now = at(17, 10);
    const time = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" });
    expect(formatSessionWakeTime(at(17, 18), now)).toBe(time.format(at(17, 18)));
    expect(sessionSnoozeText({ snoozedAt: 0, wakeAt: at(21, 9) }, now)).toBe(
      `Snoozed until Mon ${time.format(at(21, 9))}`,
    );
    expect(formatSessionWakeTime(at(31, 9), now)).toContain("31");
  });
});

describe("sessionEntrySnoozeAction", () => {
  const chat = { kind: "workspace_session" as const, workspaceId: "alpha", sessionId: "chat" };

  test("offers snooze, wake, or nothing by row state and host support", () => {
    expect(sessionEntrySnoozeAction({ chat, snooze: null, attention: [] }, true)).toEqual({
      kind: "snooze",
      chat,
      unavailableReason: null,
    });
    expect(sessionEntrySnoozeAction({ chat, snooze: null, attention: ["question"] }, true)).toEqual(
      {
        kind: "snooze",
        chat,
        unavailableReason: "Not available while the session needs you",
      },
    );
    expect(
      sessionEntrySnoozeAction(
        { chat, snooze: { snoozedAt: 1, wakeAt: null }, attention: [] },
        true,
      ),
    ).toEqual({ kind: "wake", chat, snooze: { snoozedAt: 1, wakeAt: null } });
    expect(sessionEntrySnoozeAction({ chat: null, snooze: null, attention: [] }, true)).toBeNull();
    expect(sessionEntrySnoozeAction({ chat, snooze: null, attention: [] }, false)).toBeNull();
  });
});
