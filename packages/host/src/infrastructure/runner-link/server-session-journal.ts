import { sessionFactSchema, type SessionFact } from "@openducktor/contracts/runner-link";
import { decodeChannelBody, parseChannelJson } from "@openducktor/contracts/channel";
import { readWire } from "@openducktor/contracts/wire-reader";
import { Effect, Fiber, Queue } from "effect";
import { HostOperationError } from "../../effect/host-errors";

/** A received fact in cursor order. `fact` is null for a fact that the server skips. */
type ReceivedFact = { readonly cursor: number; readonly fact: SessionFact | null };

type AppliedWaiter = {
  readonly cursor: number;
  resume(effect: Effect.Effect<void, HostOperationError>): void;
};

export type ServerSessionJournal = {
  /** Takes one journal frame of the runner. */
  receive(frame: { cursor: number; body: Uint8Array }): void;
  /** Completes when the server applied every fact up to `cursor`. */
  awaitApplied(cursor: number): Effect.Effect<void, HostOperationError>;
  /** Stops the consumer. Waiters fail, because no later fact arrives. */
  close(): void;
};

const journalClosed = () =>
  new HostOperationError({
    operation: "journal.await-applied",
    message: "The runner link closed before the server applied its session facts.",
  });

/**
 * Reads the session fact journal of a runner. One consumer applies the facts one at a time, in
 * cursor order. `apply` handles its own failures, so every fact counts as applied.
 */
export const createServerSessionJournal = ({
  apply,
  reportFailure,
  closeLink,
}: {
  apply(fact: SessionFact): Effect.Effect<void>;
  reportFailure(cause: unknown): void;
  /** Closes the runner link after a protocol failure. */
  closeLink(cause: Error): void;
}): ServerSessionJournal => {
  const queue = Effect.runSync(Queue.unbounded<ReceivedFact>());
  let received = 0;
  let applied = 0;
  let closed = false;
  const waiters = new Set<AppliedWaiter>();

  const markApplied = (cursor: number): void => {
    applied = cursor;
    for (const waiter of waiters) {
      if (waiter.cursor > applied) continue;
      waiters.delete(waiter);
      waiter.resume(Effect.void);
    }
  };

  const consumer = Effect.runFork(
    Effect.forever(
      Queue.take(queue).pipe(
        Effect.flatMap(({ cursor, fact }) =>
          (fact === null ? Effect.void : apply(fact)).pipe(
            Effect.catchCause((cause) => Effect.sync(() => reportFailure(cause))),
            Effect.andThen(Effect.sync(() => markApplied(cursor))),
          ),
        ),
      ),
    ),
  );

  const readFact = (body: Uint8Array): SessionFact | null => {
    const read = readWire(
      sessionFactSchema,
      parseChannelJson(decodeChannelBody(body), "session fact"),
    );
    if (read.status === "read") return read.data;
    // The server skips a fact of a newer runner that this build cannot read.
    if (read.status === "invalid") reportFailure(read.error);
    return null;
  };

  return {
    receive: ({ cursor, body }) => {
      if (closed) return;
      if (cursor <= received) {
        const failure = new Error(
          `The runner sent session fact ${cursor} after fact ${received}. Restart OpenDucktor.`,
        );
        reportFailure(failure);
        closeLink(failure);
        return;
      }
      received = cursor;
      let fact: SessionFact | null;
      try {
        fact = readFact(body);
      } catch (cause) {
        reportFailure(cause);
        fact = null;
      }
      Queue.offerUnsafe(queue, { cursor, fact });
    },
    awaitApplied: (cursor) =>
      Effect.suspend(() => {
        if (applied >= cursor) return Effect.void;
        if (closed) return Effect.fail(journalClosed());
        return Effect.callback<void, HostOperationError>((resume) => {
          const waiter = { cursor, resume };
          waiters.add(waiter);
          return Effect.sync(() => waiters.delete(waiter));
        });
      }),
    close: () => {
      if (closed) return;
      closed = true;
      Effect.runFork(Fiber.interrupt(consumer));
      for (const waiter of waiters) waiter.resume(Effect.fail(journalClosed()));
      waiters.clear();
    },
  };
};
