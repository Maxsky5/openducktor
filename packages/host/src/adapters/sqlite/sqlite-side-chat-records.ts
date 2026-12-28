import {
  TASK_CLOSED_STATE,
  type AgentSessionRecord,
  type SideChat,
  type AgentChatRef,
  type SubagentLink,
  type WorkspaceRef,
} from "@openducktor/contracts";
import { and, eq, inArray, isNotNull, type SQL } from "drizzle-orm";
import { Effect } from "effect";
import { displayTitle } from "../../domain/workspace-sessions/workspace-session-title";
import { HostValidationError } from "../../effect/host-errors";
import type { SideChatRow } from "../../ports/side-chat-store-port";
import {
  type HostDatabaseSession,
  sideChats,
  tasks,
  workspaceSessions,
} from "./sqlite-host-database-schema";
import { sqliteValues } from "./sqlite-parameters";
import {
  indexTaskSideChats,
  readSideChatLinks,
  groupSideChatLinksByTask,
} from "./sqlite-side-chat-links";
import { readTaskSessionsForTasks } from "./sqlite-task-relations";
import { decodeWorkspaceSessions } from "./sqlite-workspace-session-reads";

export type SideChatPublisher = (
  scope: WorkspaceRef,
  id: string,
  record: SideChat | null,
  delegatedChild?: AgentChatRef,
  removedOwner?: string,
) => void;

export const subagentLinkOf = (record: SideChat, child: AgentChatRef): SubagentLink => {
  const state = record.readOnly ? { readOnly: true as const } : {};
  if (record.kind === "workspace_session" && child.kind === "workspace_session")
    return {
      ...state,
      kind: record.kind,
      child,
      parent: record.parent,
      record: record.record,
      subagentId: record.id,
      title: displayTitle(record.record),
    };
  if (record.kind === "task_session" && child.kind === "task_session")
    return {
      ...state,
      kind: record.kind,
      child,
      parent: record.parent,
      records: record.records,
      subagentId: record.id,
      title: record.title,
    };
  throw new Error("The subagent and its session have different owners.");
};

export const missingSideChat = () =>
  new HostValidationError({
    field: "id",
    message: "This side chat no longer exists. Reopen its parent session.",
  });

export const sideChatFields = ({ id, copy, firstMessageId }: SideChatRow) => ({
  id,
  used: firstMessageId !== null,
  copy: copy ? { partialHistory: copy.partialHistory } : undefined,
});

type UpdatedTask = { taskId: string; chains: ReadonlyMap<string, AgentSessionRecord[]> };

export const readSideChatRecords = (
  tx: HostDatabaseSession,
  scope: WorkspaceRef,
  links: readonly SideChatRow[],
  updated?: UpdatedTask,
) =>
  Effect.gen(function* () {
    const { workspaceId } = scope;
    const chatIds = links.flatMap(({ child }) =>
      child.kind === "workspace_session" ? [child.sessionId] : [],
    );
    const linksByTask = groupSideChatLinksByTask(links);
    const taskIds = [...linksByTask.keys()];
    const chats =
      chatIds.length === 0
        ? []
        : yield* tx.execute(
            (db) =>
              db
                .select()
                .from(workspaceSessions)
                .where(
                  and(
                    eq(workspaceSessions.workspaceId, workspaceId),
                    inArray(workspaceSessions.id, sqliteValues(chatIds)),
                  ),
                ),
            "sideChats.chats",
          );
    const owners = new Map(
      (yield* decodeWorkspaceSessions(tx, workspaceId, chats)).map((record) => [record.id, record]),
    );
    const statuses =
      taskIds.length === 0
        ? []
        : yield* tx.execute(
            (db) =>
              db
                .select({ taskId: tasks.id, status: tasks.status })
                .from(tasks)
                .where(
                  and(eq(tasks.workspaceId, workspaceId), inArray(tasks.id, sqliteValues(taskIds))),
                ),
            "sideChats.statuses",
          );
    const sessions = yield* readTaskSessionsForTasks(
      tx,
      workspaceId,
      updated ? taskIds.filter((id) => id !== updated.taskId) : taskIds,
    );
    const taskOwners = new Map(
      statuses.map(({ taskId, status }) => {
        const records =
          updated?.taskId === taskId
            ? updated.chains
            : indexTaskSideChats(
                linksByTask.get(taskId) ?? [],
                { ...scope, taskId },
                sessions.get(taskId) ?? [],
              ).chains;
        return [taskId, { readOnly: status === TASK_CLOSED_STATE, records }];
      }),
    );
    const result: SideChat[] = [];
    for (const link of links) {
      const { id, child, parent, taskTitle } = link;
      const fields = sideChatFields(link);
      if (child.kind === "workspace_session") {
        const record = owners.get(child.sessionId);
        if (!record || parent.kind !== "workspace_session") return yield* missingSideChat();
        result.push({
          ...fields,
          kind: child.kind,
          parent,
          record,
          readOnly: record.archivedAt !== null,
        });
      } else {
        const owner = taskOwners.get(child.taskId);
        const records = owner?.records.get(id);
        if (!owner || !records?.length || !taskTitle || parent.kind !== "task_session")
          return yield* missingSideChat();
        result.push({
          ...fields,
          kind: child.kind,
          parent,
          records,
          title: taskTitle,
          readOnly: owner.readOnly,
        });
      }
    }
    return result;
  });

