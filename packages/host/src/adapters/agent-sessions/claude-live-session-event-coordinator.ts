import { Effect, type Result } from "effect";
import { type HostError, HostOperationError } from "../../effect/host-errors";
import { parseClaudeTranscriptTarget } from "../claude/claude-agent-sdk-subagent-transcripts";
import type { ClaudeLiveEvent, ClaudeSessionContext } from "../claude/claude-agent-sdk-types";
import type { ClaudeRuntimeEventListener } from "./claude-live-session-event-hub";
import { createSerialLane } from "../../effect/serial-gate";
import { createClaudeControlOrder } from "./claude-live-session-control-order";

type CreateClaudeLiveSessionEventCoordinatorInput = {
  readonly runtimeId: string;
  readonly acceptsEvent: (
    session: ClaudeSessionContext,
    event: ClaudeLiveEvent,
    phase: "accept" | "deliver",
  ) => boolean;
  readonly processEvent: (
    session: ClaudeSessionContext,
    event: ClaudeLiveEvent,
  ) => Effect.Effect<void, HostError>;
};

type QueuedEvent = {
  readonly session: ClaudeSessionContext;
  readonly event: ClaudeLiveEvent;
};

export type ClaudeControlTarget = {
  /** The controlled session, or null until the start of a new session names it. */
  readonly externalSessionId: string | null;
  /** The session that a fork reads. Its controls wait for the fork. */
  readonly forkSourceId?: string;
};

/**
 * Orders the live events and the controls of one Claude runtime. A Claude process starts or stops
 * outside the event lane, so the events of the other sessions do not wait for it.
 */
