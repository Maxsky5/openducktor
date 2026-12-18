import { errorMessage } from "@openducktor/frontend-core/lib/errors";
import {
  customSnoozeWakeAt,
  customSnoozeWakeText,
} from "@openducktor/frontend-core/sessions/navigation/session-snooze";

/**
 * The fields of the custom snooze form, as the desktop date and time inputs give them: `date` is
 * `YYYY-MM-DD` and `time` is `HH:MM`, in the time zone of the device.
 */
export type CustomSnoozeFields = { date: string; time: string };

const pad = (value: number): string => String(value).padStart(2, "0");

/** The value of the native pickers for the fields. */
export const customSnoozeFieldsDate = ({ date, time }: CustomSnoozeFields): Date => {
  const [year = 0, month = 1, day = 1] = date.split("-").map(Number);
  const [hour = 0, minute = 0] = time.split(":").map(Number);
  return new Date(year, month - 1, day, hour, minute);
};

/** The fields after the date picker gives a day. The time stays. */
export const withPickedDate = (fields: CustomSnoozeFields, picked: Date): CustomSnoozeFields => ({
  ...fields,
  date: `${picked.getFullYear()}-${pad(picked.getMonth() + 1)}-${pad(picked.getDate())}`,
});

/** The fields after the time picker gives a time. The date stays. */
export const withPickedTime = (fields: CustomSnoozeFields, picked: Date): CustomSnoozeFields => ({
  ...fields,
  time: `${pad(picked.getHours())}:${pad(picked.getMinutes())}`,
});

const dateLabel = new Intl.DateTimeFormat(undefined, { dateStyle: "medium" });
const timeLabel = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" });

/** The text of the Android date and time fields, in the format of the device. */
export const customSnoozeFieldLabels = (fields: CustomSnoozeFields) => {
  const value = customSnoozeFieldsDate(fields);
  return { date: dateLabel.format(value), time: timeLabel.format(value) };
};

/** The line under the fields: when the session wakes, or why the picked time cannot be used. */
export const customSnoozeStatus = (fields: CustomSnoozeFields, now: number): string => {
  const result = customSnoozeWakeAt(fields.date, fields.time, now);
  return "wakeAt" in result ? customSnoozeWakeText(result.wakeAt, now) : result.error;
};

/**
 * Checks the fields with the shared rule, then snoozes until that time. Returns the reason to show
 * under the fields, or null when the host took the snooze. The fields keep their values after a
 * failure, so the user can fix them or try again.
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
  const result = customSnoozeWakeAt(fields.date, fields.time, now);
  if ("error" in result) return result.error;
  try {
    await snooze(result.wakeAt);
    return null;
  } catch (cause) {
    return errorMessage(cause);
  }
};
