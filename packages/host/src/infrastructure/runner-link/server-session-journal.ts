import { sessionFactSchema, type SessionFact } from "@openducktor/contracts/runner-link";
import { decodeChannelBody, parseChannelJson } from "@openducktor/contracts/channel";
import { readWire } from "@openducktor/contracts/wire-reader";
import { Cause, Effect, Fiber, Option, Queue } from "effect";
import { HostOperationError, type HostError } from "../../effect/host-errors";

type ReceivedFact = { cursor: number; body: Uint8Array };
type AppliedWaiter = {
  cursor: number;
  resume(effect: Effect.Effect<void, HostOperationError>): void;
};
export type ServerSessionJournal = {
  receive(frame: ReceivedFact): void;
  awaitApplied(cursor: number): Effect.Effect<void, HostOperationError>;
  advance(cursor: number): void;
  /** Hold the committed cursor after a fault of either end. */
  fail(cause: Error): void;
  close(): void;
};

const journalClosed = (reason?: string) =>
  new HostOperationError({
    operation: "journal.await-applied",
    message: reason ?? "The runner link closed before the server applied its session facts.",
  });

const readFact = (body: Uint8Array, cursor: number) =>
  Effect.try({
    try: () => {
      const read = readWire(
        sessionFactSchema,
        parseChannelJson(decodeChannelBody(body), "session fact"),
      );
      if (read.status !== "read") throw new Error(`The session fact is ${read.status}.`);
      return read.data;
    },
    catch: (cause) =>
      new HostOperationError({
        operation: "journal.decode",
        message: `Cannot read session fact ${cursor}. Check the journal and update the server and runner.`,
        cause,
      }),
  });

/** Acknowledge only a contiguous committed prefix. A failed fact stops this link's recovery. */
export const createServerSessionJournal = ({
  apply,
  reportFailure,
  closeLink,
  initialCursor = 0,
  acknowledge,
  readCommitted,
}: {
  apply(fact: SessionFact, cursor: number): Effect.Effect<unknown, HostError>;
  reportFailure(cause: unknown): void;
  closeLink(cause: Error): void;
  initialCursor?: number;
  acknowledge?: (cursor: number) => void;
  readCommitted?: (() => Effect.Effect<number, HostError>) | undefined;
}): ServerSessionJournal => {
  const queue = Effect.runSync(Queue.unbounded<ReceivedFact>());
  let applied = initialCursor;
  let closed = false;
  let pendingBytes = 0;
  let stopped: HostOperationError | undefined;
  const waiters = new Set<AppliedWaiter>();
  const advance = (cursor: number) => {
    if (closed || cursor <= applied) return;
    applied = cursor;
    for (const waiter of waiters) {
      if (waiter.cursor > applied) continue;
      waiters.delete(waiter);
      waiter.resume(Effect.void);
    }
  };
  const halt = (error: Error) => {
    if (closed) return;
    stopped = journalClosed(error.message);
    close();
    reportFailure(error);
    closeLink(error);
  };
  const consume = Effect.gen(function* () {
    const { cursor, body } = yield* Queue.take(queue);
    pendingBytes -= body.byteLength;
    if (cursor > applied + 1 && readCommitted) advance(yield* readCommitted());
    if (cursor > applied + 1)
      return yield* new HostOperationError({
        operation: "journal.receive",
        message: `Missing session fact ${applied + 1} before ${cursor}. Restore the runner journal.`,
      });
    if (cursor > applied) {
      const fact = yield* readFact(body, cursor);
      yield* apply(fact, cursor);
      advance(cursor);
    }
    if (!closed) acknowledge?.(cursor);
  });
  const consumer = Effect.runFork(
    Effect.forever(consume).pipe(
      Effect.catchCause((cause) =>
        Effect.sync(() => {
          if (closed) return;
          const failure = Cause.findErrorOption(cause);
          const reason = Option.isSome(failure)
            ? failure.value.message
            : "Internal error. Check the server log before reconnecting.";
          halt(new Error(`Cannot apply session fact ${applied + 1}. ${reason}`, { cause }));
        }),
      ),
    ),
  );
  function close() {
    if (closed) return;
    closed = true;
    Effect.runFork(Fiber.interrupt(consumer));
    for (const waiter of waiters) waiter.resume(Effect.fail(stopped ?? journalClosed()));
    waiters.clear();
  }
  return {
    receive: (frame) => {
      if (closed) return;
      pendingBytes += frame.body.byteLength;
      if (pendingBytes > 8 * 1024 * 1024)
        return halt(new Error("Too many pending session facts. Reconnect to replay the journal."));
      Queue.offerUnsafe(queue, frame);
    },
    awaitApplied: (cursor) =>
      Effect.suspend(() => {
        if (applied >= cursor) return Effect.void;
        if (closed) return Effect.fail(stopped ?? journalClosed());
        return Effect.callback<void, HostOperationError>((resume) => {
          const waiter = { cursor, resume };
          waiters.add(waiter);
          return Effect.sync(() => waiters.delete(waiter));
        });
      }),
    close,
    fail: halt,
    advance,
  };
};
