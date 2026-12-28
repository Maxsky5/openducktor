import { eq } from "drizzle-orm";
import { Effect } from "effect";
import { HOST_ERRORS, HostOperationError, keepOrWrap } from "../../effect/host-errors";
import type { SessionFactCommitPort } from "../../ports/journal-store-port";
import type { HostDatabaseSession } from "./sqlite-host-database-schema";
import { runnerJournalCursors as cursors } from "./sqlite-host-settings-schema";
import type { SqliteHostDatabaseProvider } from "./sqlite-task-repository-context";

const applied = (session: HostDatabaseSession, runnerId: string) =>
  session
    .execute(
      (db) => db.select().from(cursors).where(eq(cursors.runnerId, runnerId)),
      "journal.applied",
    )
    .pipe(Effect.map(([row]) => row?.appliedCursor ?? 0));

const journalError = (error: Error) => keepOrWrap(HOST_ERRORS)("journal.commit", error);

/** The nested stores share the ambient transaction. Only the winning writer runs the effects. */
export const createSqliteSessionFactCommit = (
  database: SqliteHostDatabaseProvider,
): SessionFactCommitPort => ({
  applied: (runnerId) =>
    database("journal.applied", (session) => applied(session, runnerId)).pipe(
      Effect.mapError(journalError),
    ),
  commit: (runnerId, cursor, write) =>
    database("journal.commit", (session) =>
      session.transaction("journal.commit", (tx) =>
        Effect.gen(function* () {
          const last = yield* applied(tx, runnerId);
          if (cursor <= last) return last;
          if (cursor !== last + 1)
            return yield* new HostOperationError({
              operation: "journal.commit",
              message: `Runner ${runnerId} is missing journal fact ${last + 1}. Restore the runner journal to continue recovery.`,
            });
          yield* write;
          const values = { runnerId, appliedCursor: cursor };
          yield* tx.execute(
            (db) =>
              db
                .insert(cursors)
                .values(values)
                .onConflictDoUpdate({ target: cursors.runnerId, set: { appliedCursor: cursor } }),
            "journal.advance",
          );
          return cursor;
        }),
      ),
    ).pipe(Effect.mapError(journalError)),
});
