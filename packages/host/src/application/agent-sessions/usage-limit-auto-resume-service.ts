import {
  resolveRuntimeProfileId,
  type AgentSessionAuthorizedRoot,
  type AgentSessionControlSummary,
  type AgentSessionLiveEnvelope,
  type AgentSessionLiveRef,
  type AgentSessionResumeIntent,
  type AgentSessionUsageLimitAutoResumeCancelInput,
  type RuntimeKind,
  type RuntimeProfileId,
  type WorkflowFailure,
  type RunnerWorkspaceRef,
} from "@openducktor/contracts";
import { agentSessionRefKey, type UsageLimitRecovery } from "@openducktor/core";
import { Cause, Clock, Deferred, Effect, Exit, type Fiber, FiberSet, Scope } from "effect";
import {
  causeChainMessage,
  causeMessage,
  errorMessage,
  type HostError,
  HostOperationError,
  type HostOperationErrorAggregate,
  HostValidationError,
} from "../../effect/host-errors";
import { createSerialLane } from "../../effect/serial-gate";
import type {
  AgentRuntimeQueryAdapterPort,
  ReadLatestUsageLimitStop,
} from "../../ports/agent-runtime-query-port";
import type { RuntimeQueryError } from "../../ports/runtime-query-error";
import type { AgentSessionLiveAdapterPort } from "../../ports/agent-session-live-adapter-port";
import { SessionOperationError } from "../../ports/session-operation-error";
import { toLiveSessionRef } from "./live-session-ref";
import { runnerWorkspaceScopeOf } from "./runner-workspace-scope";
import type { AgentSessionLiveStateService } from "./agent-session-live-state-service";
import { hasBlockingInput, hasForegroundTurn } from "./session-foreground-readiness";
import { resolveOwnedSessionRoot } from "./session-owner-resolution";
import {
  createUsageLimitStops,
  supportsUsageLimitAutoResume,
  type TrackedUsageLimitStop,
} from "./usage-limit-stops";

/** The longest wait between two clock reads, so a computer that wakes resumes within a minute. */
const MAX_WAIT_MS = 60_000;
/** The history reads that a rebuild runs at once. */
const REBUILD_CONCURRENCY = 4;

type RegisteredAdapter = {
  readonly binding: Pick<AgentSessionLiveAdapterPort["binding"], "runtimeKind"> & {
    readonly runtimeProfileId?: RuntimeProfileId | undefined;
  };
  readonly queries: Pick<AgentRuntimeQueryAdapterPort, "createUsageLimitStopReader">;
};

export type UsageLimitAutoResumeServiceDependencies = {
  live: Pick<AgentSessionLiveStateService, "publishUsageLimitAutoResume" | "read">;
  /** The resume of the Resume button. */
  resume: (input: AgentSessionResumeIntent) => Effect.Effect<AgentSessionControlSummary, HostError>;
  /** The saved session roots of an open workspace checkout. */
  readRoots: (scope: RunnerWorkspaceRef) => Effect.Effect<AgentSessionAuthorizedRoot[], HostError>;
  /** The workspace checkouts of the open workspaces. */
  listWorkspaceScopes: () => Effect.Effect<readonly RunnerWorkspaceRef[], HostError>;
  /** Asks the runtime of the session, just before the resume, if the account works again. */
  readUsageLimitRecovery: (
    ref: AgentSessionLiveRef,
  ) => Effect.Effect<UsageLimitRecovery, HostError | RuntimeQueryError>;
  /** Reads the saved setting of the auto-resume after a usage limit. */
  readEnabled: () => Effect.Effect<boolean, HostError>;
  /** Host failures. The shells stop the host on them. */
  onBackgroundFailure: (failure: HostOperationErrorAggregate) => Effect.Effect<void>;
  /**
   * Logs a failed history read of one session. A runtime can refuse the read, for example Codex
   * without a ChatGPT sign-in, so the other sessions still rebuild and the host keeps running.
   */
  logReadFailure: (message: string) => Effect.Effect<void, HostError>;
};

const failureOf = (cause: unknown): WorkflowFailure =>
  cause instanceof SessionOperationError && cause.observation.failure
    ? cause.observation.failure
    : {
        stage: "continue",
        code: cause instanceof Error ? cause.name : "operation_failed",
        message: errorMessage(cause),
        nextAction: "Review the reported failure, then select Resume.",
      };

/**
 * Resumes a session that stopped on a usage limit after the reported reset. It learns stops from
 * the live stream and, after a host start, from runtime history. `usage-limit-stops.ts` owns the
 * rules. This service runs the reads, the schedule, the resume, and the publication. All state
 * stays in memory, so a host restart loses cancels and attempts.
 */
