import type { RoutineRef, RoutineRunReason, RoutineSettings } from "@openducktor/contracts";
import { Cause, Clock, Effect, type Scope } from "effect";
import { causeMessage, HostValidationError } from "../../effect/host-errors";
import type { TryGuard } from "../../ports/operation-guard-port";
import type { RoutineChange, SavedRoutine } from "../../domain/routines/routine";
import type { RoutineStorePort } from "../../ports/routine-store-port";
import type { ServerInstancePort } from "../../ports/server-instance-port";
import type { RoutineError } from "./routine-error";
import {
  findBlockingSession,
  type NotReady,
  readNotReady,
  type RoutineActivityDependencies,
} from "./routine-activity";
import { cleanUpRoutineSessions, type RoutineCleanupDependencies } from "./routine-cleanup";
import {
  claimDueTime,
  type DueOutcome,
  expireDueTimes,
  type MissedReason,
  type PassedDueTimes,
  passedDueTimes,
  startingRun,
} from "../../domain/routines/routine-decisions";
import { runnableSettings } from "../../domain/routines/routine-settings";
import { launchRoutineRun, type RoutineLaunchDependencies } from "./routine-launch";
import {
  checkFailed,
  hostStopped,
  hostUnavailable,
  previousRunActive,
  previousRunStarting,
} from "../../domain/routines/routine-reasons";

/** A missed or failed run, for the **Routine missed or failed** notification. */
export type RoutineProblem = {
  routineId: string;
  routineName: string;
  runId: string;
  reason: RoutineRunReason;
  /** The session of the run, when it exists. */
  sessionId: string | null;
};

export type RoutineRunnerDependencies = RoutineActivityDependencies &
  RoutineCleanupDependencies &
  RoutineLaunchDependencies & {
    store: RoutineStorePort;
    tryGuard: TryGuard;
    /** The sessions of the other local hosts, which only they see. */
    peerWork: ServerInstancePort["work"];
    notifyProblem: (workspaceId: string, problem: RoutineProblem) => void;
    /** The Routine notification replaces the session error of a failed launch. */
    ignoreLaunchFailure: (session: { workspaceId: string; sessionId: string }) => void;
    /** Runs work that the service owns, and reports its failure. */
    runBackground: (work: Effect.Effect<void, RoutineError>) => void;
  };

/** A due time that did not start: a part is not ready, or the check of its start failed. */
type HeldDueTime = {
  dueAt: number;
  part: NotReady["part"] | "check";
  /** Why the run is missed when its limit passes. */
  missed: RoutineRunReason;
};

const refOf = ({ id, workspaceId }: Pick<SavedRoutine, "id" | "workspaceId">): RoutineRef => ({
  workspaceId,
  routineId: id,
});

/**
 * Gives each due time of a Routine its one result, and starts its sessions. One process guard for
 * each Routine covers the checks, the claim, and the launch, also across hosts that share the data.
 * The claim is saved before the launch, so a due time never starts twice.
 */
