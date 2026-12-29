import { TASK_CLOSED_STATE, type WorkspaceRef } from "@openducktor/contracts";
import { and, eq, inArray, isNotNull, isNull, sql, max, or } from "drizzle-orm";
import { Effect } from "effect";
import { hasSameAgentSessionIdentity as same } from "../../domain/agent-session-identity";
import { displayTitle } from "../../domain/workspace-sessions/workspace-session-title";
import { handoffChatKey } from "../../domain/handoff-chat-key";
import { HostValidationError } from "../../effect/host-errors";
import type { SideChatRow, SideChatStorePort } from "../../ports/side-chat-store-port";
import type { ClearedQueues } from "../../ports/session-message-queue-store-port";
import {
  type HostDatabaseSession,
  sideChats,
  taskSessions,
  workspaceSessions,
} from "./sqlite-host-database-schema";
import { sqliteValues } from "./sqlite-parameters";
import { assertRuntimeOwnershipScope } from "./sqlite-runtime-ownership-scope";
import { listRuntimeSessionOwners } from "./sqlite-runtime-session-owners";
import { sessionMessageQueues } from "./sqlite-session-message-queue-schema";
import {
  clearMessageQueues,
  clearWorkspaceSessionMessageQueues,
} from "./sqlite-session-message-queues";
import {
  acceptSideChat,
  findSideChatBySession,
  readSideChatLink,
  readSideChatLinks,
  sideChatScope,
  storedSideChatCopy,
  savedDelegationSchema,
} from "./sqlite-side-chat-links";
import {
  sideChatFields,
  readSubagents,
  missingSideChat,
  publishSideChatRecords,
  publishSideChatRemovals,
  readSideChatRecords,
  type SideChatPublisher,
} from "./sqlite-side-chat-records";
import { requireTaskRow } from "./sqlite-task-queries";
import { readTaskSessions, taskSessionToRow, taskRelationScope } from "./sqlite-task-relations";
import type { SqliteTaskRepositoryContextProvider } from "./sqlite-task-repository-context";
import {
  encodeWorkspaceSessionRecord,
  validateWorkspaceSessionRecord,
  workspaceSessionScope,
} from "./sqlite-workspace-session-reads";

type Ref = WorkspaceRef & { id: string };

const getLink = (tx: HostDatabaseSession, ref: Ref) =>
  Effect.gen(function* () {
    const [link] = yield* readSideChatLinks(tx, ref, sideChatScope(ref));
    if (!link) return yield* missingSideChat();
    return link;
  });

const getNonDelegatedLink = (tx: HostDatabaseSession, ref: Ref) =>
  getLink(tx, ref).pipe(Effect.filterOrFail((link) => !link.delegation, missingSideChat));

const getRecord = (tx: HostDatabaseSession, link: SideChatRow) =>
  Effect.gen(function* () {
    const [record] = yield* readSideChatRecords(tx, link, [link]);
    if (!record) return yield* missingSideChat();
    return record;
  });

const mismatch = () =>
  new HostValidationError({
    field: "parent",
    message: "Reopen the active parent session and start a side chat from that session.",
  });

