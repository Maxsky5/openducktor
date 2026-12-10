import { agentMessageTargetSchema } from "@openducktor/contracts";
import { and, eq, exists, inArray, isNull, ne, or } from "drizzle-orm";
import { Effect } from "effect";
import {
  ACCEPTANCE_UNKNOWN_ERROR,
  type SessionMessageQueueStorePort,
} from "../../ports/session-message-queue-store-port";
import {
  sessionMessageQueueEntries as entries,
  sessionMessageQueues as queues,
} from "./sqlite-session-message-queue-schema";
import type { HostDatabaseSession } from "./sqlite-host-database-schema";
import { workspaces } from "./sqlite-host-settings-schema";
import type { SqliteHostDatabaseManager } from "./sqlite-task-repository-context";
import {
  invalidQueue,
  operation,
  readEntries,
  readEntry,
  readPause,
  saveQueue,
  storageError,
} from "./sqlite-session-message-queues";

/**
 * A dispatch that is still saved at startup has no known result, so it never sends again. This
 * also covers a dispatch of another host that shares the database: its settlement write then
 * fails the saved-state check.
 */
const recoverDispatches = (session: HostDatabaseSession) =>
  Effect.gen(function* () {
    yield* session.execute(
      (db) =>
        db
          .update(entries)
          .set({ state: "acceptance_unknown", error: ACCEPTANCE_UNKNOWN_ERROR })
          .where(inArray(entries.state, ["sending", "steering"])),
      operation,
    );
    yield* session.execute(
      (db) =>
        db
          .update(queues)
          .set({
            pauseCause: "acceptance_unknown",
            pauseDetail: null,
            pauseStopId: null,
            pauseTurnEnded: null,
          })
          .where(
            and(
              or(isNull(queues.pauseCause), ne(queues.pauseCause, "acceptance_unknown")),
              exists(
                db
                  .select({ id: entries.submissionId })
                  .from(entries)
                  .where(
                    and(
                      eq(entries.workspaceId, queues.workspaceId),
                      eq(entries.runtimeKind, queues.runtimeKind),
                      eq(entries.workingDirectory, queues.workingDirectory),
                      eq(entries.externalSessionId, queues.externalSessionId),
                      eq(entries.state, "acceptance_unknown"),
                    ),
                  ),
              ),
            ),
          ),
      operation,
    );
  });

export const createSqliteSessionMessageQueueStore = (
  database: Pick<SqliteHostDatabaseManager, "withHostDatabase" | "withDatabase">,
): SessionMessageQueueStorePort => ({
  loadAndRecoverAll: () =>
    database
      .withHostDatabase(operation, (session) =>
        session.transaction(operation, (tx) =>
          Effect.gen(function* () {
            yield* recoverDispatches(tx);
            const rows = yield* tx.execute(
              (db) =>
                db
                  .select({
                    queue: queues,
                    repoPath: workspaces.repoPath,
                    closed: workspaces.closed,
                  })
                  .from(queues)
                  .innerJoin(workspaces, eq(queues.workspaceId, workspaces.workspaceId)),
              operation,
            );
            return yield* Effect.forEach(rows, ({ queue, repoPath, closed }) =>
              readEntries(tx, queue).pipe(
                Effect.flatMap((pending) =>
                  Effect.try({
                    try: () => ({
                      target: agentMessageTargetSchema.parse({
                        repoPath,
                        runtimeKind: queue.runtimeKind,
                        workingDirectory: queue.workingDirectory,
                        externalSessionId: queue.externalSessionId,
                        sessionScope:
                          queue.ownerKind === "workflow"
                            ? {
                                kind: queue.ownerKind,
                                workspaceId: queue.workspaceId,
                                taskId: queue.taskId,
                                role: queue.taskRole,
                              }
                            : { kind: queue.ownerKind, workspaceId: queue.workspaceId },
                      }),
                      closed,
                      entries: pending.map(readEntry),
                      pause: readPause(queue),
                    }),
                    catch: invalidQueue,
                  }),
                ),
              ),
            );
          }),
        ),
      )
      .pipe(Effect.mapError(storageError)),
  write: (write) =>
    database
      .withDatabase(
        { repoPath: write.target.repoPath, workspaceId: write.target.sessionScope.workspaceId },
        operation,
        ({ session }) => session.transaction(operation, (tx) => saveQueue(tx, write)),
      )
      .pipe(Effect.mapError(storageError)),
});