export const createRoutineRunner = (deps: RoutineRunnerDependencies) => {
  const { store } = deps;
  /** Why the latest due time of each Routine did not start yet, as this host saw it. */
  const held = new Map<string, HeldDueTime>();
  /** Saves what a check saw. A runner that was offline stays the reason after it came back. */
  const hold = (ref: RoutineRef, seen: HeldDueTime) => {
    const known = held.get(ref.routineId);
    const isSameDueTime = known?.dueAt === seen.dueAt;
    if (isSameDueTime && known.part === "runner") return;
    held.set(ref.routineId, seen);
    if (!isSameDueTime || known.part !== seen.part) deps.publish(ref);
  };

  const missedReason =
    (routineId: string): MissedReason =>
    (dueAt) => {
      const seen = held.get(routineId);
      return seen?.dueAt === dueAt ? seen.missed : hostUnavailable;
    };

  const notifyProblems = (
    routine: SavedRoutine,
    runIds: readonly string[],
  ): Effect.Effect<void, RoutineError> =>
    Effect.gen(function* () {
      if (runIds.length === 0) return;
      // The saved runs tell what is new, so a host restart repeats no notification.
      for (const run of yield* store.listNewProblems(routine.id, runIds)) {
        if (!run.reason) continue;
        deps.notifyProblem(routine.workspaceId, {
          routineId: routine.id,
          routineName: routine.settings.name,
          runId: run.id,
          reason: run.reason,
          sessionId: run.session ? run.sessionId : null,
        });
      }
    });

  /** Names a session of an earlier run that still works or waits on any local host. */
  const findBlocking = (ref: RoutineRef) =>
    Effect.gen(function* () {
      const blocking =
        (yield* findBlockingSession(deps, ref)) ?? (yield* deps.peerWork.findBlockingSession(ref));
      return blocking && previousRunActive(blocking.sessionId, blocking.title);
    });

  /** Saves a change of the schedule, and reports its missed runs. Null: nothing changed. */
  const change = <E>(
    ref: RoutineRef,
    decide: (routine: SavedRoutine, now: number) => Effect.Effect<RoutineChange | null, E>,
  ): Effect.Effect<SavedRoutine | null, E | RoutineError> =>
    Effect.gen(function* () {
      const now = yield* Clock.currentTimeMillis;
      // Another host can hold the database, so the decision reads the time in its transaction.
      const { routine, change: saved } = yield* store.change(ref, now, (current) =>
        Effect.flatMap(Clock.currentTimeMillis, (at) => decide(current, at)),
      );
      if (!saved) return null;
      const seen = held.get(routine.id);
      if (seen && routine.nextRunAt !== seen.dueAt) held.delete(routine.id);
      deps.publish(ref);
      yield* notifyProblems(
        routine,
        (saved.runs ?? []).filter(({ result }) => result === "missed").map(({ id }) => id),
      );
      return routine;
    });

  /** Settles each run that a stopped host left. The caller holds the guard of the Routine. */
  const settleStoppedRuns = (ref: RoutineRef) =>
    Effect.gen(function* () {
      for (const run of yield* store.listStarting(ref.routineId))
        yield* settle(ref, run.id, { result: "failed", reason: hostStopped });
    });

  const settle = (
    ref: RoutineRef,
    runId: string,
    outcome: Parameters<RoutineStorePort["settleRun"]>[1],
  ): Effect.Effect<boolean, RoutineError> =>
    Effect.gen(function* () {
      if (!(yield* store.settleRun(runId, outcome))) return false;
      deps.publish(ref);
      if (outcome.result !== "failed") return true;
      const routine = yield* store.find(ref);
      if (routine) yield* notifyProblems(routine, [runId]);
      return true;
    });

  /** Runs work with the guard of a Routine. Another holder gives `busy`. */
  const withGuard = <A, E, B, F>(
    { routineId }: RoutineRef,
    work: Effect.Effect<A, E, Scope.Scope>,
    busy: Effect.Effect<B, F>,
  ) =>
    Effect.scoped(
      Effect.gen(function* () {
        return (yield* deps.tryGuard(["routine", routineId])) ? yield* work : yield* busy;
      }),
    );

  /** Launches a claimed run and saves its result. A shutdown leaves the run `starting`. */
  const launch = (
    routine: SavedRoutine,
    run: { runId: string; sessionId: string; settings: RoutineSettings },
  ): Effect.Effect<void, RoutineError> =>
    Effect.gen(function* () {
      const { workspaceId } = routine;
      const ref = refOf(routine);
      deps.ignoreLaunchFailure({ workspaceId, sessionId: run.sessionId });
      const isStarted = yield* Effect.uninterruptibleMask((restore) =>
        restore(launchRoutineRun(deps, { workspaceId, ...run })).pipe(
          Effect.flatMap((outcome) =>
            settle(ref, run.runId, outcome).pipe(
              // The user can delete the Routine during the launch. Its sessions then stay.
              Effect.map((isSaved) => isSaved && outcome.result === "started"),
            ),
          ),
        ),
      );
      if (!isStarted) return;
      const { sessionsToKeep } = run.settings;
      if (sessionsToKeep === null) return;
      // The cleanup runs apart, so it cannot change the result of the run or hold its guard.
      deps.runBackground(cleanUpRoutineSessions(deps, ref, sessionsToKeep));
    });

  const newRun = () => ({ runId: crypto.randomUUID(), sessionId: crypto.randomUUID() });

  const isSameDue = (current: SavedRoutine, seen: SavedRoutine) =>
    current.workspaceOpen &&
    current.state === "active" &&
    current.nextRunAt === seen.nextRunAt &&
    current.settings.runnerId === seen.settings.runnerId;

  /** Changes a Routine whose due time passed, unless it changed since `seen`. */
  const changePassed = (
    seen: SavedRoutine,
    decide: (passed: PassedDueTimes, now: number, missed: MissedReason) => RoutineChange | null,
  ) =>
    change(refOf(seen), (current, now) =>
      Effect.gen(function* () {
        if (!isSameDue(current, seen)) return null;
        const passed = yield* Effect.fromResult(passedDueTimes(current, now));
        return passed && decide(passed, now, missedReason(current.id));
      }),
    );

  /**
   * Saves the result of the latest due time, unless the Routine changed since `seen`. The checks
   * before it can take time, so a due time whose limit passed is missed. Returns the Routine when
   * the due time got `outcome`, or null.
   */
  const claim = (seen: SavedRoutine, outcome: DueOutcome) =>
    Effect.gen(function* () {
      let isClaimed = false;
      const routine = yield* changePassed(seen, (passed, now, missed) => {
        isClaimed = now <= passed.until;
        return isClaimed
          ? claimDueTime(passed, now, outcome, missed)
          : expireDueTimes(passed, now, missed);
      });
      return isClaimed ? routine : null;
    });

  /** Decides a due time in its limit. Returns the claimed run to launch, or null. */
  const decideStart = (routine: SavedRoutine, dueAt: number, settings: RoutineSettings) =>
    Effect.gen(function* () {
      const ref = refOf(routine);
      const notReady = yield* readNotReady(deps, settings);
      if (notReady) {
        hold(ref, { dueAt, part: notReady.part, missed: notReady.missed });
        return null;
      }
      const blocking = yield* findBlocking(ref);
      if (blocking) {
        yield* claim(routine, { result: "skipped", reason: blocking });
        return null;
      }
      const run = newRun();
      const claimed = yield* claim(routine, { result: "starting", ...run });
      const claimedSettings = claimed && runnableSettings(claimed.settings);
      return claimed && claimedSettings
        ? { routine: claimed, run: { ...run, settings: claimedSettings } }
        : null;
    });

  const checkDueTime = (seen: SavedRoutine): Effect.Effect<void, RoutineError> =>
    Effect.gen(function* () {
      const ref = refOf(seen);
      yield* settleStoppedRuns(ref);
      const expired = yield* changePassed(seen, expireDueTimes);
      const routine = expired ?? seen;
      const dueAt = routine.nextRunAt;
      if (dueAt === null || dueAt > (yield* Clock.currentTimeMillis)) return;
      const settings = runnableSettings(routine.settings);
      if (!settings) return;
      const start = yield* decideStart(routine, dueAt, settings).pipe(
        Effect.tapCause((cause) =>
          Effect.sync(() => {
            if (!Cause.hasInterruptsOnly(cause))
              hold(ref, { dueAt, part: "check", missed: checkFailed(causeMessage(cause)) });
          }),
        ),
      );
      if (start) yield* launch(start.routine, start.run);
    });

  /** Skips a due time while an earlier run still starts. Another check in progress decides itself. */
  const skipWhileStarting = (seen: SavedRoutine) =>
    Effect.gen(function* () {
      const [starting] = yield* store.listStarting(seen.id);
      if (starting)
        yield* claim(seen, {
          result: "skipped",
          reason: previousRunStarting(starting.sessionId),
        });
    });

  return {
    change,
    missedReason,
    /** The due time that waits for its runner or harness on this host. */
    isWaiting: (routineId: string): boolean => {
      const part = held.get(routineId)?.part;
      return part === "runner" || part === "harness";
    },
    hasWaiting: (): boolean => held.size > 0,
    forget: (routineId: string) => {
      held.delete(routineId);
    },
    /**
     * Decides the passed due times of an active Routine. Returns false when another check of this
     * Routine still runs.
     */
    checkDue: (routine: SavedRoutine): Effect.Effect<boolean, RoutineError> =>
      withGuard(
        refOf(routine),
        checkDueTime(routine).pipe(Effect.as(true)),
        skipWhileStarting(routine).pipe(Effect.as(false)),
      ),
    /** Settles a run that is still `starting`. Returns false when a host still works on it. */
    settleStopped: (ref: RoutineRef): Effect.Effect<boolean, RoutineError> =>
      withGuard(ref, settleStoppedRuns(ref).pipe(Effect.as(true)), Effect.succeed(false)),
    /**
     * Starts a run at once, apart from the schedule. `onClaimed` gets the saved run before its
     * session starts. When the run cannot start, it fails with the reason and saves no run.
     */
    runNow: (
      ref: RoutineRef,
      onClaimed: (runId: string) => Effect.Effect<void>,
    ): Effect.Effect<void, RoutineError> =>
      withGuard(
        ref,
        Effect.gen(function* () {
          yield* settleStoppedRuns(ref);
          const routine = yield* store.find(ref);
          const settings = routine && runnableSettings(routine.settings);
          if (!routine || !settings)
            return yield* new HostValidationError({
              field: "runnerId",
              message: "Select a runner for this Routine, then run it.",
            });
          const notReady = yield* readNotReady(deps, settings);
          if (notReady)
            return yield* new HostValidationError({
              field: "runnerId",
              message:
                notReady.part === "runner"
                  ? `The runner ${notReady.name} is offline. Start OpenDucktor on that computer, or select another runner.`
                  : `${notReady.name} is still starting. Try again in a moment.`,
            });
          const blocking = yield* findBlocking(ref);
          if (blocking) return yield* new HostValidationError({ message: blocking.message });
          const run = newRun();
          const claimed = yield* change(ref, (current, now) =>
            Effect.succeed(
              current.workspaceOpen && current.settings.runnerId === settings.runnerId
                ? { runs: [startingRun(run, "manual", null, now)] }
                : null,
            ),
          );
          const claimedSettings = claimed && runnableSettings(claimed.settings);
          if (!claimed || !claimedSettings)
            return yield* new HostValidationError({
              message: "The Routine changed before the run started. Try again.",
            });
          yield* onClaimed(run.runId);
          yield* launch(claimed, { ...run, settings: claimedSettings });
        }),
        Effect.fail(
          new HostValidationError({
            message: "An earlier run of this Routine is still starting. Wait for its session.",
          }),
        ),
      ),
  };
};
