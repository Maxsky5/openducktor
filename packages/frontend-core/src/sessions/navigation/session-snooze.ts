import { SESSION_SNOOZE_FUTURE_TIME_MESSAGE, type AgentChatRef } from "@openducktor/contracts";
import { errorMessage } from "../../lib/errors";
import type { SessionNavigationEntry } from "./session-navigation-read-model";

/**
 * Snooze choices, wake time text, and the snooze action of a row. Both clients show the same
 * choices and words. All times use the time zone and the time format of the device.
 */

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;
const EVENING_HOUR = 18;
const MORNING_HOUR = 9;

export type SessionSnoozeChoice =
  | { id: "1h" | "3h" | "evening" | "tomorrow" | "next_week"; label: string; wakeAt: number }
  | { id: "indefinite"; label: string; wakeAt: null }
  | { id: "custom"; label: string };

export const SESSION_SNOOZE_LABELS = {
  snooze: "Snooze session",
  wake: "Wake session",
  custom: "Custom…",
  customTitle: "Snooze session",
  customSubmit: "Snooze",
  notWhileNeeded: "Not available while the session needs you",
} as const;

const atLocalTime = (now: number, dayOffset: number, hour: number): number => {
  const date = new Date(now);
  date.setDate(date.getDate() + dayOffset);
  date.setHours(hour, 0, 0, 0);
  return date.getTime();
};

/** Monday of the next week. On a Monday, the Monday 7 days later. */
const daysToNextMonday = (now: number): number => (8 - new Date(now).getDay()) % 7 || 7;

/**
 * The snooze choices at `now`, in menu order. This evening shows only before 6:00 PM, and Next week
 * hides when it equals Tomorrow, which is on a Sunday.
 */
export const sessionSnoozeChoices = (now: number): SessionSnoozeChoice[] => {
  const tomorrow = atLocalTime(now, 1, MORNING_HOUR);
  const evening = atLocalTime(now, 0, EVENING_HOUR);
  const nextWeek = atLocalTime(now, daysToNextMonday(now), MORNING_HOUR);
  const choices: SessionSnoozeChoice[] = [
    { id: "1h", label: "1 hour", wakeAt: now + HOUR_MS },
    { id: "3h", label: "3 hours", wakeAt: now + 3 * HOUR_MS },
  ];
  if (now < evening) choices.push({ id: "evening", label: "This evening", wakeAt: evening });
  choices.push({ id: "tomorrow", label: "Tomorrow", wakeAt: tomorrow });
  if (nextWeek !== tomorrow)
    choices.push({ id: "next_week", label: "Next week", wakeAt: nextWeek });
  choices.push(
    { id: "indefinite", label: "Indefinitely", wakeAt: null },
    { id: "custom", label: SESSION_SNOOZE_LABELS.custom },
  );
  return choices;
};

const timeFormat = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" });
const weekdayFormat = new Intl.DateTimeFormat(undefined, { weekday: "short" });
const dateFormat = new Intl.DateTimeFormat(undefined, { dateStyle: "medium" });

const localDay = (time: number): number => {
  const date = new Date(time);
  return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
};

/**
 * The wake time as the device shows it: the time on the same day, the short weekday and time
 * within the next 6 days, and the date and time after that.
 */
export const formatSessionWakeTime = (wakeAt: number, now: number): string => {
  const time = timeFormat.format(wakeAt);
  const days = Math.round((localDay(wakeAt) - localDay(now)) / DAY_MS);
  if (days === 0) return time;
  if (days > 0 && days < 7) return `${weekdayFormat.format(wakeAt)} ${time}`;
  return `${dateFormat.format(wakeAt)} ${time}`;
};

/** The text of a snoozed row for its preview and accessible name. */
export const sessionSnoozeText = (
  snooze: NonNullable<SessionNavigationEntry["snooze"]>,
  now: number,
): string =>
  snooze.wakeAt === null
    ? "Snoozed indefinitely"
    : `Snoozed until ${formatSessionWakeTime(snooze.wakeAt, now)}`;

/**
 * The time left until wake, rounded up, in the short form of the session rows: `45m`, `3h`, or
 * `2d`. An indefinite snooze has no time. The minute clock of the rows can lag
 * the snooze by up to a minute, so the time counts from the snooze at the earliest: a new 1-hour
 * snooze reads `1h`, not `2h`.
 */
