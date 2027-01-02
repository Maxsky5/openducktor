import type { Routine, RoutineRun } from "@openducktor/contracts";
import { Result } from "effect";
import type { SavedRoutine, SavedRoutineRun } from "../../domain/routines/routine";
import { passedDueTimes, readDueTimes } from "../../domain/routines/routine-decisions";

const iso = (instant: number) => new Date(instant).toISOString();
const isoOrNull = (instant: number | null) => (instant === null ? null : iso(instant));

export const routineRunView = (run: SavedRoutineRun): RoutineRun => ({
  id: run.id,
  routineId: run.routineId,
  trigger: run.trigger,
  at: iso(run.dueAt ?? run.createdAt),
  dueAt: isoOrNull(run.dueAt),
  startedAt: isoOrNull(run.startedAt),
  result: run.result,
  reason: run.reason && { code: run.reason.code, message: run.reason.message },
  session:
    run.session && run.sessionId !== null
      ? { id: run.sessionId, archived: run.session.archived }
      : null,
  blockingSession: run.blockingSession,
});

/** `isWaiting` tells if this host saw that the runner or the harness was not ready. */
export const routineView = (
  routine: SavedRoutine,
  lastRun: SavedRoutineRun | null,
  now: number,
  isWaiting: boolean,
) =>
  Result.gen(function* () {
    const { id, workspaceId, settings, state, cleanupFailure } = routine;
    const dueTimes = yield* readDueTimes(routine);
    const passed = yield* passedDueTimes(routine, now);
    return {
      id,
      workspaceId,
      settings,
      state,
      scheduleText: dueTimes.text,
      nextRunAt: isoOrNull(passed ? passed.following : routine.nextRunAt),
      waiting:
        isWaiting && passed && passed.until >= now && settings.runnerId !== null
          ? { dueAt: iso(passed.latest), until: iso(passed.until) }
          : null,
      lastRun: lastRun && routineRunView(lastRun),
      cleanupFailure,
    } satisfies Routine;
  });
