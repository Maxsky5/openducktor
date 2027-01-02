import {
  type RoutineChanges,
  ROUTINE_RUN_HISTORY_LIMIT,
  type RoutineSchedule,
} from "@openducktor/contracts";
import { Result } from "effect";
import { HostValidationError } from "../../effect/host-errors";
import type { NewRoutineRun, RoutineChange, SavedRoutine, SavedRoutineRunReason } from "./routine";
import { runnerForgotten, runnerUnavailable, scheduleChanged } from "./routine-reasons";
import { type DueTimes, dueTimesOf, planSchedule } from "./routine-schedule";
import { applyChanges, hasScheduleChange } from "./routine-settings";

/** A run can start at most this long after its due time. */
const LATE_START_LIMIT_MS = 12 * 60 * 60 * 1000;

const scheduleError = ({ field, message }: { field: string; message: string }) =>
  new HostValidationError({ field: `schedule.${field}`, message });

/** Plans a schedule that must have a due time after `now`. */
export const planFutureSchedule = (schedule: RoutineSchedule, now: number) =>
  Result.mapError(planSchedule(schedule, now), scheduleError);

export const readDueTimes = ({ settings }: Pick<SavedRoutine, "settings">) =>
  Result.mapError(dueTimesOf(settings.schedule), scheduleError);

/** The due times of a Routine that passed without a result. */
export type PassedDueTimes = {
  /** The due times before the latest one. They can no longer start. */
  earlier: number[];
  latest: number;
  /** The latest due time can start until this time. */
  until: number;
  /** The due time after the latest one, or null. */
  following: number | null;
};

export const passedDueTimes = (
  routine: Pick<SavedRoutine, "nextRunAt" | "settings">,
  now: number,
): Result.Result<PassedDueTimes | null, HostValidationError> => {
  const { nextRunAt } = routine;
  return nextRunAt === null || nextRunAt > now
    ? Result.succeed(null)
    : Result.map(readDueTimes(routine), (dueTimes) => passedSince(dueTimes, nextRunAt, now));
};

const passedSince = (dueTimes: DueTimes, nextRunAt: number, now: number): PassedDueTimes => {
  // One pass saves at most the results that the history can show.
  const found = dueTimes.latest(nextRunAt, now, ROUTINE_RUN_HISTORY_LIMIT);
  // An update of the time zone data can move a saved due time out of the schedule.
  const passed = found.length > 0 ? found : [nextRunAt];
  const latest = passed[passed.length - 1]!;
  const following = dueTimes.next(latest);
  return {
    earlier: passed.slice(0, -1),
    latest,
    until: Math.min(latest + LATE_START_LIMIT_MS, following ?? Number.POSITIVE_INFINITY),
    following,
  };
};

/** Tells why a due time was missed, from what this host saw while the run could start. */
export type MissedReason = (dueAt: number) => SavedRoutineRunReason;

const settledRun = (
  dueAt: number,
  result: "missed" | "skipped",
  reason: SavedRoutineRunReason,
): NewRoutineRun => ({
  id: crypto.randomUUID(),
  trigger: "schedule",
  dueAt,
  result,
  reason,
  sessionId: null,
  startedAt: null,
});

const missedRuns = (dueTimes: readonly number[], missed: MissedReason) =>
  dueTimes.map((dueAt) => settledRun(dueAt, "missed", missed(dueAt)));

/** Moves a Routine to the due time after its latest result. Without one, it is complete. */
const afterLatest = ({ following }: PassedDueTimes) =>
  following === null ? { state: "completed" as const, nextRunAt: null } : { nextRunAt: following };

/**
 * Settles the due times that passed when no run can wait any longer: the latest one is skipped with
 * `reason`, unless its limit passed.
 */
const settleWaiting = (
  passed: PassedDueTimes,
  now: number,
  reason: SavedRoutineRunReason,
  missed: MissedReason,
): NewRoutineRun[] => [
  ...missedRuns(passed.earlier, missed),
  passed.until < now
    ? settledRun(passed.latest, "missed", missed(passed.latest))
    : settledRun(passed.latest, "skipped", reason),
];

/**
 * Takes the schedule away from an active Routine: a pause, a closed workspace, or a lost runner. A
 * one-time Routine whose due time got its result is complete.
 */
