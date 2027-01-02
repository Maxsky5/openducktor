import {
  ROUTINE_WEEKDAY_VALUES,
  type RoutineSchedule,
  type RoutineWeekday,
} from "@openducktor/contracts";
import { Cron, DateTime, Option, Result } from "effect";

/** The fields of a recurring schedule. An empty set means every value. */
type CronFields = Pick<Cron.Cron, "minutes" | "hours" | "days" | "months" | "weekdays"> & {
  /**
   * A day must match both day fields, because one of them starts with `*`. Otherwise it matches one
   * of two restricted fields, as in cron.
   */
  readonly matchesBothDays: boolean;
};

const listFormat = new Intl.ListFormat("en-GB", { type: "conjunction" });
const DAY_MS = 24 * 60 * 60 * 1000;
const MINUTE_MS = 60 * 1000;
/** The days that one search reads. 29 February on one weekday comes back after at most 40 years. */
const SEARCH_DAYS = 41 * 366;

/** A schedule that cannot run. `field` names the schedule field to correct. */
export type ScheduleProblem = { field: string; message: string };

export type DueTimes = {
  /** The schedule in words. A cron expression stays as it is, because its words are too long. */
  text: string;
  /** The first due time after an instant, or null. */
  next(after: number): number | null;
  /**
   * The newest due times from `since` through `until`, oldest first. It returns at most `limit`.
   */
  latest(since: number, until: number, limit: number): number[];
};

const WEEKDAY_NUMBERS = {
  sunday: 0,
  monday: 1,
  tuesday: 2,
  wednesday: 3,
  thursday: 4,
  friday: 5,
  saturday: 6,
} satisfies Record<RoutineWeekday, number>;

const title = (word: string) => word.charAt(0).toUpperCase() + word.slice(1);

const weeklyText = (days: readonly RoutineWeekday[]): string => {
  const ordered = ROUTINE_WEEKDAY_VALUES.filter((day) => days.includes(day));
  const key = ordered.join();
  if (key === ROUTINE_WEEKDAY_VALUES.join()) return "Every day";
  if (key === ROUTINE_WEEKDAY_VALUES.slice(0, 5).join()) return "On weekdays";
  if (key === ROUTINE_WEEKDAY_VALUES.slice(5).join()) return "On weekends";
  return `Every ${listFormat.format(ordered.map(title))}`;
};

const cronOf = (
  values: Partial<Record<"minutes" | "hours" | "weekdays", readonly number[]>>,
): CronFields => ({
  ...Cron.make({ minutes: [], hours: [], days: [], months: [], weekdays: [], ...values }),
  matchesBothDays: true,
});

const timeFields = (time: string) => {
  const [hour, minute] = time.split(":").map(Number);
  return { hours: [hour!], minutes: [minute!] };
};

const cronText = (expression: string) => expression.trim().split(/\s+/).join(" ");

const parseCron = (expression: string): Result.Result<CronFields, ScheduleProblem> => {
  // The Effect parser also reads 6 fields, with seconds first.
  const segments = expression.trim().split(/\s+/);
  const parsed = segments.length === 5 ? Cron.parse(expression) : null;
  if (!parsed || Result.isFailure(parsed))
    return Result.fail({
      field: "expression",
      message:
        "Enter a cron expression with 5 valid fields: minute, hour, day of month, month, and day of week.",
    });
  return Result.succeed({
    ...parsed.success,
    matchesBothDays: [segments[2], segments[4]].some((segment) => segment?.startsWith("*")),
  });
};

const recurringFields = (
  schedule: Exclude<RoutineSchedule, { kind: "once" }>,
): Result.Result<{ fields: CronFields; text: string }, ScheduleProblem> => {
  switch (schedule.kind) {
    case "hourly":
      return Result.succeed({
        fields: cronOf({ minutes: [schedule.minute] }),
        text: `Every hour at :${String(schedule.minute).padStart(2, "0")}`,
      });
    case "daily":
      return Result.succeed({
        fields: cronOf(timeFields(schedule.time)),
        text: `Every day at ${schedule.time}`,
      });
    case "weekly":
      return Result.succeed({
        fields: cronOf({
          ...timeFields(schedule.time),
          weekdays: schedule.days.map((day) => WEEKDAY_NUMBERS[day]),
        }),
        text: `${weeklyText(schedule.days)} at ${schedule.time}`,
      });
    case "cron":
      return Result.map(parseCron(schedule.expression), (fields) => ({
        fields,
        text: cronText(schedule.expression),
      }));
  }
};

