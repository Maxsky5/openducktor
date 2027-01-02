import type {
  Routine,
  RoutineChanges,
  RoutineCreateInput,
  RoutineRef,
  RoutineHistoryInput,
  RoutineRun,
  RoutineRunReason,
  RoutineSchedulePreview,
  RoutineSchedulePreviewInput,
  RoutineSetPausedInput,
  RoutineUpdateInput,
} from "@openducktor/contracts";
import { Cause, Clock, Deferred, Effect, Exit, FiberSet, Result, Scope } from "effect";
import { causeMessage, HostResourceError, HostValidationError } from "../../effect/host-errors";
import type { RoutineChange, SavedRoutine } from "../../domain/routines/routine";
import type { PeerWorkReads } from "../../ports/server-instance-port";
import { findBlockingSession } from "./routine-activity";
import { isSessionBusy } from "./routine-cleanup";
import type { RoutineError } from "./routine-error";
import { createRoutineHealth } from "./routine-health";
import {
  editRoutine,
  planFutureSchedule,
  resumeSchedule,
  stopSchedule,
} from "../../domain/routines/routine-decisions";
import {
  applyChanges,
  hasScheduleChange,
  matchesReviewed,
  runnableSettings,
} from "../../domain/routines/routine-settings";
import { routinePaused, workspaceClosed } from "../../domain/routines/routine-reasons";
import { createRoutineRunner, type RoutineRunnerDependencies } from "./routine-runner";
import { planSchedule } from "../../domain/routines/routine-schedule";
import { type RoutineValidationDependencies, validateRoutineSettings } from "./routine-validation";
import { routineRunView, routineView } from "./routine-views";

/** The longest wait between two checks, so a system sleep or a change of another host is seen. */
const CHECK_INTERVAL_MS = 30_000;

export type RoutineServiceDependencies = Omit<RoutineRunnerDependencies, "runBackground"> &
  RoutineValidationDependencies & {
    /** Reports a failure of the scheduler, or of work that no caller waits for. Null clears it. */
    reportHealth: (message: string | null) => void;
  };

const missing = (routineId: string) =>
  new HostResourceError({
    resource: routineId,
    operation: "routines.find",
    message: "This Routine no longer exists.",
  });

/** Refuses an approved change when a setting that the user saw has another value now. */
const requireReviewed = (
  { settings }: SavedRoutine,
  reviewed: SavedRoutine["settings"],
  changes?: RoutineChanges,
) =>
  matchesReviewed(settings, reviewed, changes)
    ? Effect.void
    : Effect.fail(
        new HostValidationError({
          message: `The Routine “${settings.name}” changed after the user saw this request, so nothing was saved. Read it with odt_list_routines, then ask again.`,
        }),
      );

/**
 * Owns the Routines: their settings, their schedule, and the start of their sessions. The saved
 * Routines are the only source of the schedule. Each check reads them again, so it also follows a
 * closed workspace and the changes of another host.
 */
