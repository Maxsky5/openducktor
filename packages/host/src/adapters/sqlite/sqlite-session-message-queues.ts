import { agentSessionTurns as turns } from "./sqlite-agent-session-turn-schema";
import {
  sessionMessageQueueEntries as entries,
  sessionMessageQueues as queues,
} from "./sqlite-session-message-queue-schema";
import { isDeepStrictEqual } from "node:util";
import {
  agentQueuedMessageSchema,
  runtimeKindSchema,
  TASK_CLOSED_STATE,
  type AgentMessageTarget,
} from "@openducktor/contracts";
import { hasSameAgentSessionIdentity } from "../../domain/agent-session-identity";
import { and, asc, eq, isNull, ne, type SQL, desc, sql } from "drizzle-orm";
import { Effect } from "effect";
import {
  HostOperationError,
  HostValidationError,
  isHostError,
  toHostOperationError,
} from "../../effect/host-errors";
import type {
  ClearedQueues,
  PersistedQueueEntry,
  PersistedQueueKey,
  PersistedQueueState,
  QueuePause,
  QueueWrite,
  QueuePermit,
} from "../../ports/session-message-queue-store-port";
import {
  tasks,
  taskSessions,
  workspaceSessions,
  type HostDatabaseSession,
} from "./sqlite-host-database-schema";

export const operation = "sessionMessageQueue";
export const storageError = (cause: unknown) =>
  isHostError(cause) ? cause : toHostOperationError(cause, operation);
type QueueRow = typeof queues.$inferSelect;
type EntryRow = typeof entries.$inferSelect;

const keyOf = (target: AgentMessageTarget): PersistedQueueKey => ({
  runnerId: target.runnerId,
  workspaceId: target.sessionScope.workspaceId,
  runtimeKind: target.runtimeKind,
  externalSessionId: target.externalSessionId,
  workingDirectory: target.workingDirectory,
});

export const queueIdentityFilter = (key: PersistedQueueKey) =>
  and(
    eq(queues.runnerId, key.runnerId),
    eq(queues.workspaceId, key.workspaceId),
    eq(queues.runtimeKind, key.runtimeKind),
    eq(queues.externalSessionId, key.externalSessionId),
    eq(queues.workingDirectory, key.workingDirectory),
  );

const entryFilter = (key: Omit<PersistedQueueKey, "runtimeKind"> & { runtimeKind: string }) =>
  and(
    eq(entries.runnerId, key.runnerId),
    eq(entries.workspaceId, key.workspaceId),
    eq(entries.runtimeKind, key.runtimeKind),
    eq(entries.externalSessionId, key.externalSessionId),
    eq(entries.workingDirectory, key.workingDirectory),
  );

export const taskQueuesFilter = (workspaceId: string, taskId: string) =>
  and(eq(queues.workspaceId, workspaceId), eq(queues.taskId, taskId));

export const invalidQueue = (cause: unknown) =>
  new HostOperationError({
    operation,
    message:
      "A saved message queue is invalid. Restore a compatible database backup and restart OpenDucktor.",
    cause,
  });

const pauseColumns = (pause: QueuePause | null) => ({
  pauseCause: pause?.cause ?? null,
  pauseDetail: pause && "detail" in pause ? pause.detail : null,
  pauseStopId: pause?.cause === "usage_limit" ? (pause.stopId ?? null) : null,
  pauseTurnEnded: pause?.cause === "usage_limit" ? pause.turnEnded : null,
});

export const readPause = (row: QueueRow): QueuePause | null => {
  const cause = row.pauseCause;
  switch (cause) {
    case null:
      return null;
    case "usage_limit":
      if (row.pauseDetail === null || row.pauseTurnEnded === null) break;
      return {
        cause,
        detail: row.pauseDetail,
        stopId: row.pauseStopId ?? undefined,
        turnEnded: row.pauseTurnEnded,
      };
    case "agent_error":
    case "delivery_failed":
    case "steer_failed":
    case "accepted_then_failed":
      if (row.pauseDetail === null) break;
      return { cause, detail: row.pauseDetail };
    case "stopped":
    case "turn_interrupted":
    case "turn_failed":
    case "left_runtime":
    case "acceptance_unknown":
    case "acceptance_confirmed":
    case "acceptance_dismissed":
      return { cause };
  }
  throw new Error("Invalid saved pause");
};

