import { indexTaskSideChats, readSideChatLinks } from "./sqlite-side-chat-links";
import {
  publishSideChatRecords,
  clearTaskSideChats,
  type SideChatPublisher,
} from "./sqlite-side-chat-records";
import { sessionMessageQueues } from "./sqlite-session-message-queue-schema";
import type { ClearedQueues } from "../../ports/session-message-queue-store-port";
import { clearMessageQueues } from "./sqlite-session-message-queues";
import { assertRuntimeOwnershipScope } from "./sqlite-runtime-ownership-scope";
import { listRuntimeSessionOwners } from "./sqlite-runtime-session-owners";
import { type AgentSessionRecord, type TaskAgentSessions } from "@openducktor/contracts";
import { agentSessionRefKey } from "@openducktor/core";
import { and, eq, inArray, or } from "drizzle-orm";
import { Effect } from "effect";
import { sqliteValues } from "./sqlite-parameters";
import { hasSameAgentSessionIdentity } from "../../domain/agent-session-identity";
import { compactAgentSessionRecord } from "../../domain/agent-session-records";
import { HostResourceError } from "../../effect/host-errors";
import type { TaskStorePort } from "../../ports/task-repository-ports";
import {
  readTaskSessions,
  readTaskSessionsWithPositions,
  replaceTaskSessions,
  taskRelationScope,
} from "./sqlite-task-relations";
import { requireTaskRow } from "./sqlite-task-queries";
import {
  SqliteTaskStoreDataError,
  type SqliteTaskStoreWriteError,
} from "./sqlite-task-store-errors";
import {
  type HostDatabaseSession,
  runtimeHandoffs,
  sideChats,
  taskSessions,
  tasks,
} from "./sqlite-host-database-schema";
import { selectedModelColumns } from "./sqlite-session-model-columns";

const handoffMembers = (records: AgentSessionRecord[], workspaceId: string) =>
  new Set(
    records.flatMap(
      ({ handoff }) =>
        handoff?.links.flatMap(({ runnerId, from, to }) => [
          agentSessionRefKey({ ...from, runnerId, workspaceId }),
          agentSessionRefKey({ ...to, runnerId, workspaceId }),
        ]) ?? [],
    ),
  );

const compactAgentSessionForStorage = (
  session: AgentSessionRecord,
): Effect.Effect<AgentSessionRecord, SqliteTaskStoreDataError> => {
  const compacted = compactAgentSessionRecord(session);
  if (compacted.success) {
    return Effect.succeed(compacted.session);
  }

  return Effect.fail(
    new SqliteTaskStoreDataError({
      message: compacted.error.message,
      field: compacted.error.field === "agentSession" ? "agentSessionsJson" : compacted.error.field,
    }),
  );
};

/** Save a root's event time without changing the task's edit time. */
export const recordAgentSessionActivity = (
  session: HostDatabaseSession,
  workspaceId: string,
  input: Parameters<TaskStorePort["recordAgentSessionActivity"]>[0],
  publish?: SideChatPublisher,
): Effect.Effect<(TaskAgentSessions & { workspaceId: string }) | null, SqliteTaskStoreWriteError> =>
  Effect.gen(function* () {
    if (!Number.isSafeInteger(input.occurredAt) || input.occurredAt < 0) {
      return yield* new SqliteTaskStoreDataError({
        field: "lastActivityAt",
        message: "Session activity requires an epoch timestamp in milliseconds.",
      });
    }
    // Live events can spell the same path differently; the shared identity check owns path matching.
    const candidates = yield* session.execute(
      (database) =>
        database
          .selectDistinct({ id: taskSessions.taskId })
          .from(taskSessions)
          .where(
            and(
              eq(taskSessions.workspaceId, workspaceId),
              eq(taskSessions.runnerId, input.identity.runnerId),
              eq(taskSessions.runtimeKind, input.identity.runtimeKind),
              eq(taskSessions.externalSessionId, input.identity.externalSessionId),
            ),
          ),
      "sqliteTaskRepository.recordAgentSessionActivity.findOwner",
    );
    const rows = candidates;
    let owner: {
      taskId: string;
      sessions: AgentSessionRecord[];
      stored: AgentSessionRecord;
      position: number;
    } | null = null;
    for (const row of rows) {
      const sessions = yield* readTaskSessionsWithPositions(session, workspaceId, row.id);
      const stored = sessions.find(({ record }) =>
        hasSameAgentSessionIdentity(record, input.identity),
      );
      if (!stored) continue;
      if (owner) {
        return yield* new SqliteTaskStoreDataError({
          field: "agentSessionsJson",
          message: `More than one task owns session '${input.identity.externalSessionId}'.`,
        });
      }
      owner = {
        taskId: row.id,
        sessions: sessions.map(({ record }) => record),
        stored: stored.record,
        position: stored.position,
      };
    }
    if (!owner) return null;
    const { taskId, sessions, stored, position } = owner;
    if (input.occurredAt <= (stored.lastActivityAt ?? Date.parse(stored.startedAt))) return null;
    const next = sessions.map((record) =>
      record === stored ? { ...record, lastActivityAt: input.occurredAt } : record,
    );
    yield* session.execute(
      (database) =>
        database
          .update(taskSessions)
          .set({ lastActivityAt: input.occurredAt })
          .where(
            and(
              eq(taskSessions.workspaceId, workspaceId),
              eq(taskSessions.taskId, taskId),
              eq(taskSessions.position, position),
            ),
          ),
      "sqliteTaskRepository.recordAgentSessionActivity.updateSession",
    );
    const links = yield* readSideChatLinks(session, input, eq(sideChats.taskId, taskId));
    const index = indexTaskSideChats(links, { ...input, taskId }, next);
    const side = index.owner(stored);
    if (side) {
      if (side.firstMessageId)
        yield* publishSideChatRecords(session, input, [side], publish, {
          taskId,
          chains: index.chains,
        });
      return null;
    }
    return { workspaceId, taskId, agentSessions: index.roots() };
  });

