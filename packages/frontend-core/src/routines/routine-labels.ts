import {
  type Routine,
  type RoutineRun,
  type RoutineRunResult,
  type RoutineWeekday,
  RUNTIME_DESCRIPTORS_BY_KIND,
  runtimeKindSchema,
} from "@openducktor/contracts";

export const ROUTINE_RESULT_LABELS = {
  starting: "Starting",
  started: "Started",
  skipped: "Skipped",
  missed: "Missed",
  failed: "Failed",
} as const satisfies Record<RoutineRunResult, string>;

export const ROUTINE_WEEKDAY_LABELS = {
  monday: { short: "Mon", long: "Monday" },
  tuesday: { short: "Tue", long: "Tuesday" },
  wednesday: { short: "Wed", long: "Wednesday" },
  thursday: { short: "Thu", long: "Thursday" },
  friday: { short: "Fri", long: "Friday" },
  saturday: { short: "Sat", long: "Saturday" },
  sunday: { short: "Sun", long: "Sunday" },
} as const satisfies Record<RoutineWeekday, { short: string; long: string }>;

const DAY_MS = 24 * 60 * 60 * 1000;

/** The time zone of this device. */
export const deviceTimeZone = (): string => Intl.DateTimeFormat().resolvedOptions().timeZone;

const createZoneFormat = (timeZone: string) => {
  const format = (options: Intl.DateTimeFormatOptions) =>
    new Intl.DateTimeFormat("en-US", { ...options, timeZone });
  return {
    // `en-CA` gives `2027-01-05`, which reads back as a day without a time zone.
    isoDay: new Intl.DateTimeFormat("en-CA", { dateStyle: "short", timeZone }),
    // The schedule text of the host uses 24 hours.
    time: format({ hour: "2-digit", minute: "2-digit", hourCycle: "h23" }),
    weekday: format({ weekday: "long" }),
    date: format({ month: "short", day: "numeric" }),
    dateWithYear: format({ month: "short", day: "numeric", year: "numeric" }),
    dateWithWeekday: format({ weekday: "short", month: "short", day: "numeric" }),
    longDate: format({ weekday: "long", month: "long", day: "numeric" }),
  };
};
const zoneFormats = new Map<string, ReturnType<typeof createZoneFormat>>();
const zoneFormatOf = (timeZone: string) => {
  const known = zoneFormats.get(timeZone);
  if (known) return known;
  const format = createZoneFormat(timeZone);
  zoneFormats.set(timeZone, format);
  return format;
};

/** A date further away than this names its year. */
const YEAR_DAYS = 180;

/** The days from `now` to an instant, on the calendar of a time zone. Yesterday is -1. */
const daysUntil = (instant: Date, now: number, timeZone: string): number => {
  const { isoDay } = zoneFormatOf(timeZone);
  return (Date.parse(isoDay.format(instant)) - Date.parse(isoDay.format(now))) / DAY_MS;
};
const NEAR_DAYS = new Map([
  [-1, "Yesterday"],
  [0, "Today"],
  [1, "Tomorrow"],
]);

/** The clock of an instant, such as `08:00`. */
export const routineClock = (instant: string, timeZone = deviceTimeZone()): string =>
  zoneFormatOf(timeZone).time.format(new Date(instant));

/**
 * When an instant is, as people say it: `Tomorrow at 08:00`, `Monday at 08:00` in the next days,
 * and `Jan 12 at 08:00` for the other days.
 */
export const routineMoment = (
  instant: string,
  now: number,
  timeZone = deviceTimeZone(),
): string => {
  const moment = new Date(instant);
  const { weekday, date, dateWithYear } = zoneFormatOf(timeZone);
  const days = daysUntil(moment, now, timeZone);
  const day =
    NEAR_DAYS.get(days) ??
    (days > 1 && days < 7 ? weekday : Math.abs(days) < YEAR_DAYS ? date : dateWithYear).format(
      moment,
    );
  return `${day} at ${routineClock(instant, timeZone)}`;
};

/** The day of an instant, as the title of a part of the history. */
export const routineDay = (instant: string, now: number, timeZone = deviceTimeZone()): string => {
  const moment = new Date(instant);
  return (
    NEAR_DAYS.get(daysUntil(moment, now, timeZone)) ??
    zoneFormatOf(timeZone).longDate.format(moment)
  );
};

/** `Europe/Paris` as people read it. */
export const formatTimeZone = (timeZone: string): string => timeZone.replaceAll("_", " ");

/** An instant that stays correct later, such as `Mon, Jan 5 at 08:00 · Europe/Paris`. */
export const routineInstantWithZone = (instant: string, timeZone: string): string =>
  `${zoneFormatOf(timeZone).dateWithWeekday.format(new Date(instant))} at ${routineClock(instant, timeZone)} · ${formatTimeZone(timeZone)}`;

/** The place of a schedule that does not use the time of this device, such as `Tokyo time`. */
export const foreignTimeZoneText = (timeZone: string): string | null =>
  timeZone === deviceTimeZone()
    ? null
    : timeZone === "UTC"
      ? "UTC"
      : `${formatTimeZone(timeZone.slice(timeZone.lastIndexOf("/") + 1))} time`;

/** The harness, the model, and the effort. A later host can send a harness that is unknown here. */
export const routineModelText = (
  runtimeKind: string,
  modelId: string,
  effort: string | null | undefined,
): string => {
  const kind = runtimeKindSchema.safeParse(runtimeKind);
  return [
    kind.success ? RUNTIME_DESCRIPTORS_BY_KIND[kind.data].label : runtimeKind,
    modelId,
    effort,
  ]
    .filter(Boolean)
    .join(" · ");
};

/** What shows in place of the next due time when a Routine has none. */
export const noNextRunText = ({ state }: Pick<Routine, "state">): string =>
  state === "paused" ? "Paused" : "Finished";

/** What stops or delays the next run now, or null. */
export const routineProblem = (
  { waiting, settings }: Pick<Routine, "waiting" | "settings">,
  runnerName: string | undefined,
): string | null => {
  if (settings.runnerId === null) return "Needs a runner";
  return waiting ? `Waits for ${runnerName ?? "its runner"}` : null;
};

/** How a run started, if it is not at its due time: by the user, or late. */
export const routineRunNote = ({ trigger, at, startedAt }: RoutineRun): string | null => {
  if (trigger === "manual") return "Run now";
  if (!startedAt || routineClock(at) === routineClock(startedAt)) return null;
  return `Started at ${routineClock(startedAt)}`;
};