export const readEntry = (row: EntryRow): PersistedQueueEntry => {
  const parsed = agentQueuedMessageSchema.parse({
    submissionId: row.submissionId,
    queuedAt: row.queuedAt,
    state: row.state,
    parts: JSON.parse(row.partsJson),
    error: row.error ?? undefined,
  });
  return {
    submissionId: parsed.submissionId,
    queuedAt: parsed.queuedAt,
    state: row.state,
    parts: parsed.parts,
    error: row.error,
    unknownMessageId: row.unknownMessageId,
  };
};

const entryValues = (key: PersistedQueueKey, entry: PersistedQueueEntry, position: number) => {
  const { unknownMessageId: _unknownMessageId, ...message } = entry;
  const parsed = agentQueuedMessageSchema.parse({ ...message, error: entry.error ?? undefined });
  return {
    ...key,
    submissionId: entry.submissionId,
    queuedAt: entry.queuedAt,
    position,
    partsJson: JSON.stringify(parsed.parts),
    state: entry.state,
    error: entry.error,
    unknownMessageId: entry.unknownMessageId,
  };
};

export const readEntries = (session: HostDatabaseSession, key: Parameters<typeof entryFilter>[0]) =>
  session.execute(
    (db) => db.select().from(entries).where(entryFilter(key)).orderBy(asc(entries.position)),
    operation,
  );

export const readSavedQueue = (session: HostDatabaseSession, key: PersistedQueueKey) =>
  Effect.gen(function* () {
    const [row] = yield* session.execute(
      (db) => db.select().from(queues).where(queueIdentityFilter(key)).limit(1),
      operation,
    );
    const saved = yield* readEntries(session, key);
    const state = yield* Effect.try({
      try: (): PersistedQueueState => ({
        entries: saved.map(readEntry),
        pause: row ? readPause(row) : null,
      }),
      catch: invalidQueue,
    });
    return { row, state };
  });

const ownerMissing = () =>
  new HostValidationError({
    field: "session",
    message:
      "This saved session is no longer available. Reload the session before changing its queue.",
  });

const requireOpenQueueOwner = (session: HostDatabaseSession, target: AgentMessageTarget) =>
  Effect.gen(function* () {
    const scope = target.sessionScope;
    const match = (row: {
      runtimeKind: string;
      externalSessionId: string | null;
      workingDirectory: string;
    }) =>
      row.externalSessionId !== null &&
      hasSameAgentSessionIdentity(target, {
        ...row,
        runtimeKind: runtimeKindSchema.parse(row.runtimeKind),
        externalSessionId: row.externalSessionId,
      });
    if (scope.kind === "workflow") {
      const rows = yield* session.execute(
        (db) =>
          db
            .select({
              runtimeKind: taskSessions.runtimeKind,
              externalSessionId: taskSessions.externalSessionId,
              workingDirectory: taskSessions.workingDirectory,
            })
            .from(taskSessions)
            .innerJoin(
              tasks,
              and(
                eq(tasks.workspaceId, taskSessions.workspaceId),
                eq(tasks.id, taskSessions.taskId),
              ),
            )
            .where(
              and(
                eq(tasks.workspaceId, scope.workspaceId),
                eq(tasks.id, scope.taskId),
                ne(tasks.status, TASK_CLOSED_STATE),
                eq(taskSessions.runnerId, target.runnerId),
                eq(taskSessions.role, scope.role),
                eq(taskSessions.runtimeKind, target.runtimeKind),
                eq(taskSessions.externalSessionId, target.externalSessionId),
              ),
            ),
        operation,
      );
      if (!rows.some(match)) return yield* ownerMissing();
      return { ownerKind: scope.kind, taskId: scope.taskId, taskRole: scope.role };
    }
    const rows = yield* session.execute(
      (db) =>
        db
          .select()
          .from(workspaceSessions)
          .where(
            and(
              eq(workspaceSessions.workspaceId, scope.workspaceId),
              eq(workspaceSessions.runnerId, target.runnerId),
              eq(workspaceSessions.runtimeKind, target.runtimeKind),
              eq(workspaceSessions.externalSessionId, target.externalSessionId),
              isNull(workspaceSessions.archivedAt),
            ),
          ),
      operation,
    );
    const owner = rows.find(match);
    if (!owner) return yield* ownerMissing();
    return { ownerKind: scope.kind, workspaceSessionId: owner.id };
  });

/**
 * Saves `after` as the whole queue of the target. It fails when the saved queue differs from
 * `before`, so a host never overwrites a queue that another host changed.
 */