/** The offset of a zone in milliseconds at an instant. */
const offsetReader = (zone: DateTime.TimeZone) => (instant: number) =>
  DateTime.zonedOffset(DateTime.makeZonedUnsafe(instant, { timeZone: zone }));

/**
 * Converts a local time to an instant. A time that a clock change repeats gives its first
 * occurrence. A time that a clock change skips gives the first instant after the gap. `local` is
 * the local time read as UTC.
 */
const resolveLocalTime = (offsetAt: (instant: number) => number, local: number): number => {
  const before = offsetAt(local - DAY_MS);
  const after = offsetAt(local + DAY_MS);
  const matches = [local - before, local - after].filter(
    (instant) => instant + offsetAt(instant) === local,
  );
  if (matches.length > 0) return Math.min(...matches);
  // The clock change is in this range. Find the first instant with the new offset.
  let low = local - after;
  let high = local - before;
  while (high - low > 1) {
    const middle = Math.floor((low + high) / 2);
    if (offsetAt(middle) === before) low = middle;
    else high = middle;
  }
  return high;
};

const matchesDay = (
  { days, months, weekdays, matchesBothDays }: CronFields,
  day: Date,
): boolean => {
  if (months.size > 0 && !months.has(day.getUTCMonth() + 1)) return false;
  const inDays = days.size === 0 || days.has(day.getUTCDate());
  const inWeekdays = weekdays.size === 0 || weekdays.has(day.getUTCDay());
  return matchesBothDays || days.size === 0 || weekdays.size === 0
    ? inDays && inWeekdays
    : inDays || inWeekdays;
};

const range = (size: number) => Array.from({ length: size }, (_, value) => value);
const valuesOf = (values: ReadonlySet<number>, size: number) =>
  values.size === 0 ? range(size) : [...values].sort((left, right) => left - right);

const recurringDueTimes = (
  fields: CronFields,
  offsetAt: (instant: number) => number,
): Pick<DueTimes, "next" | "latest"> => {
  const times = valuesOf(fields.hours, 24).flatMap((hour) =>
    valuesOf(fields.minutes, 60).map((minute) => (hour * 60 + minute) * MINUTE_MS),
  );
  /** The due times of one local day, oldest first. `day` is its midnight, read as UTC. */
  const ofDay = (day: number): number[] => {
    if (!matchesDay(fields, new Date(day))) return [];
    const offset = offsetAt(day - DAY_MS);
    return offset === offsetAt(day + 2 * DAY_MS)
      ? times.map((time) => day + time - offset)
      : times.map((time) => resolveLocalTime(offsetAt, day + time));
  };
  const localDay = (instant: number) => {
    const local = instant + offsetAt(instant);
    return Math.floor(local / DAY_MS) * DAY_MS;
  };
  return {
    next: (after) => {
      const first = localDay(after) - DAY_MS;
      for (let index = 0; index < SEARCH_DAYS; index += 1) {
        const found = ofDay(first + index * DAY_MS).find((instant) => instant > after);
        if (found !== undefined) return found;
      }
      return null;
    },
    latest: (since, until, limit) => {
      // Local times that a clock change moves to the same instant give one due time.
      const found = new Set<number>();
      const last = localDay(since) - DAY_MS;
      for (let day = localDay(until) + DAY_MS; day >= last && found.size < limit; day -= DAY_MS)
        for (const instant of ofDay(day).reverse())
          if (instant >= since && instant <= until && found.size < limit) found.add(instant);
      return [...found].reverse();
    },
  };
};

const onceText = (local: Date, time: string) =>
  `Once on ${new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeZone: "UTC" }).format(local)} at ${time}`;

/** Reads a schedule. It fails for a schedule that OpenDucktor cannot calculate. */
export const dueTimesOf = (schedule: RoutineSchedule): Result.Result<DueTimes, ScheduleProblem> => {
  const zone = DateTime.zoneMakeNamed(schedule.timeZone);
  if (Option.isNone(zone))
    return Result.fail({
      field: "timeZone",
      message: `OpenDucktor does not know the time zone ${schedule.timeZone}. Select an IANA time zone, such as Europe/Paris.`,
    });
  const offsetAt = offsetReader(zone.value);
  if (schedule.kind === "once") {
    const local = Date.parse(`${schedule.localDateTime}:00.000Z`);
    // `Date` moves a day that does not exist, such as 30 February, to another month.
    if (
      Number.isNaN(local) ||
      new Date(local).toISOString().slice(0, 16) !== schedule.localDateTime
    )
      return Result.fail({ field: "localDateTime", message: "Enter a date that exists." });
    const instant = resolveLocalTime(offsetAt, local);
    return Result.succeed({
      text: onceText(new Date(local), schedule.localDateTime.slice(11)),
      next: (after) => (instant > after ? instant : null),
      latest: (since, until, limit) =>
        limit > 0 && instant >= since && instant <= until ? [instant] : [],
    });
  }
  return Result.map(recurringFields(schedule), ({ fields, text }) => ({
    text,
    ...recurringDueTimes(fields, offsetAt),
  }));
};