export const clearAgentSessionsByRoles = (
  session: HostDatabaseSession,
  workspaceId: string,
  input: Parameters<TaskStorePort["clearAgentSessionsByRoles"]>[0],
  updatedAt: Date,
  onQueuesCleared?: (result: ClearedQueues) => void,
  publish?: SideChatPublisher,
): Effect.Effect<boolean, SqliteTaskStoreWriteError> =>
  Effect.gen(function* () {
    const row = yield* requireTaskRow(session, workspaceId, input.taskId);
    const roleSet = new Set(input.roles.map((role) => role.trim()).filter(Boolean));
    if (roleSet.size === 0) {
      return true;
    }
    const sessions = yield* readTaskSessionsWithPositions(session, workspaceId, row.id);
    const matches = sessions.filter(({ record }) => roleSet.has(record.role.trim()));
    yield* clearTaskSideChats(session, input, publish, [...roleSet]);
    yield* clearMessageQueues(
      session,
      and(
        eq(sessionMessageQueues.workspaceId, workspaceId),
        eq(sessionMessageQueues.taskId, input.taskId),
        inArray(sessionMessageQueues.taskRole, sqliteValues([...roleSet])),
      ),
      onQueuesCleared,
    );
    yield* session.execute(
      (db) =>
        db
          .delete(runtimeHandoffs)
          .where(
            and(
              taskRelationScope(runtimeHandoffs, workspaceId, input.taskId),
              inArray(runtimeHandoffs.taskRole, sqliteValues([...roleSet])),
            ),
          ),
      "sqliteTaskRepository.clearAgentSessionsByRoles.deleteHandoffs",
    );
    if (matches.length > 0)
      yield* session.execute(
        (db) =>
          db
            .delete(taskSessions)
            .where(
              and(
                taskRelationScope(taskSessions, workspaceId, input.taskId),
                inArray(
                  taskSessions.position,
                  sqliteValues(matches.map(({ position }) => position)),
                ),
              ),
            ),
        "sqliteTaskRepository.clearAgentSessionsByRoles.deleteSessions",
      );
    yield* session.execute(
      (db) =>
        db
          .update(tasks)
          .set({ updatedAt })
          .where(and(eq(tasks.workspaceId, workspaceId), eq(tasks.id, input.taskId))),
      "sqliteTaskRepository.clearAgentSessionsByRoles.updateTask",
    );
    return true;
  });

const clearQueuesForTaskSessions = (
  session: HostDatabaseSession,
  workspaceId: string,
  taskId: string,
  records: readonly AgentSessionRecord[],
  onQueuesCleared?: (result: ClearedQueues) => void,
) =>
  records.length === 0
    ? Effect.void
    : clearMessageQueues(
        session,
        and(
          eq(sessionMessageQueues.workspaceId, workspaceId),
          eq(sessionMessageQueues.taskId, taskId),
          or(
            ...records.map((record) =>
              and(
                eq(sessionMessageQueues.runtimeKind, record.runtimeKind),
                eq(sessionMessageQueues.externalSessionId, record.externalSessionId),
                eq(sessionMessageQueues.workingDirectory, record.workingDirectory),
              ),
            ),
          ),
        ),
        onQueuesCleared,
      );

