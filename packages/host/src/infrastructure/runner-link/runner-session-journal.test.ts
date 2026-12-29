import { expect, test } from "bun:test";
import type { SessionFact } from "@openducktor/contracts/runner-link";
import { encodeHostChannelFrame } from "@openducktor/contracts";
import { Effect } from "effect";
import type { JournalStorePort } from "../../ports/journal-store-port";
import { createRunnerSessionJournal } from "./runner-session-journal";

const run = Effect.runPromise;

const createMemoryStore = (count: number): JournalStorePort => {
  let rows = Array.from({ length: count }, (_, index) => ({ cursor: index + 1, factJson: "{}" }));
  let last = count;
  return {
    append: (fact: SessionFact) =>
      Effect.sync(() => {
        rows.push({ cursor: ++last, factJson: JSON.stringify(fact) });
        return last;
      }),
    lastCursor: () => Effect.sync(() => last),
    readAfter: (cursor, limit) =>
      Effect.sync(() => ({
        lastCursor: last,
        rows: rows.filter((row) => row.cursor > cursor).slice(0, limit),
      })),
    prune: (cursor) =>
      Effect.sync(() => {
        rows = rows.filter((row) => row.cursor > cursor);
      }),
  };
};

const factFrame = (cursor: number) =>
  encodeHostChannelFrame({ type: "journal_frame", cursor }, "{}");
const factFrames = (first: number, last: number) =>
  Array.from({ length: last - first + 1 }, (_, index) => factFrame(first + index));

test("a replay longer than the window sends each fact once and ends at the last acknowledgement", async () => {
  const store = createMemoryStore(36);
  const sent: Uint8Array[] = [];
  let replayed = 0;
  const { attach } = createRunnerSessionJournal(store);
  const link = await run(
    attach(
      {
        sendFrame: (frame) => sent.push(frame),
        fail: (error) => {
          throw error;
        },
        replayed: () => {
          replayed += 1;
        },
      },
      0,
    ),
  );

  // An acknowledgement runs after the first send, because the journal does one step at a time.
  await run(link.acknowledge(1));
  expect(sent).toEqual(factFrames(1, 33));
  await run(link.acknowledge(33));
  expect(sent).toEqual(factFrames(1, 36));
  expect(replayed).toBe(0);
  await run(link.acknowledge(36));
  expect(replayed).toBe(1);
  expect(sent).toHaveLength(36);
  expect(await run(store.readAfter(0, 40))).toEqual({ lastCursor: 36, rows: [] });
});