export const createUsageLimitAutoResumeService = (
  deps: UsageLimitAutoResumeServiceDependencies,
) => {
  let phase: "pending" | "ready" | "stopped" = "pending";
  const publications = createSerialLane();
  const scope = Scope.makeUnsafe();
  const fibers = Effect.runSync(Scope.provide(FiberSet.make<void>(), scope));
  let wakeUp = Deferred.makeUnsafe<void>();
  // Background work runs with the services of `initialize`, such as its clock.
  let runFork: <A, E>(effect: Effect.Effect<A, E>) => Fiber.Fiber<A, E> = Effect.runFork;

  const report = (operation: string, cause: unknown) =>
    deps.onBackgroundFailure(
      new HostOperationError({
        operation: `usage-limit-auto-resume.${operation}`,
        message: `Auto-resume after a usage limit failed: ${errorMessage(cause)}`,
        cause,
      }),
    );

  const runBackground = (operation: string, work: Effect.Effect<void, HostError>): void => {
    if (phase === "stopped") return;
    runFork(
      FiberSet.run(
        fibers,
        work.pipe(
          Effect.catchCause((cause) =>
            Cause.hasInterruptsOnly(cause) ? Effect.void : report(operation, causeMessage(cause)),
          ),
        ),
      ),
    );
  };

  /**
   * Wakes the scheduler and publishes the current entry of a session. The live owner skips an
   * entry that did not change. The live observer applies the rules inside the live coordinator
   * lane, so the publication runs later, in order.
   */
  const changed = (ref: AgentSessionLiveRef): void => {
    Deferred.doneUnsafe(wakeUp, Exit.void);
    runBackground(
      "publish",
      publications.run(
        Effect.suspend(() => deps.live.publishUsageLimitAutoResume(ref, stops.entry(ref))),
      ),
    );
  };
  const stops = createUsageLimitStops(changed);
  /** The history reads that still run, by runtime kind. Each one can plan more stops. */
  const rebuilding = new Map<RuntimeKind, Set<Deferred.Deferred<void>>>();

  const findRoot = (ref: AgentSessionLiveRef) => {
    const key = agentSessionRefKey(ref);
    return deps
      .readRoots(runnerWorkspaceScopeOf(ref))
      .pipe(Effect.map((roots) => roots.find((root) => agentSessionRefKey(root) === key) ?? null));
  };

  /** A stop is planned only for a root of an open workspace. */
  const plan = (stop: TrackedUsageLimitStop | null): void => {
    if (stop)
      runBackground(
        "plan",
        findRoot(stop.ref).pipe(Effect.map((root) => stops.planned(stop, root !== null))),
      );
  };

  /** Resumes one due stop, after the checks that can change while it waits. */
  const attempt = (stop: TrackedUsageLimitStop): Effect.Effect<void> =>
    Effect.gen(function* () {
      const root = yield* findRoot(stop.ref);
      if (!stops.isDue(stop)) return;
      // An archived session, a closed or reset task, and a closed workspace have no root.
      if (!root) {
        stops.cancel(stop.ref, stop.stopId);
        return;
      }
      const live = yield* deps.live.read(stop.ref);
      if (!stops.isDue(stop)) return;
      if (live.type === "live" && hasBlockingInput(live.session)) {
        stops.startResume(stop, { kind: "blocked_on_input" });
        return;
      }
      if (live.type === "live" && hasForegroundTurn(live.session)) {
        stops.startResume(stop, { kind: "active_turn" });
        return;
      }
      const recovery = yield* deps.readUsageLimitRecovery(stop.ref);
      const started = stops.startResume(stop, {
        kind: "ready",
        now: yield* Clock.currentTimeMillis,
        recovery,
      });
      if (!started) return;
      const result = yield* Effect.result(
        deps.resume({
          ...stop.ref,
          sessionScope: root.sessionScope,
          resumeMode: "continue_interrupted_turn",
        }),
      );
      stops.finishResume(stop, result._tag === "Success" ? null : failureOf(result.failure));
    }).pipe(Effect.catch((cause) => Effect.sync(() => stops.finishResume(stop, failureOf(cause)))));

  /** Waits for the earliest due stop. It reads the clock at least once a minute. */
  const scheduler: Effect.Effect<void> = Effect.gen(function* () {
    for (;;) {
      const signal = wakeUp;
      const now = yield* Clock.currentTimeMillis;
      const { due, nextDueAt } = stops.takeDue(now);
      for (const stop of due) runBackground("resume", attempt(stop));
      yield* nextDueAt === undefined
        ? Deferred.await(signal)
        : Effect.raceFirst(
            Deferred.await(signal),
            Effect.sleep(Math.min(nextDueAt - now, MAX_WAIT_MS)),
          );
      if (Deferred.isDoneUnsafe(signal)) wakeUp = Deferred.makeUnsafe<void>();
    }
  });

  /** Reads the history of one root. The rebuild listed the root, so its stop needs no root check. */
  const restore = (
    readStop: ReadLatestUsageLimitStop,
    root: AgentSessionAuthorizedRoot,
  ): Effect.Effect<void, HostError> =>
    Effect.gen(function* () {
      const ref = toLiveSessionRef(root);
      if (stops.hasStop(ref)) return;
      const pending = stops.beginRestore(ref);
      yield* Effect.gen(function* () {
        const read = yield* Effect.result(readStop(root));
        if (read._tag === "Failure")
          return yield* deps.logReadFailure(
            `Auto-resume cannot read the usage limit of session '${root.externalSessionId}': ${causeChainMessage(read.failure)}`,
          );
        const now = yield* Clock.currentTimeMillis;
        const stop = pending.restore(read.success, now);
        if (stop) stops.planned(stop, true);
      }).pipe(Effect.ensuring(Effect.sync(pending.release)));
    });

  /** Plans the stops that runtime history reports for the roots of one runtime. */
  const rebuild = (adapter: RegisteredAdapter): Effect.Effect<void, HostError> =>
    Effect.gen(function* () {
      const roots = yield* Effect.forEach(yield* deps.listWorkspaceScopes(), deps.readRoots, {
        concurrency: REBUILD_CONCURRENCY,
      });
      const adapterProfileId = resolveRuntimeProfileId(
        adapter.binding.runtimeKind,
        adapter.binding.runtimeProfileId,
      );
      const readStop = adapter.queries.createUsageLimitStopReader();
      yield* Effect.forEach(
        roots.flat().filter(
          (root) =>
            // Restoring subagent history cannot restart delegated work.
            !root.sessionScope.subagent &&
            root.runtimeKind === adapter.binding.runtimeKind &&
            resolveRuntimeProfileId(root.runtimeKind, root.runtimeProfileId) === adapterProfileId,
        ),
        (root) => restore(readStop, root),
        { concurrency: REBUILD_CONCURRENCY, discard: true },
      );
    });

  return {
    /**
     * Tells if a resume of the session is planned. After a runtime start, it answers when the
     * history reads of that runtime kind ended, because they find the stops from before the start.
     */
    hasScheduled: (ref: AgentSessionLiveRef): Effect.Effect<boolean> =>
      Effect.forEach([...(rebuilding.get(ref.runtimeKind) ?? [])], (read) => Deferred.await(read), {
        discard: true,
      }).pipe(
        Effect.map(() => {
          const current = stops.entry(ref);
          return current !== null && current.state !== "failed";
        }),
      ),
    /** Reads the setting and starts the scheduler. */
    initialize: (): Effect.Effect<void> =>
      Effect.gen(function* () {
        if (phase !== "pending") return;
        const loaded = yield* Effect.result(deps.readEnabled());
        if (loaded._tag === "Failure") {
          yield* report("initialize", loaded.failure);
          return;
        }
        phase = "ready";
        runFork = Effect.runForkWith(yield* Effect.context<never>());
        stops.setEnabled(loaded.success);
        runBackground("schedule", scheduler);
      }),
    /** Applies a saved setting at once to every pending stop. */
    setEnabled: (enabled: boolean): Effect.Effect<void> =>
      Effect.sync(() => {
        if (phase === "ready") stops.setEnabled(enabled);
      }),
    observe: (envelope: AgentSessionLiveEnvelope): void => {
      if (phase !== "stopped") plan(stops.observe(envelope));
    },
    /** Rebuilds the pending resumes of a runtime from its history, in the background. */
    runtimeRegistered: (adapter: RegisteredAdapter): void => {
      const { runtimeKind } = adapter.binding;
      if (phase === "stopped" || !supportsUsageLimitAutoResume(runtimeKind)) return;
      const ended = Deferred.makeUnsafe<void>();
      const reads = rebuilding.get(runtimeKind) ?? new Set();
      rebuilding.set(runtimeKind, reads.add(ended));
      runBackground(
        "rebuild",
        rebuild(adapter).pipe(
          Effect.ensuring(
            Effect.sync(() => {
              reads.delete(ended);
              Deferred.doneUnsafe(ended, Exit.void);
            }),
          ),
        ),
      );
    },
    cancel: (input: AgentSessionUsageLimitAutoResumeCancelInput): Effect.Effect<void, HostError> =>
      Effect.gen(function* () {
        const roots = yield* deps.readRoots(runnerWorkspaceScopeOf(input));
        yield* resolveOwnedSessionRoot({ ref: input, roots, sessions: [] });
        if (!stops.cancel(input, input.stopId))
          return yield* new HostValidationError({
            field: "stopId",
            message: "The resume already started. Use Stop session to stop the turn.",
          });
      }),
    /** Stops the scheduler and running attempts before the runtimes stop. */
    dispose: (): Effect.Effect<void> =>
      Effect.suspend(() => {
        phase = "stopped";
        stops.clear();
        // A read that never started does not run its cleanup.
        for (const reads of rebuilding.values())
          for (const ended of reads) Deferred.doneUnsafe(ended, Exit.void);
        return Scope.close(scope, Exit.void);
      }),
  };
};

export type UsageLimitAutoResumeService = ReturnType<typeof createUsageLimitAutoResumeService>;