export const publishSideChatRecords = (
  tx: HostDatabaseSession,
  scope: WorkspaceRef,
  links: readonly SideChatRow[],
  publish?: SideChatPublisher,
  updated?: UpdatedTask,
) =>
  Effect.gen(function* () {
    if (!publish || !links.length) return;
    const records = yield* readSideChatRecords(tx, scope, links, updated);
    yield* tx.afterCommit(
      Effect.sync(() => {
        records.forEach((record, index) => {
          const link = links[index]!;
          publish(scope, record.id, record, link.delegation ? link.child : undefined);
        });
      }),
    );
  });

export const publishSideChatRemovals = (
  tx: HostDatabaseSession,
  scope: WorkspaceRef,
  links: readonly SideChatRow[],
  publish?: SideChatPublisher,
) =>
  Effect.gen(function* () {
    if (!publish || !links.length) return;
    const { workspaceId } = scope;
    const rows = yield* tx.execute(
      (db) =>
        db
          .select({ id: sideChats.id, task: tasks.runnerId, chat: workspaceSessions.runnerId })
          .from(sideChats)
          .leftJoin(
            tasks,
            and(eq(tasks.workspaceId, sideChats.workspaceId), eq(tasks.id, sideChats.taskId)),
          )
          .leftJoin(
            workspaceSessions,
            and(
              eq(workspaceSessions.workspaceId, sideChats.workspaceId),
              eq(workspaceSessions.id, sideChats.workspaceSessionId),
            ),
          )
          .where(
            and(
              eq(sideChats.workspaceId, workspaceId),
              inArray(sideChats.id, sqliteValues(links.map((link) => link.id))),
            ),
          ),
      "sideChats.removedOwners",
    );
    yield* tx.afterCommit(
      Effect.sync(() => {
        const owners = new Map(rows.map((row) => [row.id, row.task ?? row.chat]));
        for (const link of links)
          publish(
            scope,
            link.id,
            null,
            link.delegation ? link.child : undefined,
            owners.get(link.id) ?? undefined,
          );
      }),
    );
  });

export const clearTaskSideChats = (
  tx: HostDatabaseSession,
  scope: WorkspaceRef & { taskId: string },
  publish?: SideChatPublisher,
  roles?: string[],
) =>
  Effect.gen(function* () {
    const filter = and(
      eq(sideChats.taskId, scope.taskId),
      roles ? inArray(sideChats.taskRole, sqliteValues(roles)) : undefined,
    );
    const removed = yield* readSideChatLinks(tx, scope, filter);
    if (!removed.length) return;
    yield* publishSideChatRemovals(tx, scope, removed, publish);
    yield* tx.execute(
      (db) => db.delete(sideChats).where(and(eq(sideChats.workspaceId, scope.workspaceId), filter)),
      "sideChats.clearTask",
    );
  });

export const readSubagents = (tx: HostDatabaseSession, scope: WorkspaceRef, filter?: SQL) =>
  Effect.gen(function* () {
    const links = yield* readSideChatLinks(tx, scope, and(isNotNull(sideChats.delegation), filter));
    const records = yield* readSideChatRecords(tx, scope, links);
    return records.map((record, index) => {
      const link = links[index]!;
      return {
        link: subagentLinkOf(record, link.child),
        delegation: link.delegation!,
        firstMessageId: link.firstMessageId,
        readOnly: record.readOnly,
      };
    });
  });
