import { Deferred, Effect } from "effect";
import { createSerialLane, type SerialLane } from "../../effect/serial-gate";
import { CurrentRunner, type RunnerConnection } from "../../ports/runner-registry-port";

type SharedReads<A, E> = { lane: SerialLane; next: Deferred.Deferred<A, E> | null };

/**
 * Lets concurrent callers of one runner link share a read. A caller joins only a read that has not
 * started, so the result always includes the changes made before the call.
 */
export const shareRunnerReads = <A, E>(read: Effect.Effect<A, E>) => {
  const links = new WeakMap<RunnerConnection, SharedReads<A, E>>();
  return () =>
    Effect.flatMap(CurrentRunner, (connection) => {
      if (!connection) return read;
      let reads = links.get(connection);
      if (!reads) links.set(connection, (reads = { lane: createSerialLane(), next: null }));
      const { lane, next } = reads;
      if (next) return Deferred.await(next);
      const result = Deferred.makeUnsafe<A, E>();
      const shared = reads;
      shared.next = result;
      const run = Effect.suspend(() => {
        shared.next = null;
        return Deferred.into(read, result);
      });
      // One caller that stops must not stop the read of the others.
      return Effect.forkDetach(lane.run(run)).pipe(Effect.andThen(Deferred.await(result)));
    });
};