const requireTaskSessionRunner = (assigned: string | null, runnerId: string) =>
  assigned && assigned !== runnerId
    ? Effect.fail(
        new SqliteTaskStoreDataError({
          field: "runnerId",
          message: "This task belongs to another runner. Reopen it on its original runner.",
        }),
      )
    : Effect.void;

export const upsertAgentSession = (
  session: HostDatabaseSession,
  workspaceId: string,
  input: Parameters<TaskStorePort["upsertAgentSession"]>[0],
  updatedAt: Date,
  onQueuesCleared?: (result: ClearedQueues) => void,
): Effect.Effect<boolean, SqliteTaskStoreWriteError> =>
  Effect.gen(function* () {
    const compactSession = yield* compactAgentSessionForStorage(input.session);
    const row = yield* requireTaskRow(session, workspaceId, input.taskId);
    yield* requireTaskSessionRunner(row.runnerId ?? row.pendingRunnerId, compactSession.runnerId);
    const sessions = yield* readTaskSessions(session, workspaceId, row.id);
    const linked = handoffMembers(sessions, workspaceId);
    const existingIndex = sessions.findIndex((entry) =>
      hasSameAgentSessionIdentity(entry, compactSession),
    );
    if (existingIndex < 0) {
      if (!input.ownershipScope)
        return yield* new SqliteTaskStoreDataError({
          field: "ownershipScope",
          message:
            "Resolve the current repository ownership scope before linking a new task session.",
        });
      const workspaceIds = yield* assertRuntimeOwnershipScope(session, input.ownershipScope, {
        workspaceId,
      });
      const owner = (yield* listRuntimeSessionOwners(session, workspaceIds, {
        runnerId: compactSession.runnerId,
        runtimeKind: compactSession.runtimeKind,
        externalSessionIds: [compactSession.externalSessionId],
      })).find(
        (owner) =>
          owner.runtimeKind === compactSession.runtimeKind &&
          owner.externalSessionId === compactSession.externalSessionId &&
          !(
            owner.kind === "task" &&
            owner.workspaceId === workspaceId &&
            owner.taskId === input.taskId
          ),
      );
      if (owner)
        return yield* new SqliteTaskStoreDataError({
          field: "externalSessionId",
          message: `This runtime conversation already belongs to ${owner.kind === "task" ? `task ${owner.taskId}` : "a workspace session"} in workspace ${owner.workspaceId}. Open it from its owner.`,
        });
    }
    if (existingIndex >= 0) {
      const stored = sessions[existingIndex];
      sessions[existingIndex] =
        stored?.lastActivityAt === undefined
          ? compactSession
          : {
              ...compactSession,
              lastActivityAt: Math.max(stored.lastActivityAt, compactSession.lastActivityAt ?? 0),
            };
    } else {
      sessions.push(compactSession);
    }
    sessions.sort((left, right) => Date.parse(right.startedAt) - Date.parse(left.startedAt));
    const pruned: AgentSessionRecord[] = [];
    const links = yield* readSideChatLinks(session, input, eq(sideChats.taskId, input.taskId));
    const index = indexTaskSideChats(links, input, sessions);
    let ordinary = 0;
    const nextSessions = sessions.filter((record) => {
      if (index.owner(record)) return true;
      ordinary += 1;
      const key = agentSessionRefKey({ ...record, workspaceId });
      if (ordinary <= 100 || linked.has(key) || index.parents.has(key)) return true;
      pruned.push(record);
      return false;
    });
    yield* clearQueuesForTaskSessions(session, workspaceId, input.taskId, pruned, onQueuesCleared);
    yield* replaceTaskSessions(session, workspaceId, input.taskId, nextSessions);
    yield* session.execute(
      (db) =>
        db
          .update(tasks)
          .set({ updatedAt, runnerId: compactSession.runnerId, pendingRunnerId: null })
          .where(and(eq(tasks.workspaceId, workspaceId), eq(tasks.id, input.taskId))),
      "sqliteTaskRepository.upsertAgentSession.updateTask",
    );
    return true;
  });

