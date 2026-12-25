import { Deferred, Effect } from "effect";

/**
 * - `native`: starts or stops a Claude process.
 * - `short`: a send, a reply, or another control of an attached session.
 * - `release`: releases the runtime.
 */
type ControlKind = "native" | "short" | "release";

type Control = {
  readonly kind: ControlKind;
  readonly sessionIds: Set<string>;
  /** Completes when the control leaves. */
  readonly left: Deferred.Deferred<void>;
};

const waitsFor = (kind: ControlKind, sessionId: string | null, earlier: Control): boolean =>
  kind === "release" ||
  earlier.kind === "release" ||
  (kind === "native" && earlier.kind === "native") ||
  (sessionId !== null && earlier.sessionIds.has(sessionId));

/**
 * Orders the controls of one Claude runtime by arrival. Native controls run one at a time. A short
 * control waits only for the controls of its session, and a release waits for all controls. Each
 * control waits only for controls that arrived before it, so the waits cannot form a cycle.
 */
export const createClaudeControlOrder = () => {
  const controls = new Set<Control>();
  return {
    /** Reports whether a native control of the session runs or waits. */
    hasNative: (sessionId: string): boolean =>
      [...controls].some(({ kind, sessionIds }) => kind === "native" && sessionIds.has(sessionId)),
    /**
     * Runs a control at its turn. The control calls `addSession` when it creates a session, so
     * that later controls of this session wait for it.
     */
    run: <A, E, R>(
      kind: ControlKind,
      sessionId: string | null,
      control: (addSession: (sessionId: string) => void) => Effect.Effect<A, E, R>,
    ): Effect.Effect<A, E, R> =>
      Effect.uninterruptibleMask((restore) => {
        const earlier = [...controls].filter((other) => waitsFor(kind, sessionId, other));
        const own: Control = {
          kind,
          sessionIds: new Set(sessionId === null ? [] : [sessionId]),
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
      }),
  };
};