export const createRoutineService = (deps: RoutineServiceDependencies) => {
  const { store } = deps;
  const scope = Scope.makeUnsafe();
  const health = createRoutineHealth(deps.reportHealth);
  let run: ((effect: Effect.Effect<void, RoutineError>, check?: string) => void) | null = null;
  let wakeUp = Deferred.makeUnsafe<void>();
  const wake = () => Deferred.doneUnsafe(wakeUp, Effect.void);
  const runner = createRoutineRunner({
    ...deps,
    runBackground: (work) => run?.(work),
  });

  const requireOpen = (ref: RoutineRef) =>
    store
      .find(ref)
      .pipe(
        Effect.flatMap((routine) =>
          routine?.workspaceOpen ? Effect.succeed(routine) : Effect.fail(missing(ref.routineId)),
        ),
      );

  const viewOf = (routine: SavedRoutine) =>
    Effect.gen(function* () {
      const ref = { workspaceId: routine.workspaceId, routineId: routine.id };
      const [lastRun] = yield* store.listRuns(ref, 1);
      return yield* Effect.fromResult(
        routineView(
          routine,
          lastRun ?? null,
          yield* Clock.currentTimeMillis,
          runner.isWaiting(routine.id),
        ),
      );
    });

  /** Settings that a run can use, after the check that the page and the agents share. */
  const validate = (workspaceId: string, settings: SavedRoutine["settings"]) =>
    Effect.gen(function* () {
      const runnable = runnableSettings(settings);
      if (!runnable)
        return yield* new HostValidationError({
          field: "runnerId",
          message: "Select a runner for this Routine.",
        });
      yield* validateRoutineSettings(deps, workspaceId, runnable);
    });

  /** Saves a change of the user, and lets the scheduler follow it at once. */
  const commit = (
    ref: RoutineRef,
    decide: (
      routine: SavedRoutine,
      now: number,
    ) => Effect.Effect<RoutineChange | null, RoutineError>,
  ) =>
    Effect.gen(function* () {
      const changed = yield* runner.change(ref, (routine, now) =>
        routine.workspaceOpen ? decide(routine, now) : Effect.fail(missing(ref.routineId)),
      );
      wake();
      return yield* viewOf(changed ?? (yield* requireOpen(ref)));
    });

  const stop =
    (
      state: "active" | "paused",
      reason: RoutineRunReason,
      applies: (routine: SavedRoutine) => boolean,
    ) =>
    (routine: SavedRoutine, now: number) =>
      applies(routine)
        ? Effect.fromResult(
            stopSchedule(routine, now, state, reason, runner.missedReason(routine.id)),
          )
        : Effect.succeed(null);

  const followClosedWorkspace = (ref: RoutineRef) =>
    runner.change(
      ref,
      stop(
        "active",
        workspaceClosed,
        ({ workspaceOpen, nextRunAt }) => !workspaceOpen && nextRunAt !== null,
      ),
    );

  /** A one-time Routine whose date passed during the close has no due time, so it is paused. */
  const followReopenedWorkspace = (ref: RoutineRef) =>
    runner.change(ref, (routine, now) =>
      !routine.workspaceOpen || routine.state !== "active" || routine.nextRunAt !== null
        ? Effect.succeed(null)
        : Effect.fromResult(resumeSchedule(routine, now)).pipe(
            Effect.catchTag("HostValidationError", () =>
              Effect.succeed<RoutineChange>({ routine: { state: "paused" } }),
            ),
          ),
    );

  /** One pass over the saved Routines. Returns the earliest due time after it, or null. */
  const check = Effect.gen(function* () {
    const now = yield* Clock.currentTimeMillis;
    const checks = new Set<string>();
    const runCheck = (key: string, work: Effect.Effect<boolean, RoutineError>) => {
      checks.add(key);
      run?.(
        Effect.map(work, (isDone) => {
          if (isDone) health.succeeded(key);
        }),
        key,
      );
    };
    const starting = new Set((yield* store.listStarting()).map(({ routineId }) => routineId));
    let earliest: number | null = null;
    for (const routine of yield* store.listAll()) {
      const ref = { workspaceId: routine.workspaceId, routineId: routine.id };
      if (starting.has(routine.id)) runCheck(`starting:${routine.id}`, runner.settleStopped(ref));
      if (routine.state !== "active") continue;
      let { nextRunAt } = routine;
      if (!routine.workspaceOpen) {
        if (nextRunAt !== null) yield* followClosedWorkspace(ref);
        continue;
      }
      if (nextRunAt === null) nextRunAt = (yield* followReopenedWorkspace(ref))?.nextRunAt ?? null;
      if (nextRunAt === null) continue;
      if (nextRunAt <= now) runCheck(`due:${routine.id}`, runner.checkDue(routine));
      else if (earliest === null || nextRunAt < earliest) earliest = nextRunAt;
    }
    health.passed(checks);
    return earliest;
  });

  const scheduler = Effect.gen(function* () {
    for (;;) {
      const signal = wakeUp;
      const earliest = yield* check.pipe(
        Effect.catchCause((cause) =>
          Cause.hasInterruptsOnly(cause)
            ? Effect.interrupt
            : Effect.sync(() => {
                health.failed(`The Routines could not run. ${causeMessage(cause)}`);
                return null;
              }),
        ),
      );
      const now = yield* Clock.currentTimeMillis;
      const delay =
        earliest === null ? CHECK_INTERVAL_MS : Math.min(earliest - now, CHECK_INTERVAL_MS);
      yield* Effect.raceFirst(Effect.sleep(Math.max(delay, 0)), Deferred.await(signal));
      if (Deferred.isDoneUnsafe(signal)) wakeUp = Deferred.makeUnsafe<void>();
    }
  });

  return {
    /** Starts the scheduler. Its first check settles the runs that an earlier host left. */
    initialize: (): Effect.Effect<void> =>
      Effect.gen(function* () {
        const fibers = yield* Scope.provide(FiberSet.make<void, never>(), scope);
        const fork = yield* FiberSet.runtime(fibers)();
        run = (effect, check) => {
          fork(
            effect.pipe(
              Effect.catchCause((cause) =>
                Cause.hasInterruptsOnly(cause)
                  ? Effect.void
                  : Effect.sync(() =>
                      health.failed(`A Routine could not run. ${causeMessage(cause)}`, check),
                    ),
              ),
            ),
          );
        };
        run(scheduler);
      }),
    /** Stops the scheduler. A run that still starts stays `starting`, and the next start settles it. */
    dispose: (): Effect.Effect<void> =>
      Effect.suspend(() => {
        run = null;
        return Scope.close(scope, Exit.void);
      }),
    /** The sessions that only this host sees. The other local hosts ask for them. */
    localWork: {
      findBlockingSession: (ref) => findBlockingSession(deps, ref),
      isSessionBusy: (ref) => isSessionBusy(deps, ref),
    } satisfies PeerWorkReads<RoutineError>,
    /** The open workspaces changed, so Routines start or stop their schedules. */
    workspacesChanged: wake,
    /** A runner or a harness changed. Only a waiting run can start earlier from it. */
    readinessChanged: () => {
      if (runner.hasWaiting()) wake();
    },

    /** Tells the clients about the Routines that lost their runner. The removal paused them. */
    acceptRunnerRemoval: () =>
      run?.(
        store.listAll().pipe(
          Effect.map((routines) => {
            for (const { id, workspaceId, settings } of routines)
              if (settings.runnerId === null) deps.publish({ workspaceId, routineId: id });
          }),
        ),
      ),

    /** The Routines of all open workspaces. */
    list: (): Effect.Effect<Routine[], RoutineError> =>
      Effect.gen(function* () {
        const [routines, lastRuns] = yield* Effect.all([store.listAll(), store.listLastRuns()]);
        const now = yield* Clock.currentTimeMillis;
        return yield* Effect.forEach(
          routines.filter(({ workspaceOpen }) => workspaceOpen),
          (routine) =>
            Effect.fromResult(
              routineView(
                routine,
                lastRuns.get(routine.id) ?? null,
                now,
                runner.isWaiting(routine.id),
              ),
            ),
        );
      }),
    find: (ref: RoutineRef) => requireOpen(ref).pipe(Effect.flatMap(viewOf)),
    listRuns: (ref: RoutineRef): Effect.Effect<RoutineRun[], RoutineError> =>
      requireOpen(ref).pipe(
        Effect.andThen(store.listRuns(ref)),
        Effect.map((runs) => runs.map(routineRunView)),
      ),
    /** The newest runs of every Routine, of one workspace or of all open ones. */
    listHistory: ({
      workspaceId,
    }: RoutineHistoryInput): Effect.Effect<RoutineRun[], RoutineError> =>
      Effect.map(store.listHistory(workspaceId), (runs) => runs.map(routineRunView)),
    previewSchedule: ({
      schedule,
    }: RoutineSchedulePreviewInput): Effect.Effect<RoutineSchedulePreview> =>
      Effect.map(Clock.currentTimeMillis, (now) => {
        const planned = planSchedule(schedule, now);
        return Result.isSuccess(planned)
          ? {
              status: "valid",
              text: planned.success.dueTimes.text,
              nextRunAt: new Date(planned.success.nextRunAt).toISOString(),
            }
          : { status: "invalid", ...planned.failure };
      }),
    /** Checks a new Routine without saving it. */
    validateNew: ({ workspaceId, settings }: RoutineCreateInput) =>
      Effect.gen(function* () {
        const planned = yield* Effect.fromResult(
          planFutureSchedule(settings.schedule, yield* Clock.currentTimeMillis),
        );
        yield* validate(workspaceId, settings);
        return planned;
      }),
    /** Creates an active Routine. A repeated call with the same `id` returns the saved one. */
    create(
      { workspaceId, settings }: RoutineCreateInput,
      id: string = crypto.randomUUID(),
    ): Effect.Effect<Routine, RoutineError> {
      return Effect.gen({ self: this }, function* () {
        const known = yield* store.find({ workspaceId, routineId: id });
        if (known) return yield* viewOf(known);
        const { nextRunAt } = yield* this.validateNew({ workspaceId, settings });
        const routine = yield* store.create(
          { id, workspaceId, settings, state: "active", nextRunAt },
          yield* Clock.currentTimeMillis,
        );
        deps.publish({ workspaceId, routineId: id });
        wake();
        return yield* viewOf(routine);
      });
    },
    /** Checks an edit without saving it. Returns the settings after the edit. */
    validateUpdate: (ref: RoutineRef, changes: RoutineChanges) =>
      Effect.gen(function* () {
        const routine = yield* requireOpen(ref);
        const settings = applyChanges(routine.settings, changes);
        if (hasScheduleChange(routine, changes))
          yield* Effect.fromResult(
            planFutureSchedule(settings.schedule, yield* Clock.currentTimeMillis),
          );
        yield* validate(ref.workspaceId, settings);
        return settings;
      }),
    /** `reviewed` has the settings that the user saw before the approval of a request of an agent. */
    update(
      { changes, ...ref }: RoutineUpdateInput,
      reviewed?: SavedRoutine["settings"],
    ): Effect.Effect<Routine, RoutineError> {
      return this.validateUpdate(ref, changes).pipe(
        Effect.andThen(
          commit(ref, (routine, now) =>
            Effect.gen(function* () {
              if (reviewed) yield* requireReviewed(routine, reviewed, changes);
              return yield* Effect.fromResult(
                editRoutine(routine, changes, now, runner.missedReason(routine.id)),
              );
            }),
          ),
        ),
      );
    },
    /** Checks a resume without saving it. Returns the next due time. */
    validateResume: (ref: RoutineRef) =>
      Effect.gen(function* () {
        const routine = yield* requireOpen(ref);
        const { nextRunAt } = (yield* Effect.fromResult(
          resumeSchedule(routine, yield* Clock.currentTimeMillis),
        )).routine;
        yield* validate(ref.workspaceId, routine.settings);
        return nextRunAt;
      }),
    setPaused(
      { paused, ...ref }: RoutineSetPausedInput,
      reviewed?: SavedRoutine["settings"],
    ): Effect.Effect<Routine, RoutineError> {
      if (paused)
        return commit(
          ref,
          stop("paused", routinePaused, ({ state }) => state === "active"),
        );
      const resume = commit(ref, (routine, now) =>
        Effect.gen(function* () {
          if (reviewed) yield* requireReviewed(routine, reviewed);
          return routine.state === "active"
            ? null
            : yield* Effect.fromResult(resumeSchedule(routine, now));
        }),
      );
      return Effect.gen({ self: this }, function* () {
        if ((yield* requireOpen(ref)).state !== "active") yield* this.validateResume(ref);
        return yield* resume;
      });
    },
    /** Deletes a Routine and its history. Its sessions stay. */
    delete: (ref: RoutineRef): Effect.Effect<void, RoutineError> =>
      Effect.gen(function* () {
        if (!(yield* store.delete(ref))) return yield* missing(ref.routineId);
        runner.forget(ref.routineId);
        deps.publish(ref);
      }),
    /** Starts a run now. It returns when the run is saved, and the session then starts. */
    runNow: (ref: RoutineRef): Effect.Effect<RoutineRun, RoutineError> =>
      Effect.gen(function* () {
        yield* requireOpen(ref);
        const claimed = Deferred.makeUnsafe<string, RoutineError>();
        let isClaimed = false;
        if (!run)
          return yield* new HostValidationError({
            message: "OpenDucktor is not ready to run Routines. Try again in a moment.",
          });
        run(
          runner
            .runNow(ref, (runId) => {
              isClaimed = true;
              return Deferred.succeed(claimed, runId).pipe(Effect.asVoid);
            })
            .pipe(
              Effect.onExit((exit) =>
                Exit.isFailure(exit) ? Deferred.failCause(claimed, exit.cause) : Effect.void,
              ),
              // A failure before the claim belongs to the caller. A later one has its own report.
              Effect.catch((error) => (isClaimed ? Effect.fail(error) : Effect.void)),
            ),
        );
        const runId = yield* Deferred.await(claimed);
        const saved = (yield* store.listRuns(ref)).find(({ id }) => id === runId);
        if (!saved) return yield* missing(ref.routineId);
        return routineRunView(saved);
      }),
  };
};
export type RoutineService = ReturnType<typeof createRoutineService>;
