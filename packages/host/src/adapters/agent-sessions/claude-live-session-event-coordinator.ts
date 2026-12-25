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
 * Orders the live events and the controls of one Claude runtime. Three queues do this, and a
 * control takes them only in this sequence, so they cannot wait for each other:
 *
 * 1. The control order: the controls of one session, by arrival.
 * 2. The native lane: one start or stop of a Claude process at a time. A model change joins it only
 *    when it starts a process, so it can pass an earlier stop that waits in the control order.
 * 3. The event lane: event deliveries and commits. Only a runtime release waits for Claude in it.
 */
export const createClaudeLiveSessionEventCoordinator = ({
  processEvent,
  acceptsEvent,
  runtimeId,
}: CreateClaudeLiveSessionEventCoordinatorInput) => {
  const queuedEvents: QueuedEvent[] = [];
  /** Events of the sessions with a control in progress. They wait for the commit of the control. */
  const heldEvents = new Map<string, QueuedEvent[]>();
  const eventLane = createSerialLane();
  const nativeLane = createSerialLane();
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
      const result = yield* Effect.result(processEvent(queued.session, queued.event));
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
  const rootOf = (externalSessionId: string): string =>
    parseClaudeTranscriptTarget(externalSessionId).sessionId;
  const optionalRootOf = (externalSessionId: string | null | undefined): string | null =>
    externalSessionId ? rootOf(externalSessionId) : null;

  /** Applies the events that the session has now. An earlier control of the session ends first. */
  const flush = (externalSessionId: string): Effect.Effect<void, HostError> =>
    controls.run("session", rootOf(externalSessionId), () =>
      eventLane.run(drainQueuedEvents.pipe(Effect.andThen(takeForwardingFailure()))),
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

  /** Runs a control in the event lane. Use it only for a control that does not wait for Claude. */
  const runControlMutation = <Value>(
    externalSessionId: string,
    effect: Effect.Effect<Value, HostError>,
  ): Effect.Effect<Value, HostError> =>
    controls.run("session", rootOf(externalSessionId), () =>
      eventLane.run(
        beginControl.pipe(Effect.andThen(Effect.result(effect)), Effect.flatMap(endControl)),
      ),
    );

  /**
   * Runs the work of a control outside the event lane, so the other sessions continue. Only its
   * begin and its commit use the lane. The events of the session wait for the commit.
   */
  const runOutsideEventLane = <Work, Value>(
    externalSessionId: string | null,
    addSession: (externalSessionId: string) => void,
    work: (onSessionId: (externalSessionId: string) => void) => Effect.Effect<Work, HostError>,
    commit: (result: Work) => Effect.Effect<Value, HostError>,
  ): Effect.Effect<Value, HostError> =>
    Effect.uninterruptibleMask((restore) => {
      let heldId: string | null = null;
      const holdEvents = (id: string): void => {
        heldId = id;
        addSession(id);
        heldEvents.set(id, []);
      };
      const queueHeldEvents = (): void => {
        if (heldId === null) return;
        for (const held of heldEvents.get(heldId) ?? []) queuedEvents.push(held);
        heldEvents.delete(heldId);
        heldId = null;
      };
      const begin = Effect.suspend(() => {
        if (externalSessionId !== null) holdEvents(externalSessionId);
        return beginControl;
      });
      const commitInLane = (result: Result.Result<Work, HostError>) =>
        Effect.suspend(() => {
          queueHeldEvents();
          return Effect.result(Effect.fromResult(result).pipe(Effect.flatMap(commit)));
        }).pipe(Effect.flatMap(endControl));
      return restore(
        eventLane
          .run(begin)
          .pipe(Effect.andThen(Effect.result(Effect.suspend(() => work(holdEvents))))),
      ).pipe(
        // An interruption cannot separate finished work from its commit.
        Effect.flatMap((result) => eventLane.run(commitInLane(result))),
        Effect.ensuring(
          Effect.sync(() => {
            queueHeldEvents();
            drainInBackground();
          }),
        ),
      );
    });

  /** Runs a control that waits for Claude, such as a send. Only its own session waits for it. */
  const runSessionControl = <Work, Value>(
    externalSessionId: string,
    work: Effect.Effect<Work, HostError>,
    commit: (result: Work) => Effect.Effect<Value, HostError>,
  ): Effect.Effect<Value, HostError> =>
    controls.run("session", rootOf(externalSessionId), (addSession) =>
      runOutsideEventLane(rootOf(externalSessionId), addSession, () => work, commit),
    );

  /** Runs a control that starts or stops a Claude process. */
  const runNativeControl = <Native, Value>(
    target: ClaudeControlTarget,
    native: (onSessionId: (externalSessionId: string) => void) => Effect.Effect<Native, HostError>,
    commit: (value: Native) => Effect.Effect<Value, HostError>,
  ): Effect.Effect<Value, HostError> =>
    Effect.suspend(() => {
      const sessionId = optionalRootOf(target.externalSessionId);
      return controls.run(
        "native",
        sessionId ?? optionalRootOf(target.forkSourceId),
        (addSession) => nativeLane.run(runOutsideEventLane(sessionId, addSession, native, commit)),
      );
    });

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
    isReleased: () => released,
    runControlMutation,
    runNativeControl,
    runSessionControl,
    /** A model change that must attach its session starts a process, so the start takes this lane. */
    runProcessStart: nativeLane.run,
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
