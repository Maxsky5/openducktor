import {
  type CustomSnoozeFields,
  customSnoozeFields,
} from "@openducktor/frontend-core/sessions/navigation/session-snooze";

/** The value of the native pickers for the fields. */
export const customSnoozeFieldsDate = ({ date, time }: CustomSnoozeFields): Date => {
  const [year = 0, month = 1, day = 1] = date.split("-").map(Number);
  const [hour = 0, minute = 0] = time.split(":").map(Number);
  return new Date(year, month - 1, day, hour, minute);
};

/** The fields after the date or the time picker gives a value. The other field stays. */
export const withPicked = (
  fields: CustomSnoozeFields,
  mode: keyof CustomSnoozeFields,
  picked: Date,
): CustomSnoozeFields => ({ ...fields, [mode]: customSnoozeFields(picked.getTime())[mode] });

const dateLabel = new Intl.DateTimeFormat(undefined, { dateStyle: "medium" });
const timeLabel = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" });

/** The text of the Android date and time fields, in the format of the device. */
export const customSnoozeFieldLabels = (fields: CustomSnoozeFields) => {
  const value = customSnoozeFieldsDate(fields);
  return { date: dateLabel.format(value), time: timeLabel.format(value) };
};
