import { encodeHostChannelFrame } from "@openducktor/contracts";
import { Effect } from "effect";
import { HostOperationError, type HostError } from "../../effect/host-errors";
import { createSerialLane } from "../../effect/serial-gate";
import type { JournalStorePort } from "../../ports/journal-store-port";
import type { SessionFactJournalPort } from "../../ports/server-request-port";

const invalid = (message: string) =>
  new HostOperationError({ operation: "journal.replay", message });
const frame = (cursor: number, json: string) =>
  encodeHostChannelFrame({ type: "journal_frame", cursor }, json);

/** A version 1 peer without durable replay counts facts only for the life of its link. */
export const createStartupSessionJournal = (
  sendFrame: (frame: Uint8Array) => void,
  log: (message: string) => void,
): SessionFactJournalPort => {
  let last = 0;
  let sealed = false;
  return {
    append: (fact) =>
      Effect.sync(() => {
        if (sealed) return log(`The sealed session fact journal refused a ${fact.kind} fact.`);
        if (fact.kind === "user_message_accepted") {
          const { submissionId: _submissionId, ...legacy } = fact;
          sendFrame(frame(++last, JSON.stringify(legacy)));
        } else sendFrame(frame(++last, JSON.stringify(fact)));
      }),
    lastCursor: () => Effect.sync(() => last),
    seal: () =>
      Effect.sync(() => {
        sealed = true;
        return last;
      }),
  };
};

type Delivery = {
  sendFrame(frame: Uint8Array): void;
  fail(error: HostError): void;
  /** Runs once, when the server committed every fact that the journal held at the attach. */
  replayed?: (() => void) | undefined;
  /** Another embedded process can acknowledge and prune a prefix of this same store. */
  sharedCursor?: (() => Effect.Effect<number, HostError>) | undefined;
};
type ActiveDelivery = Delivery & { sent: number; acked: number };
const WINDOW = 32;

/** Appends wait for local durability. The bounded sender never waits for a network reply. */
export const createRunnerSessionJournal = (store: JournalStorePort) => {
  const lane = createSerialLane();
  let sealed = false;
  let delivery: ActiveDelivery | undefined;
  let drained: (() => void) | undefined;
  const awaitDrain = (cursor: number) =>
    Effect.callback<void>((resume) => {
      if (!delivery || delivery.acked >= cursor) return resume(Effect.void);
      drained = () => resume(Effect.void);
      return Effect.sync(() => {
        drained = undefined;
      });
    });

  const pump = (link: ActiveDelivery) =>
    Effect.gen(function* () {
      if (delivery !== link) return;
      const available = WINDOW - (link.sent - link.acked);
      if (available <= 0) return;
      const { lastCursor, rows } = yield* store.readAfter(link.sent, available);
      if (delivery !== link) return;
      if (lastCursor < link.sent)
        return yield* invalid(
          `The server cursor ${link.sent} exceeds the runner counter ${lastCursor}. Restore the runner database.`,
        );
      if (link.sent < lastCursor && rows[0]?.cursor !== link.sent + 1) {
        const committed = link.sharedCursor ? yield* link.sharedCursor() : link.acked;
        if (committed <= link.sent)
          return yield* invalid(
            `Cannot replay missing session fact ${link.sent + 1}. Restore the runner journal.`,
          );
        link.sent = link.acked = committed;
        schedule(link);
        return;
      }
      for (const { cursor, factJson } of rows) {
        if (cursor !== link.sent + 1 || cursor > lastCursor)
          return yield* invalid(`Unexpected session fact ${cursor}. Check the runner journal.`);
        link.sent = cursor;
        link.sendFrame(frame(cursor, factJson));
      }
    });
  const schedule = (link: ActiveDelivery) => {
    Effect.runFork(
      lane.run(pump(link)).pipe(
        Effect.catch((error) =>
          Effect.sync(() => {
            if (delivery === link) link.fail(error);
          }),
        ),
      ),
    );
  };

  const journal: SessionFactJournalPort = {
    append: (fact) =>
      lane.run(
        Effect.gen(function* () {
          if (sealed)
            return yield* invalid(`The sealed session fact journal refused a ${fact.kind} fact.`);
          yield* store.append(fact);
          if (delivery) schedule(delivery);
        }),
      ),
    lastCursor: () =>
      lane.run(
        Effect.gen(function* () {
          const cursor = yield* store.lastCursor();
          if (delivery && delivery.sent < cursor) schedule(delivery);
          return cursor;
        }),
      ),
    seal: () =>
      lane.run(
        Effect.gen(function* () {
          sealed = true;
          const cursor = yield* store.lastCursor();
          if (delivery) schedule(delivery);
          return cursor;
        }),
      ),
  };

  const attach = (connection: Delivery, appliedCursor: number) =>
    lane.run(
      Effect.gen(function* () {
        const last = yield* store.lastCursor();
        if (appliedCursor > last)
          return yield* invalid(
            `The server cursor ${appliedCursor} exceeds the runner counter ${last}. Restore the runner database.`,
          );
        if (appliedCursor > 0) yield* store.prune(appliedCursor);
        const link: ActiveDelivery = { ...connection, sent: appliedCursor, acked: appliedCursor };
        delivery = link;
        schedule(link);
        let caughtUp = false;
        const checkReplay = () => {
          if (caughtUp || link.acked < last) return;
          caughtUp = true;
          link.replayed?.();
        };
        checkReplay();
        return {
          close: () => {
            if (delivery === link) {
              delivery = undefined;
              drained?.();
            }
          },
          acknowledge: (cursor: number) =>
            lane.run(
              Effect.gen(function* () {
                if (delivery !== link || cursor <= link.acked) return;
                if (cursor > link.sent)
                  return yield* invalid(
                    "The server acknowledged an unsent session fact. Check the server and runner databases.",
                  );
                yield* store.prune(cursor);
                link.acked = cursor;
                checkReplay();
                yield* pump(link);
                if (sealed && link.acked === link.sent) drained?.();
              }),
            ),
        };
      }),
    );
  return { journal, attach, awaitDrain };
};
export type RunnerSessionJournal = ReturnType<typeof createRunnerSessionJournal>;
