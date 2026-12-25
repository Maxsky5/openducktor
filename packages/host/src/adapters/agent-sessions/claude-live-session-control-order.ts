import { Deferred, Effect } from "effect";

/**
 * - `native`: starts or stops a Claude process.
 * - `session`: another control of one session, such as a send or an approval reply.
 * - `release`: releases the runtime.
 */
type ControlKind = "native" | "session" | "release";

type Control = {
  readonly kind: ControlKind;
  readonly sessionIds: Set<string>;
  /** The control waits for a `session` control. A send can wait for Claude without a limit. */
  readonly behindSessionControl: boolean;
  /** Completes when the control leaves. */
  readonly left: Deferred.Deferred<void>;
};

/**
 * Orders the controls of one Claude runtime by arrival:
 *
 * - A control waits for the earlier controls of its session.
 * - A native control waits for the earlier native controls, except for one that waits for a
 *   `session` control. So a start does not wait for a send of another session.
 * - A release waits for all controls, and all later controls wait for it.
 *
 * Each control waits only for controls that arrived before it, so the waits cannot form a cycle.
 */
export const createClaudeControlOrder = () => {
  const controls = new Set<Control>();
  /**
   * Runs a control at its turn. The control calls `addSession` when it creates a session, so that
   * later controls of this session wait for it.
   */
  const run = <A, E, R>(
    kind: ControlKind,
    sessionId: string | null,
    control: (addSession: (sessionId: string) => void) => Effect.Effect<A, E, R>,
  ): Effect.Effect<A, E, R> =>
    Effect.uninterruptibleMask((restore) => {
      const ofSession = (other: Control) => sessionId !== null && other.sessionIds.has(sessionId);
      const waitsFor = (other: Control) =>
        ofSession(other) ||
        kind === "release" ||
        other.kind === "release" ||
        (kind === "native" && other.kind === "native" && !other.behindSessionControl);
      const earlier = [...controls].filter(waitsFor);
      const own: Control = {
        kind,
        sessionIds: new Set(sessionId === null ? [] : [sessionId]),
        behindSessionControl: earlier.some(
          (other) => ofSession(other) && (other.kind === "session" || other.behindSessionControl),
        ),
        left: Deferred.makeUnsafe<void>(),
      };
      controls.add(own);
      const turn = Effect.forEach(earlier, ({ left }) => Deferred.await(left), {
        discard: true,
      }).pipe(
        // A direct handoff to each waiter would nest one stack frame for each queued control.
        Effect.andThen(earlier.length > 0 ? Effect.yieldNow : Effect.void),
      );
      return restore(
        turn.pipe(Effect.andThen(Effect.suspend(() => control((id) => own.sessionIds.add(id))))),
      ).pipe(
        Effect.ensuring(
          Effect.suspend(() => {
            controls.delete(own);
            return Deferred.succeed(own.left, undefined);
          }),
        ),
      );
    });
  return { run };
};