export const updateAgentSessionModel = (
  session: HostDatabaseSession,
  workspaceId: string,
  input: Parameters<TaskStorePort["updateAgentSessionModel"]>[0],
  updatedAt: Date,
  publish?: SideChatPublisher,
): Effect.Effect<boolean, SqliteTaskStoreWriteError> =>
  Effect.gen(function* () {
    const row = yield* requireTaskRow(session, workspaceId, input.taskId);
    yield* requireTaskSessionRunner(row.runnerId ?? row.pendingRunnerId, input.identity.runnerId);
    const sessions = yield* readTaskSessionsWithPositions(session, workspaceId, row.id);
    const matches = sessions.filter(({ record }) =>
      hasSameAgentSessionIdentity(record, input.identity),
    );
    const existing = matches[0]?.record;
    if (!existing) {
      return yield* Effect.fail(
        new HostResourceError({
          resource: "task-session",
          operation: "sqliteTaskRepository.updateAgentSessionModel",
          message: `Task session not found: ${input.identity.externalSessionId}`,
          details: {
            workspaceId,
            taskId: input.taskId,
            identity: input.identity,
          },
        }),
      );
    }
    const updated = yield* compactAgentSessionForStorage({
      ...existing,
      selectedModel: input.selectedModel,
    });
    yield* session.execute(
      (db) =>
        db
          .update(taskSessions)
          .set(selectedModelColumns(updated.selectedModel))
          .where(
            and(
              eq(taskSessions.workspaceId, workspaceId),
              eq(taskSessions.taskId, input.taskId),
              inArray(taskSessions.position, sqliteValues(matches.map(({ position }) => position))),
            ),
          ),
      "sqliteTaskRepository.updateAgentSessionModel.updateSessions",
    );
    const links = yield* readSideChatLinks(session, input, eq(sideChats.taskId, input.taskId));
    const side = indexTaskSideChats(
      links,
      input,
      sessions.map((row) => row.record),
    ).owner(existing);
    if (side) yield* publishSideChatRecords(session, input, [side], publish);
    yield* session.execute(
      (db) =>
        db
          .update(tasks)
          .set({ updatedAt })
          .where(and(eq(tasks.workspaceId, workspaceId), eq(tasks.id, input.taskId))),
      "sqliteTaskRepository.updateAgentSessionModel.updateTask",
    );
    return true;
  });

export const deleteAgentSession = (
  session: HostDatabaseSession,
  workspaceId: string,
  input: Parameters<TaskStorePort["deleteAgentSession"]>[0],
  updatedAt: Date,
  onQueuesCleared?: (result: ClearedQueues) => void,
): Effect.Effect<boolean, SqliteTaskStoreWriteError> =>
  Effect.gen(function* () {
    const row = yield* requireTaskRow(session, workspaceId, input.taskId);
    yield* requireTaskSessionRunner(row.runnerId ?? row.pendingRunnerId, input.identity.runnerId);
    const sessions = yield* readTaskSessionsWithPositions(session, workspaceId, row.id);
    const matches = sessions.filter(({ record }) =>
      hasSameAgentSessionIdentity(record, input.identity),
    );
    if (matches.length === 0) {
      return true;
    }
    const links = yield* readSideChatLinks(session, input, eq(sideChats.taskId, input.taskId));
    const index = indexTaskSideChats(
      links,
      input,
      sessions.map((row) => row.record),
    );
    if (
      matches.some(
        ({ record }) =>
          index.owner(record) || index.parents.has(agentSessionRefKey({ ...record, workspaceId })),
      )
    )
      return yield* new SqliteTaskStoreDataError({
        field: "externalSessionId",
        message:
          "This session belongs to a side chat or has side chats. Clear the role's sessions to remove the full conversations.",
      });
    if (
      handoffMembers(
        sessions.map(({ record }) => record),
        workspaceId,
      ).has(agentSessionRefKey({ ...input.identity, workspaceId }))
    )
      return yield* new SqliteTaskStoreDataError({
        field: "externalSessionId",
        message:
          "This runtime session belongs to a handoff chat. Clear the role's sessions to remove its full history.",
      });
    yield* clearQueuesForTaskSessions(
      session,
      workspaceId,
      input.taskId,
      matches.map(({ record }) => record),
      onQueuesCleared,
    );
    yield* session.execute(
      (db) =>
        db
          .delete(taskSessions)
          .where(
            and(
              taskRelationScope(taskSessions, workspaceId, input.taskId),
              inArray(taskSessions.position, sqliteValues(matches.map(({ position }) => position))),
            ),
          ),
      "sqliteTaskRepository.deleteAgentSession.deleteSessions",
    );
    yield* session.execute(
      (db) =>
        db
          .update(tasks)
          .set({ updatedAt })
          .where(and(eq(tasks.workspaceId, workspaceId), eq(tasks.id, input.taskId))),
      "sqliteTaskRepository.deleteAgentSession.updateTask",
    );
    return true;
  });
