import { createSqliteAgentSessionTurnStore } from "./sqlite-agent-session-turn-store";
import { agentMessageTargetSchema } from "@openducktor/contracts";
import { and, eq, exists, inArray, isNull } from "drizzle-orm";
import { Effect } from "effect";
import {
  ACCEPTANCE_UNKNOWN_ERROR,
  type SessionMessageQueueStorePort,
} from "../../ports/session-message-queue-store-port";
import {
  sessionMessageQueueEntries as entries,
  sessionMessageQueues as queues,
} from "./sqlite-session-message-queue-schema";
import { type HostDatabaseSession } from "./sqlite-host-database-schema";
import { findSideChatBySession } from "./sqlite-side-chat-links";
import type { SqliteHostDatabaseManager } from "./sqlite-task-repository-context";
import {
  invalidQueue,
  queueIdentityFilter,
  readSavedQueue,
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
              isNull(queues.pauseCause),
              exists(
                db
                  .select({ id: entries.submissionId })
                  .from(entries)
                  .where(
                    and(
                      eq(entries.runnerId, queues.runnerId),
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

const queueOwner = (queue: typeof queues.$inferSelect) =>
  agentMessageTargetSchema.parse({
    runnerId: queue.runnerId,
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
            const rows = yield* tx.execute((db) => db.select().from(queues), operation);
            return yield* Effect.forEach(rows, (queue) =>
              Effect.gen(function* () {
                const pending = yield* readEntries(tx, queue);
                const recovered = yield* Effect.try({
                  try: () => ({
                    target: queueOwner(queue),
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
  attachmentParts: ({ runnerId, workspaceId, submissionId }) =>
    database
      .withHostDatabase(operation, (session) =>
        session
          .execute(
            (db) =>
              db
                .select()
                .from(entries)
                .where(
                  and(
                    eq(entries.runnerId, runnerId),
                    eq(entries.workspaceId, workspaceId),
                    eq(entries.submissionId, submissionId),
                  ),
                ),
            operation,
          )
          .pipe(
            Effect.flatMap(([entry]) =>
              Effect.try({ try: () => (entry ? readEntry(entry).parts : []), catch: invalidQueue }),
            ),
          ),
      )
      .pipe(Effect.mapError(storageError)),
  read: (key) =>
    database
      .withHostDatabase(operation, (session) =>
        session.readTransaction(operation, (tx) =>
          readSavedQueue(tx, key).pipe(
            Effect.flatMap(({ row, state }) =>
              Effect.try({
                try: () => (row ? { target: queueOwner(row), ...state } : null),
                catch: invalidQueue,
              }),
            ),
          ),
        ),
      )
      .pipe(Effect.mapError(storageError)),
  commitReceipt: (accepted, write) =>
    database
      .withHostDatabase(operation, (session) =>
        session.transaction(operation, () =>
          createSqliteAgentSessionTurnStore(database)
            .recordTurnStart({
              runnerId: accepted.ref.runnerId,
              workspaceId: accepted.ref.workspaceId,
              runtimeKind: accepted.ref.runtimeKind,
              externalSessionId: accepted.ref.externalSessionId,
              userMessageId: accepted.userMessageId,
              userMessageHash: accepted.userMessageHash,
              startedAt: new Date(accepted.startedAtMs).toISOString(),
              model: accepted.model ?? undefined,
            })
            .pipe(Effect.andThen(write)),
        ),
      )
      .pipe(Effect.mapError(storageError)),
  claim: (write, permit) =>
    database
      .withDatabase(
        { workspaceId: write.target.sessionScope.workspaceId },
        operation,
        ({ session }) => session.transaction(operation, (tx) => saveQueue(tx, write, permit)),
      )
      .pipe(Effect.mapError(storageError)),
  write: (write) =>
    database
      .withDatabase(
        { workspaceId: write.target.sessionScope.workspaceId },
        operation,
        ({ session }) =>
          session.transaction(operation, (tx) => saveQueue(tx, write)).pipe(Effect.asVoid),
      )
      .pipe(Effect.mapError(storageError)),
});