const insertOwner = (tx: HostDatabaseSession, input: Parameters<SideChatStorePort["create"]>[0]) =>
  Effect.gen(function* () {
    const { parent, child, session, ownershipScope } = input;
    const { workspaceId } = parent;
    if (
      child.workspaceId !== workspaceId ||
      !session.externalSessionId ||
      (!input.subagent && (yield* readSideChatLink(tx, parent)))
    )
      return yield* mismatch();
    const ids = yield* assertRuntimeOwnershipScope(tx, ownershipScope, parent);
    const owners = yield* listRuntimeSessionOwners(tx, ids, {
      runnerId: session.runnerId,
      runtimeKind: session.runtimeKind,
      externalSessionIds: [session.externalSessionId],
    });
    if (owners.length > 0)
      return yield* new HostValidationError({
        message: "The new runtime session already has an owner. Start a distinct side chat.",
      });
    if (parent.kind === "workspace_session") {
      if (
        child.kind !== "workspace_session" ||
        !("id" in session) ||
        session.id !== child.sessionId ||
        session.archivedAt !== null
      )
        return yield* mismatch();
      const [source] = yield* tx.execute(
        (db) =>
          db
            .select()
            .from(workspaceSessions)
            .where(workspaceSessionScope(workspaceId, parent.sessionId)),
        "sideChats.parent",
      );
      if (
        !source ||
        source.runnerId !== session.runnerId ||
        source.archivedAt !== null ||
        !source.externalSessionId ||
        source.workingDirectory !== session.executionTarget.workingDirectory
      )
        return yield* mismatch();
      const record = yield* validateWorkspaceSessionRecord(session);
      yield* tx.execute(
        (db) =>
          db.insert(workspaceSessions).values(encodeWorkspaceSessionRecord(workspaceId, record)),
        "sideChats.createChat",
      );
      return { workspaceSessionId: child.sessionId };
    }
    if (
      child.kind !== "task_session" ||
      !("role" in session) ||
      child.taskId !== parent.taskId ||
      session.role !== parent.role ||
      child.role !== parent.role ||
      !same(child.first, session) ||
      parent.first.workingDirectory !== session.workingDirectory
    )
      return yield* mismatch();
    const task = yield* requireTaskRow(tx, workspaceId, parent.taskId);
    const records = yield* readTaskSessions(tx, workspaceId, parent.taskId);
    if (
      task.status === TASK_CLOSED_STATE ||
      !records.some(
        (record) =>
          record.runnerId === session.runnerId &&
          record.role === parent.role &&
          same(record, parent.first),
      ) ||
      records.some((record) => record.handoff?.links.some(({ to }) => same(to, parent.first)))
    )
      return yield* mismatch();
    const [last] = yield* tx.execute(
      (db) =>
        db
          .select({ position: max(taskSessions.position) })
          .from(taskSessions)
          .where(taskRelationScope(taskSessions, workspaceId, parent.taskId)),
      "sideChats.position",
    );
    const row = yield* taskSessionToRow(
      workspaceId,
      parent.taskId,
      (last?.position ?? -1) + 1,
      session,
    );
    yield* tx.execute((db) => db.insert(taskSessions).values(row), "sideChats.createTaskSession");
    return {
      taskId: parent.taskId,
      taskRole: parent.role,
      taskTitle: input.subagent?.title ?? "Side chat",
    };
  });

const removeUnused = (
  tx: HostDatabaseSession,
  link: SideChatRow,
  onQueuesCleared?: (result: ClearedQueues) => void,
) =>
  Effect.gen(function* () {
    if (link.firstMessageId !== null)
      return yield* new HostValidationError({
        message: "This side chat has messages. Close its view to keep it under its parent.",
      });
    const { child, workspaceId, id } = link;
    yield* tx.execute(
      (db) => db.delete(sideChats).where(sideChatScope({ ...child, id })),
      "sideChats.unlink",
    );
    if (child.kind === "workspace_session") {
      yield* clearWorkspaceSessionMessageQueues(tx, child, onQueuesCleared);
      yield* tx.execute(
        (db) =>
          db.delete(workspaceSessions).where(workspaceSessionScope(workspaceId, child.sessionId)),
        "sideChats.discardChat",
      );
    } else {
      const { first, taskId } = child;
      yield* clearMessageQueues(
        tx,
        and(
          eq(sessionMessageQueues.workspaceId, workspaceId),
          eq(sessionMessageQueues.taskId, taskId),
          eq(sessionMessageQueues.runtimeKind, first.runtimeKind),
          eq(sessionMessageQueues.externalSessionId, first.externalSessionId),
          eq(sessionMessageQueues.workingDirectory, first.workingDirectory),
        ),
        onQueuesCleared,
      );
      yield* tx.execute(
        (db) =>
          db
            .delete(taskSessions)
            .where(
              and(
                taskRelationScope(taskSessions, workspaceId, taskId),
                eq(taskSessions.role, child.role),
                eq(taskSessions.runtimeKind, first.runtimeKind),
                eq(taskSessions.externalSessionId, first.externalSessionId),
                eq(taskSessions.workingDirectory, first.workingDirectory),
              ),
            ),
        "sideChats.discardTask",
      );
    }
  });