export const sessionSnoozeTimeLeft = (
  snooze: NonNullable<SessionNavigationEntry["snooze"]>,
  now: number,
): string | null => {
  if (snooze.wakeAt === null) return null;
  const left = snooze.wakeAt - Math.max(now, snooze.snoozedAt);
  if (left <= 0) return "now";
  const minutes = Math.ceil(left / MINUTE_MS);
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.ceil(left / HOUR_MS);
  if (hours < 24) return `${hours}h`;
  return `${Math.ceil(left / DAY_MS)}d`;
};

/** The line under the custom fields: when the session wakes with the picked time. */
export const customSnoozeWakeText = (wakeAt: number, now: number): string =>
  `Wakes ${formatSessionWakeTime(wakeAt, now)}, or earlier when it needs you.`;

/**
 * The custom fields as native date and time fields give them: `date` is `YYYY-MM-DD` and `time`
 * is `HH:MM`, in the time zone of the device.
 */
export type CustomSnoozeFields = { date: string; time: string };

const pad = (value: number): string => String(value).padStart(2, "0");

/** The values of the custom fields for a time. */
export const customSnoozeFields = (time: number): CustomSnoozeFields => {
  const date = new Date(time);
  return {
    date: `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`,
    time: `${pad(date.getHours())}:${pad(date.getMinutes())}`,
  };
};

/** The start values of the custom fields: tomorrow, 9:00 AM. */
export const customSnoozeStart = (now: number): CustomSnoozeFields =>
  customSnoozeFields(atLocalTime(now, 1, MORNING_HOUR));

/** The wake time of the custom fields, or the reason that the user must fix. */
export const customSnoozeWakeAt = (
  { date, time }: CustomSnoozeFields,
  now: number,
): { wakeAt: number } | { error: string } => {
  const dateParts = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  const timeParts = /^(\d{2}):(\d{2})/.exec(time);
  if (!dateParts || !timeParts) return { error: "Pick a date and a time." };
  const [, year, month, day] = dateParts.map(Number);
  const [, hour, minute] = timeParts.map(Number);
  const wakeAt = new Date(year!, month! - 1, day!, hour!, minute!).getTime();
  return wakeAt > now ? { wakeAt } : { error: SESSION_SNOOZE_FUTURE_TIME_MESSAGE };
};

/** The line under the custom fields: when the session wakes, or why the time cannot be used. */
export const customSnoozeStatus = (fields: CustomSnoozeFields, now: number): string => {
  const result = customSnoozeWakeAt(fields, now);
  return "wakeAt" in result ? customSnoozeWakeText(result.wakeAt, now) : result.error;
};

/**
 * Checks the custom fields, then snoozes until their time. Returns the reason to show under the
 * fields, or null when the host took the snooze. The fields keep their values after a failure, so
 * the user can fix them or try again.
 */
export const submitCustomSnooze = async ({
  fields,
  now,
  snooze,
}: {
  fields: CustomSnoozeFields;
  now: number;
  snooze: (wakeAt: number) => Promise<void>;
}): Promise<string | null> => {
  const result = customSnoozeWakeAt(fields, now);
  if ("error" in result) return result.error;
  try {
    await snooze(result.wakeAt);
    return null;
  } catch (cause) {
    return errorMessage(cause);
  }
};

/** The snooze action of a row, with the conversation that it snoozes or wakes. */
export type SessionSnoozeAction =
  | { kind: "snooze"; chat: AgentChatRef; unavailableReason: string | null }
  | { kind: "wake"; chat: AgentChatRef; snooze: NonNullable<SessionNavigationEntry["snooze"]> };

/**
 * The snooze action of a row, or null when the row cannot snooze: a host without snoozes
 * (`supported` false), a draft, or a blocked task without a saved session.
 */
export const sessionEntrySnoozeAction = (
  entry: Pick<SessionNavigationEntry, "chat" | "snooze" | "attention">,
  supported: boolean,
): SessionSnoozeAction | null => {
  const { chat } = entry;
  if (!supported || chat === null) return null;
  if (entry.snooze) return { kind: "wake", chat, snooze: entry.snooze };
  return {
    kind: "snooze",
    chat,
    unavailableReason: entry.attention.length > 0 ? SESSION_SNOOZE_LABELS.notWhileNeeded : null,
  };
};
