import { sessionFactSchema } from "@openducktor/contracts/runner-link";
import { eq, gt, lte, sql } from "drizzle-orm";
import { Effect } from "effect";
import { HostOperationError, HostValidationError } from "../../../effect/host-errors";
import type { JournalStorePort } from "../../../ports/journal-store-port";
import type { SqliteRunnerStoreManager } from "./sqlite-runner-store-manager";
import {
  runnerJournalState as state,
  runnerSessionFacts as facts,
  type RunnerStoreSession,
} from "./sqlite-runner-store-schema";

const missingState = () =>
  new HostOperationError({
    operation: "journal.read",
    message: "The journal counter is missing. Restore the runner database before resuming work.",
  });
const lastCursor = (session: RunnerStoreSession) =>
  Effect.gen(function* () {
    const [row] = yield* session.execute(
      (db) => db.select().from(state).where(eq(state.singletonId, 1)),
      "journal.counter",
    );
    if (!row) return yield* missingState();
    return row.lastCursor;
  });

export const createSqliteJournalStore = (manager: SqliteRunnerStoreManager): JournalStorePort => ({
  append: (fact) =>
    manager.withRunnerStore("journal.append", (session) =>
      session.transaction("journal.append", (transaction) =>
        Effect.gen(function* () {
          const parsed = sessionFactSchema.safeParse(fact);
          if (!parsed.success)
            return yield* new HostValidationError({
              field: "fact",
              message: "Cannot save an invalid session fact.",
              cause: parsed.error,
            });
          const factJson = JSON.stringify(parsed.data);
          const [counter] = yield* transaction.execute(
            (db) =>
              db
                .update(state)
                .set({ lastCursor: sql`${state.lastCursor} + 1` })
                .where(eq(state.singletonId, 1))
                .returning(),
            "journal.allocate",
          );
          if (!counter) return yield* missingState();
          yield* transaction.execute(
            (db) => db.insert(facts).values({ cursor: counter.lastCursor, factJson }),
            "journal.insert",
          );
          return counter.lastCursor;
        }),
      ),
    ),
  lastCursor: () => manager.withRunnerStore("journal.read", lastCursor),
  readAfter: (cursor, limit) =>
    manager.withRunnerStore("journal.pending", (session) =>
      session.readTransaction("journal.pending", (transaction) =>
        Effect.gen(function* () {
          const last = yield* lastCursor(transaction);
          const rows = yield* transaction.execute(
            (db) =>
              db
                .select()
                .from(facts)
                .where(gt(facts.cursor, cursor))
                .orderBy(facts.cursor)
                .limit(limit),
            "journal.pending",
          );
          return { lastCursor: last, rows };
        }),
      ),
    ),
  prune: (cursor) =>
    manager
      .withRunnerStore("journal.prune", (session) =>
        session.execute((db) => db.delete(facts).where(lte(facts.cursor, cursor)), "journal.prune"),
      )
      .pipe(Effect.asVoid),
});
