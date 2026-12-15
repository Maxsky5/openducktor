import { agentMessageTargetSchema } from "@openducktor/contracts";
import { and, eq, exists, inArray, isNull, ne, or, sql } from "drizzle-orm";
import { Effect } from "effect";
import {
  ACCEPTANCE_UNKNOWN_ERROR,
  type SessionMessageQueueStorePort,
} from "../../ports/session-message-queue-store-port";
import {
  sessionMessageQueueEntries as entries,
  sessionMessageQueues as queues,
} from "./sqlite-session-message-queue-schema";
import {
  taskSessions,
  workspaceSessions,
  type HostDatabaseSession,
} from "./sqlite-host-database-schema";
import { findSideChatBySession } from "./sqlite-side-chat-links";
import type { SqliteHostDatabaseManager } from "./sqlite-task-repository-context";
import {
  invalidQueue,
  queueIdentityFilter,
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
                    // The runner of the session that owns the queue.
                    runnerId: sql<string | null>`coalesce(
                      (select ${taskSessions.runnerId} from ${taskSessions}
                        where ${taskSessions.workspaceId} = ${queues.workspaceId}
                          and ${taskSessions.taskId} = ${queues.taskId}
                          and ${taskSessions.runtimeKind} = ${queues.runtimeKind}
                          and ${taskSessions.externalSessionId} = ${queues.externalSessionId}
                        limit 1),
                      (select ${workspaceSessions.runnerId} from ${workspaceSessions}
                        where ${workspaceSessions.workspaceId} = ${queues.workspaceId}
                          and ${workspaceSessions.id} = ${queues.workspaceSessionId}))`,
                  })
                  .from(queues),
              operation,
            );
            return yield* Effect.forEach(rows, ({ queue, runnerId }) =>
              Effect.gen(function* () {
                const pending = yield* readEntries(tx, queue);
                const recovered = yield* Effect.try({
                  try: () => ({
                    target: agentMessageTargetSchema.parse({
                      runnerId,
                      workspaceId: queue.workspaceId,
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
                    entries: pending.map(readEntry),
                    pause: readPause(queue),
                  }),
                  catch: invalidQueue,
                });
                // This transaction includes closed workspaces. Reuse its session for
                // ownership checks so recovery never needs open workspace access.
                if (
                  !recovered.pause &&
                  (yield* findSideChatBySession(tx, recovered.target))?.delegation
                ) {
                  yield* tx.execute(
                    (db) =>
                      db
                        .update(queues)
                        .set({ pauseCause: "stopped", updatedAt: Date.now() })
                        .where(queueIdentityFilter(recovered.target)),
                    operation,
                  );
                  recovered.pause = { cause: "stopped" };
                }
                return recovered;
              }),
            );
          }),
        ),
      )
      .pipe(Effect.mapError(storageError)),
  write: (write) =>
    database
      .withDatabase(
        { workspaceId: write.target.sessionScope.workspaceId },
        operation,
        ({ session }) => session.transaction(operation, (tx) => saveQueue(tx, write)),
      )
      .pipe(Effect.mapError(storageError)),
});