export const saveQueue = (
  session: HostDatabaseSession,
  { target, before, after }: QueueWrite,
  permit?: QueuePermit,
) =>
  Effect.gen(function* () {
    const key = keyOf(target);
    const saved = yield* readSavedQueue(session, key);
    if (permit) {
      const head = saved.state.entries[0];
      const claimed = after.entries[0];
      if (
        !head ||
        head.state !== "queued" ||
        claimed?.state !== "sending" ||
        head.submissionId !== claimed.submissionId ||
        !isDeepStrictEqual(saved.state, before)
      )
        return false;
      if (permit.kind === "completed") {
        const [latest] = yield* session.execute(
          (db) =>
            db
              .select({ messageId: turns.userMessageId, outcome: turns.outcome })
              .from(turns)
              .where(
                and(
                  eq(turns.runnerId, key.runnerId),
                  eq(turns.workspaceId, key.workspaceId),
                  eq(turns.runtimeKind, key.runtimeKind),
                  eq(turns.externalSessionId, key.externalSessionId),
                ),
              )
              .orderBy(desc(turns.startedAt), desc(sql`rowid`))
              .limit(1),
          operation,
        );
        if (latest?.outcome !== "completed" || latest.messageId !== permit.userMessageId)
          return false;
      }
    }
    if (!isDeepStrictEqual(saved.state, before))
      return yield* new HostValidationError({
        field: "queue",
        message:
          "The saved queue changed in another host. Reopen OpenDucktor to read the current queue.",
      });
    if (new Set(after.entries.map((entry) => entry.submissionId)).size !== after.entries.length)
      return yield* new HostValidationError({
        field: "submissionId",
        message:
          "This queue contains duplicate submission IDs. Reload the session before retrying.",
      });
    if (after.entries.length === 0 && after.pause === null) {
      if (saved.row)
        yield* session.execute(
          (db) => db.delete(queues).where(queueIdentityFilter(key)),
          operation,
        );
      return true;
    }
    if (saved.row)
      yield* session.execute(
        (db) =>
          db
            .update(queues)
            .set({ ...pauseColumns(after.pause), updatedAt: Date.now() })
            .where(queueIdentityFilter(key)),
        operation,
      );
    else {
      const owner = yield* requireOpenQueueOwner(session, target);
      yield* session.execute(
        (db) =>
          db.insert(queues).values({
            ...key,
            ...owner,
            ...pauseColumns(after.pause),
            updatedAt: Date.now(),
          }),
        operation,
      );
    }
    // A queue holds few entries, so a rewrite keeps the order simple.
    yield* session.execute((db) => db.delete(entries).where(entryFilter(key)), operation);
    if (after.entries.length > 0)
      yield* session.execute(
        (db) =>
          db
            .insert(entries)
            .values(after.entries.map((entry, position) => entryValues(key, entry, position))),
        operation,
      );
    return true;
  });

/** Deletes the queues that match `filter` and reports them after the commit. */
export const clearMessageQueues = (
  session: HostDatabaseSession,
  filter: SQL | undefined,
  onCleared?: (result: ClearedQueues) => void,
) =>
  Effect.gen(function* () {
    const rows = yield* session.execute((db) => db.select().from(queues).where(filter), operation);
    if (!rows.length) return;
    const cleared = yield* Effect.forEach(rows, (row) => readEntries(session, row));
    yield* session.execute((db) => db.delete(queues).where(filter), operation);
    if (!onCleared) return;
    const keys = rows.map(
      ({ runnerId, workspaceId, runtimeKind, workingDirectory, externalSessionId }) => ({
        runnerId,
        workspaceId,
        runtimeKind: runtimeKindSchema.parse(runtimeKind),
        workingDirectory,
        externalSessionId,
      }),
    );
    const clearedEntries = cleared
      .flat()
      .map(({ runnerId, workspaceId, submissionId }) => ({ runnerId, workspaceId, submissionId }));
    yield* session.afterCommit(Effect.sync(() => onCleared({ keys, entries: clearedEntries })));
  });

export const clearWorkspaceSessionMessageQueues = (
  session: HostDatabaseSession,
  owner: { workspaceId: string; sessionId: string },
  onCleared?: (result: ClearedQueues) => void,
) =>
  clearMessageQueues(
    session,
    and(eq(queues.workspaceId, owner.workspaceId), eq(queues.workspaceSessionId, owner.sessionId)),
    onCleared,
  );