export const stopSchedule = (
  routine: SavedRoutine,
  now: number,
  state: "active" | "paused",
  reason: SavedRoutineRunReason,
  missed: MissedReason,
) =>
  Result.map(
    passedDueTimes(routine, now),
    (passed) =>
      ({
        routine: {
          state: passed && passed.following === null ? "completed" : state,
          nextRunAt: null,
        },
        runs: passed ? settleWaiting(passed, now, reason, missed) : [],
      }) satisfies RoutineChange,
  );

/** Takes the runner away from a Routine. An active one is paused, and needs another runner. */
export const releaseRunner = (routine: SavedRoutine, runnerName: string, now: number) =>
  Result.gen(function* () {
    const missed = runnerUnavailable(runnerName);
    const stopped: RoutineChange =
      routine.state === "active"
        ? yield* stopSchedule(routine, now, "paused", runnerForgotten, () => missed)
        : {};
    return {
      ...stopped,
      routine: { ...stopped.routine, settings: { ...routine.settings, runnerId: null } },
    } satisfies RoutineChange;
  });

/**
 * Settles the due times that can no longer start. The latest one stays when it can still start.
 * Null: nothing passed.
 */
export const expireDueTimes = (
  passed: PassedDueTimes,
  now: number,
  missed: MissedReason,
): RoutineChange | null => {
  if (passed.until < now)
    return {
      routine: afterLatest(passed),
      runs: missedRuns([...passed.earlier, passed.latest], missed),
    };
  return passed.earlier.length > 0
    ? { routine: { nextRunAt: passed.latest }, runs: missedRuns(passed.earlier, missed) }
    : null;
};

/** What a check decided for the latest due time. */
export type DueOutcome =
  | { result: "starting"; runId: string; sessionId: string }
  | { result: "skipped"; reason: SavedRoutineRunReason };

/**
 * Gives the latest due time its run, and the earlier ones their results. The latest one must still
 * be in its limit.
 */
export const claimDueTime = (
  passed: PassedDueTimes,
  now: number,
  outcome: DueOutcome,
  missed: MissedReason,
): RoutineChange => ({
  routine: afterLatest(passed),
  runs: [
    ...missedRuns(passed.earlier, missed),
    outcome.result === "skipped"
      ? settledRun(passed.latest, "skipped", outcome.reason)
      : startingRun(outcome, "schedule", passed.latest, now),
  ],
});

export const startingRun = (
  { runId, sessionId }: { runId: string; sessionId: string },
  trigger: NewRoutineRun["trigger"],
  dueAt: number | null,
  startedAt: number,
): NewRoutineRun => ({
  id: runId,
  trigger,
  dueAt,
  result: "starting",
  reason: null,
  sessionId,
  startedAt,
});

/** Starts the schedule of a Routine after a pause or a workspace close. */
export const resumeSchedule = (routine: SavedRoutine, now: number) =>
  Result.gen(function* () {
    if (routine.settings.runnerId === null)
      return yield* Result.fail(
        new HostValidationError({
          field: "runnerId",
          message: "Select a runner for this Routine, then resume it.",
        }),
      );
    const { nextRunAt } = yield* planFutureSchedule(routine.settings.schedule, now);
    return { routine: { state: "active", nextRunAt } } satisfies RoutineChange;
  });

/**
 * Saves edited settings. A new schedule skips the waiting run. It also starts a complete Routine
 * again, and a paused Routine stays paused.
 */
export const editRoutine = (
  routine: SavedRoutine,
  changes: RoutineChanges,
  now: number,
  missed: MissedReason,
) =>
  Result.gen(function* () {
    const settings = applyChanges(routine.settings, changes);
    if (!hasScheduleChange(routine, changes))
      return { routine: { settings } } satisfies RoutineChange;
    const { nextRunAt } = yield* planFutureSchedule(settings.schedule, now);
    const passed = yield* passedDueTimes(routine, now);
    const active = routine.state !== "paused";
    return {
      routine: {
        settings,
        state: active ? "active" : "paused",
        nextRunAt: active && routine.workspaceOpen ? nextRunAt : null,
      },
      runs: passed ? settleWaiting(passed, now, scheduleChanged, missed) : [],
    } satisfies RoutineChange;
  });