export const createSqliteSideChatStore = (
  database: SqliteTaskRepositoryContextProvider,
  publish?: SideChatPublisher,
  onQueuesCleared?: (result: ClearedQueues) => void,
): SideChatStorePort => {
  const staged = new Set<string>();
  const write = <T>(
    scope: WorkspaceRef,
    operation: string,
    use: (tx: HostDatabaseSession) => Effect.Effect<T, unknown>,
  ) => database(scope, operation, ({ session }) => session.transaction(operation, use));
  const read = <T>(
    scope: WorkspaceRef,
    operation: string,
    use: (tx: HostDatabaseSession) => Effect.Effect<T, unknown>,
  ) => database(scope, operation, ({ session }) => session.readTransaction(operation, use));
  return {
    stage: (id) => staged.add(id),
    unstage: (id) => staged.delete(id),
    create: (input) =>
      write(input.parent, "sideChats.create", (tx) =>
        Effect.gen(function* () {
          const { id, parent, child, copy } = input;
          const cutoff = yield* storedSideChatCopy(copy);
          const delegation =
            input.subagent && savedDelegationSchema.safeParse(input.subagent.delegation);
          if (
            delegation &&
            (!delegation.success ||
              copy ||
              !input.subagent?.title.trim() ||
              ("roleSnapshot" in input.session && input.session.roleSnapshot !== null))
          )
            return yield* new HostValidationError({
              field: "delegation",
              message:
                "Start the subagent with a title, a unique request and a valid permission binding.",
            });
          const owner = yield* insertOwner(tx, input);
          yield* tx.execute(
            (db) =>
              db.insert(sideChats).values({
                workspaceId: parent.workspaceId,
                id,
                parentKey: handoffChatKey(parent),
                childKey: handoffChatKey(child),
                ...owner,
                copy: cutoff,
                delegation: delegation?.data ?? null,
              }),
            "sideChats.link",
          );
          const link = yield* getLink(tx, { workspaceId: parent.workspaceId, id });
          const chat = yield* getRecord(tx, link);
          if (delegation)
            yield* tx.afterCommit(Effect.sync(() => publish?.(parent, id, chat, child)));
          return chat;
        }),
      ),
    find: (chat) => read(chat, "sideChats.find", (tx) => readSideChatLink(tx, chat)),
    findBySession: (ref) =>
      read(ref, "sideChats.findBySession", (tx) => findSideChatBySession(tx, ref)),
    has: (ref) =>
      read(ref, "sideChats.has", (tx) =>
        readSideChatLinks(tx, ref, sideChatScope(ref)).pipe(Effect.map((rows) => rows.length > 0)),
      ),
    get: (ref) =>
      read(ref, "sideChats.get", (tx) =>
        getNonDelegatedLink(tx, ref).pipe(Effect.flatMap((link) => getRecord(tx, link))),
      ),
    findLaunch: (parent, clientRequestId) =>
      read(parent, "subagents.findLaunch", (tx) =>
        readSubagents(
          tx,
          parent,
          and(
            eq(sideChats.parentKey, handoffChatKey(parent)),
            sql`json_extract(${sideChats.delegation}, '$.clientRequestId') = ${clientRequestId}`,
          ),
        ).pipe(Effect.map((items) => items[0] ?? null)),
      ),
    listSubagents: (scope, filter) =>
      read(scope, "subagents.list", (tx) =>
        readSubagents(
          tx,
          scope,
          filter &&
            ("parent" in filter
              ? eq(sideChats.parentKey, handoffChatKey(filter.parent))
              : eq(sideChats.id, filter.id)),
        ),
      ),
    list: (scope, filter, includeDelegated = false) =>
      read(scope, "sideChats.list", (tx) =>
        Effect.gen(function* () {
          const links = yield* readSideChatLinks(
            tx,
            scope,
            and(
              includeDelegated ? undefined : isNull(sideChats.delegation),
              filter &&
                or(
                  filter.chats ? isNotNull(sideChats.workspaceSessionId) : undefined,
                  inArray(sideChats.taskId, sqliteValues(filter.taskIds)),
                ),
            ),
          );
          const visible = links.filter((link) => !staged.has(link.id));
          const records = yield* readSideChatRecords(tx, scope, visible);
          return records.map((record, index) =>
            visible[index]?.delegation ? { ...record, delegated: true as const } : record,
          );
        }),
      ),
    accept: (input) =>
      write(input, "sideChats.accept", (tx) =>
        Effect.gen(function* () {
          const link = yield* getLink(tx, input);
          if (!(yield* acceptSideChat(tx, link, input.firstMessageId, input.copy))) return false;
          yield* tx.afterCommit(
            Effect.sync(() => {
              staged.delete(input.id);
            }),
          );
          yield* publishSideChatRecords(tx, input, [yield* getLink(tx, input)], publish);
          return true;
        }),
      ),
    setTitle: (input) =>
      write(input, "sideChats.setTitle", (tx) =>
        Effect.gen(function* () {
          const link = yield* getNonDelegatedLink(tx, input);
          const chat = yield* getRecord(tx, link);
          const { action, title } = input;
          if (!chat.used || chat.readOnly) {
            if (action === "automatic") return;
            return yield* new HostValidationError({
              field: "id",
              message: "Open an editable side chat with a sent message to change its name.",
            });
          }
          const current = chat.kind === "task_session" ? chat.title : displayTitle(chat.record);
          if (action !== "rename" && current !== input.expectedTitle) {
            if (action === "automatic") return;
            return yield* new HostValidationError({
              field: "title",
              message:
                "The side chat name changed during generation. Review it before trying again.",
            });
          }
          if (chat.kind === "task_session") {
            yield* tx.execute(
              (db) => db.update(sideChats).set({ taskTitle: title }).where(sideChatScope(input)),
              "sideChats.title",
            );
            chat.title = title;
          } else {
            if (action === "automatic" && chat.record.manualTitle) return;
            const update =
              action === "rename"
                ? { manualTitle: title }
                : { generatedTitle: title, manualTitle: null };
            yield* tx.execute(
              (db) =>
                db
                  .update(workspaceSessions)
                  .set(update)
                  .where(workspaceSessionScope(input.workspaceId, chat.record.id)),
              "sideChats.chatTitle",
            );
            chat.record = { ...chat.record, ...update };
          }
          yield* tx.afterCommit(Effect.sync(() => publish?.(input, input.id, chat)));
        }),
      ),
    publishWorkspaceUpdate: (scope, record) =>
      read(scope, "sideChats.workspaceUpdate", (tx) =>
        Effect.gen(function* () {
          const link = yield* readSideChatLink(tx, {
            ...scope,
            kind: "workspace_session",
            sessionId: record.id,
          });
          if (!link) return false;
          if (link.parent.kind !== "workspace_session") return yield* missingSideChat();
          if (!staged.has(link.id))
            publish?.(
              scope,
              link.id,
              {
                ...sideChatFields(link),
                kind: "workspace_session",
                parent: link.parent,
                record,
                readOnly: record.archivedAt !== null,
              },
              link.delegation ? link.child : undefined,
            );
          return true;
        }),
      ),
    publish: (ref) =>
      read(ref, "sideChats.publish", (tx) =>
        Effect.gen(function* () {
          const link = yield* getLink(tx, ref);
          const record = yield* getRecord(tx, link);
          if (!staged.has(ref.id))
            publish?.(ref, ref.id, record, link.delegation ? link.child : undefined);
        }),
      ),
    discard: (ref) =>
      write(ref, "sideChats.discard", (tx) =>
        Effect.gen(function* () {
          const link = yield* getNonDelegatedLink(tx, ref);
          if (!staged.has(ref.id)) yield* publishSideChatRemovals(tx, ref, [link], publish);
          yield* removeUnused(tx, link, onQueuesCleared);
        }),
      ),
  };
};
