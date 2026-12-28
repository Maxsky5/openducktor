import { describe, expect, test } from "bun:test";
import { foldedGroups } from "./replicas/shell/nav";
import { ASKED_NAV, CHOICES, NOW, PICKED, QUESTION, START_NAV } from "./scenes/snooze/sample";
import { importProduct } from "./test-support/product-source";

type Choice = { id: string; label: string; wakeAt?: number | null };
type Snooze = { snoozedAt: number; wakeAt: number | null };

// SAFETY: session-snooze.ts exports these functions, and a missing export fails the test.
const snooze = await importProduct<{
  sessionSnoozeChoices: (now: number) => Choice[];
  formatSessionWakeTime: (wakeAt: number, now: number) => string;
  sessionSnoozeTimeLeft: (snooze: Snooze, now: number) => string | null;
}>("packages/frontend-core/src/sessions/navigation/session-snooze.ts");
// SAFETY: session-navigation-read-model.ts exports this set, and a missing export fails the test.
const readModel = await importProduct<{
  SESSION_NAVIGATION_GROUPS_FOLDED_AT_START: ReadonlySet<string>;
}>("packages/frontend-core/src/sessions/navigation/session-navigation-read-model.ts");
// SAFETY: notification-copy.ts exports this function, and a missing export fails the test.
const { buildNotificationCopy } = await importProduct<{
  buildNotificationCopy: (occurrence: {
    kind: string;
    role: string;
    task: { title: string };
    status: string;
  }) => { title: string; body: string };
}>("packages/frontend-core/src/notifications/notification-copy.ts");

const { year, month, day, hour, minute } = NOW;
const now = new Date(year, month - 1, day, hour, minute).getTime();

describe("the snooze of a session copied from the app", () => {
  test("the menu has the choices and the wake times of the app", () => {
    const shown = snooze.sessionSnoozeChoices(now).map(({ id, label, wakeAt }) => ({
      id,
      label,
      // The time format of the device can write a narrow space before AM and PM.
      ...(wakeAt && {
        wake: snooze.formatSessionWakeTime(wakeAt, now).replace(/\s/g, " "),
      }),
    }));
    expect(shown).toEqual(CHOICES.map((choice) => ({ ...choice })));
  });

  test("the snoozed row shows the time until it wakes", () => {
    const picked = snooze.sessionSnoozeChoices(now).find(({ id }) => id === PICKED.choice);
    const wakeAt = picked?.wakeAt ?? null;
    expect(snooze.sessionSnoozeTimeLeft({ snoozedAt: now, wakeAt }, now)).toBe(PICKED.left);
    // The other snoozed session wakes on Monday, so it comes after the Builder.
    const monday = snooze.sessionSnoozeChoices(now).find(({ id }) => id === "next_week");
    const other = START_NAV.entries.find(({ snooze: sleep }) => sleep);
    expect(
      snooze.sessionSnoozeTimeLeft({ snoozedAt: now, wakeAt: monday?.wakeAt ?? null }, now),
    ).toBe(other?.snooze?.left ?? null);
  });

  test("the Snoozed group starts folded, and the visitor opened it", () => {
    const { scope, entries } = ASKED_NAV;
    expect<readonly string[]>(foldedGroups({ scope, entries })).toEqual([
      ...readModel.SESSION_NAVIGATION_GROUPS_FOLDED_AT_START,
    ]);
    expect(foldedGroups(START_NAV)).toEqual([]);
  });

  test("the notification has the copy of a question", () => {
    const [role = "", title = ""] = QUESTION.title.split(" - ");
    expect(
      buildNotificationCopy({
        kind: "agent.question_asked",
        role,
        task: { title },
        status: QUESTION.body,
      }),
    ).toEqual(QUESTION);
  });
});