export type PlannedSchedule = { dueTimes: DueTimes; nextRunAt: number };

/** Reads a schedule that must have a due time after `now`. */
export const planSchedule = (
  schedule: RoutineSchedule,
  now: number,
): Result.Result<PlannedSchedule, ScheduleProblem> =>
  Result.flatMap(dueTimesOf(schedule), (dueTimes) => {
    const nextRunAt = dueTimes.next(now);
    if (nextRunAt !== null) return Result.succeed({ dueTimes, nextRunAt });
    return Result.fail(
      schedule.kind === "once"
        ? {
            field: "localDateTime",
            message: "This date passed. Select a date and a time in the future.",
          }
        : {
            field: "expression",
            message: "This cron expression has no due time. Correct its day and month.",
          },
    );
  });

const ONE_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/;
const twoDigits = (value: number) => String(value).padStart(2, "0");

/** A time zone after the schedule text. A name such as `MON` belongs to the cron expression. */
const ZONE_SUFFIX = /\s+(UTC|[A-Za-z_]+\/[A-Za-z0-9_+\-/]+)$/;

/**
 * Reads the schedule text of an agent: a local date and time for one run, or a cron expression,
 * with an optional time zone at the end. An expression that the page has a simple choice for
 * becomes that choice, so the user sees `On weekdays at 08:00`.
 */
export const readScheduleText = (
  input: string,
  defaultTimeZone: string,
): Result.Result<RoutineSchedule, ScheduleProblem> => {
  const timeZone = ZONE_SUFFIX.exec(input)?.[1] ?? defaultTimeZone;
  const text = input.replace(ZONE_SUFFIX, "");
  if (ONE_TIME.test(text)) return Result.succeed({ kind: "once", timeZone, localDateTime: text });
  return Result.map(parseCron(text), ({ minutes, hours, days, months, weekdays }) => {
    const [minute] = minutes;
    const [hour] = hours;
    const cron = { kind: "cron", timeZone, expression: cronText(text) } as const;
    if (minute === undefined || minutes.size !== 1 || days.size > 0 || months.size > 0) return cron;
    const isEachDay = weekdays.size === 0 || weekdays.size === ROUTINE_WEEKDAY_VALUES.length;
    if (hour === undefined) return isEachDay ? { kind: "hourly", timeZone, minute } : cron;
    if (hours.size !== 1) return cron;
    const time = `${twoDigits(hour)}:${twoDigits(minute)}`;
    if (isEachDay) return { kind: "daily", timeZone, time };
    return {
      kind: "weekly",
      timeZone,
      time,
      days: ROUTINE_WEEKDAY_VALUES.filter((day) => weekdays.has(WEEKDAY_NUMBERS[day])),
    };
  });
};

/** Writes a schedule with its time zone, as `readScheduleText` reads it. */
export const writeScheduleText = (schedule: RoutineSchedule): string =>
  `${scheduleTimes(schedule)} ${schedule.timeZone}`;

const scheduleTimes = (schedule: RoutineSchedule): string => {
  const cronTime = (time: string) => time.split(":").map(Number).reverse().join(" ");
  switch (schedule.kind) {
    case "once":
      return schedule.localDateTime;
    case "hourly":
      return `${schedule.minute} * * * *`;
    case "daily":
      return `${cronTime(schedule.time)} * * *`;
    case "weekly":
      return `${cronTime(schedule.time)} * * ${schedule.days.map((day) => WEEKDAY_NUMBERS[day]).join(",")}`;
    case "cron":
      return cronText(schedule.expression);
  }
};

/** An instant as the clock of a time zone shows it, such as `2027-01-05T08:00:00.000+01:00`. */
export const localIso = (instant: number, timeZone: string): string =>
  DateTime.formatIsoOffset(DateTime.makeZonedUnsafe(instant, { timeZone }));