export const createClaudeLiveSessionEventCoordinator = ({
  processEvent,
  acceptsEvent,
  runtimeId,
}: CreateClaudeLiveSessionEventCoordinatorInput) => {
  const queuedEvents: QueuedEvent[] = [];
  /** Events of the sessions that start or stop. They wait for the commit of that control. */
  const heldEvents = new Map<string, QueuedEvent[]>();
  /** Event deliveries, commits, and short controls run one at a time. */
  const eventLane = createSerialLane();
  const controls = createClaudeControlOrder();
  let backgroundDrainScheduled = false;
  let forwarding = false;
  let forwardingFailure: HostError | null = null;
  let released = false;

  const runtimeReleasedError = (): HostOperationError<{ readonly runtimeId: string }> =>
    new HostOperationError<{ readonly runtimeId: string }>({
      operation: "claude-live-session.event-coordinator",
      message: `Claude runtime '${runtimeId}' is already released.`,
      details: { runtimeId },
    });

  const drainQueuedEvents = Effect.gen(function* () {
    while (forwarding && !released && queuedEvents.length > 0) {
      const queued = queuedEvents.shift();
      if (!queued) {
        continue;
      }
      if (!acceptsEvent(queued.session, queued.event, "deliver")) continue;
      // The queue no longer has this event, so an interruption must not lose it.
      const result = yield* Effect.result(
        Effect.uninterruptible(processEvent(queued.session, queued.event)),
      );
      if (result._tag === "Failure" && forwardingFailure === null) {
        forwardingFailure = result.failure;
      }
    }
  });

  const takeForwardingFailure = (): Effect.Effect<void, HostError> =>
    Effect.suspend(() => {
      const failure = forwardingFailure;
      forwardingFailure = null;
      return failure ? Effect.fail(failure) : Effect.void;
    });

  const drainMatchingEvents = (
    matches: (event: ClaudeLiveEvent) => boolean,
  ): Effect.Effect<void, HostError> =>
    Effect.gen(function* () {
      for (let index = 0; index < queuedEvents.length;) {
        const queued = queuedEvents[index];
        if (!queued) {
          break;
        }
        if (!matches(queued.event)) {
          index += 1;
          continue;
        }
        queuedEvents.splice(index, 1);
        if (!acceptsEvent(queued.session, queued.event, "deliver")) continue;
        yield* processEvent(queued.session, queued.event);
      }
    });

  const drainSessionClosureEvents = (externalSessionId: string): Effect.Effect<void, HostError> =>
    drainMatchingEvents(
      (event) =>
        event.externalSessionId === externalSessionId &&
        (event.type === "transcript_retracted" ||
          event.type === "session_error" ||
          event.type === "session_finished"),
    );

  const drainInBackground = (): void => {
    if (backgroundDrainScheduled || !forwarding || released || queuedEvents.length === 0) {
      return;
    }
    backgroundDrainScheduled = true;
    Effect.runFork(
      eventLane.run(drainQueuedEvents).pipe(
        Effect.ensuring(
          Effect.sync(() => {
            backgroundDrainScheduled = false;
            drainInBackground();
          }),
        ),
      ),
    );
  };

  const enqueueEvent: ClaudeRuntimeEventListener = (session, event) => {
    if (released) {
      throw runtimeReleasedError();
    }
    if (session.runtimeId !== runtimeId) {
      throw new HostOperationError({
        operation: "claude-live-session.enqueue-event",
        message: `Claude event for runtime '${session.runtimeId}' cannot enter runtime '${runtimeId}'.`,
        details: { eventRuntimeId: session.runtimeId, runtimeId },
      });
    }
    if (!acceptsEvent(session, event, "accept")) return;
    // Events of a subagent carry its own ID, so the session of the event decides.
    const held = heldEvents.get(session.externalSessionId);
    if (held) {
      held.push({ session, event });
      return;
    }
    queuedEvents.push({ session, event });
    drainInBackground();
  };

  /** A subagent has the controls of its root session. */
  const runShortControl = <Value>(
    externalSessionId: string,
    control: Effect.Effect<Value, HostError>,
  ): Effect.Effect<Value, HostError> =>
    controls.run("short", parseClaudeTranscriptTarget(externalSessionId).sessionId, () =>
      eventLane.run(control),
    );

  /** Applies the events that the session has now. An earlier control of the session ends first. */
  const flush = (externalSessionId: string): Effect.Effect<void, HostError> =>
    runShortControl(
      externalSessionId,
      drainQueuedEvents.pipe(Effect.andThen(takeForwardingFailure())),
    );

  /** A control starts only on a live runtime, after the earlier events, and without their failure. */
  const beginControl = Effect.gen(function* () {
    // A control that waited while the runtime was released must not reach the native service.
    if (released) {
      return yield* Effect.fail(runtimeReleasedError());
    }
    yield* takeForwardingFailure();
    yield* drainQueuedEvents;
    yield* takeForwardingFailure();
  });

  /** Applies the events that arrived during a control before its caller gets the result. */
  const endControl = <Value>(
    result: Result.Result<Value, HostError>,
  ): Effect.Effect<Value, HostError> =>
    Effect.gen(function* () {
      yield* drainQueuedEvents;
      yield* takeForwardingFailure();
      return yield* Effect.fromResult(result);
    });

  /** Runs a short control in the event lane. The events of all sessions wait until it ends. */
  const runControlMutation = <Value>(
    externalSessionId: string,
    effect: Effect.Effect<Value, HostError>,
  ): Effect.Effect<Value, HostError> =>
    runShortControl(
      externalSessionId,
      beginControl.pipe(Effect.andThen(Effect.result(effect)), Effect.flatMap(endControl)),
    );

  /**
   * Runs a control that starts or stops a Claude process. Only its begin and its commit use the
   * event lane. The events of the controlled session wait for the commit.
   */
  const runNativeControl = <Native, Value>(
    target: ClaudeControlTarget,
    native: (onSessionId: (externalSessionId: string) => void) => Effect.Effect<Native, HostError>,
    commit: (value: Native) => Effect.Effect<Value, HostError>,
  ): Effect.Effect<Value, HostError> =>
    controls.run("native", target.externalSessionId ?? target.forkSourceId ?? null, (addSession) =>
      Effect.uninterruptibleMask((restore) => {
        let heldId: string | null = null;
        const holdEvents = (externalSessionId: string): void => {
          heldId = externalSessionId;
          addSession(externalSessionId);
          heldEvents.set(externalSessionId, []);
        };
        const queueHeldEvents = (): void => {
          if (heldId === null) return;
          for (const held of heldEvents.get(heldId) ?? []) queuedEvents.push(held);
          heldEvents.delete(heldId);
          heldId = null;
        };
        const begin = Effect.suspend(() => {
          if (target.externalSessionId !== null) holdEvents(target.externalSessionId);
          return beginControl;
        });
        const commitInLane = (result: Result.Result<Native, HostError>) =>
          Effect.suspend(() => {
            queueHeldEvents();
            return Effect.result(Effect.fromResult(result).pipe(Effect.flatMap(commit)));
          }).pipe(Effect.flatMap(endControl));
        return restore(
          eventLane
            .run(begin)
            .pipe(Effect.andThen(Effect.result(Effect.suspend(() => native(holdEvents))))),
        ).pipe(
          // An interruption cannot separate a finished start or stop from its commit.
          Effect.flatMap((result) => eventLane.run(commitInLane(result))),
          Effect.ensuring(
            Effect.sync(() => {
              queueHeldEvents();
              drainInBackground();
            }),
          ),
        );
      }),
    );

  const shutdown = <Value>(
    effect: Effect.Effect<Value, HostError>,
  ): Effect.Effect<Value, HostError> =>
    // The controls before it end first, so the release stops each session that they started.
    controls.run("release", null, () =>
      eventLane.run(
        Effect.gen(function* () {
          if (released) {
            return yield* Effect.fail(runtimeReleasedError());
          }
          forwarding = false;
          const result = yield* Effect.result(effect);
          yield* drainMatchingEvents(
            (event) =>
              event.type === "transcript_retracted" ||
              event.type === "session_error" ||
              event.type === "session_finished" ||
              ("statusUnavailable" in event && event.statusUnavailable === true),
          );
          if (result._tag === "Failure") {
            forwarding = true;
            return yield* Effect.fail(result.failure);
          }
          released = true;
          forwardingFailure = null;
          queuedEvents.splice(0);
          return result.success;
        }),
      ),
    );

  return {
    enqueueEvent,
    flush,
    hasNativeControl: controls.hasNative,
    isReleased: () => released,
    runControlMutation,
    runNativeControl,
    runSessionClosure: <Value>(
      externalSessionId: string,
      effect: Effect.Effect<Value, HostError>,
      finalize: (value: Value) => Effect.Effect<Value, HostError>,
    ): Effect.Effect<Value, HostError> =>
      runNativeControl(
        { externalSessionId },
        () => effect,
        (value) =>
          drainSessionClosureEvents(externalSessionId).pipe(Effect.andThen(finalize(value))),
      ),
    shutdown,
    startForwarding: (): Effect.Effect<void, HostError> =>
      eventLane.run(
        Effect.gen(function* () {
          if (released) {
            return yield* Effect.fail(runtimeReleasedError());
          }
          forwarding = true;
          yield* drainQueuedEvents;
          yield* takeForwardingFailure();
        }),
      ),
  };
};
