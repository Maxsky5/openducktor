import { TASK_CLOSED_STATE } from "@openducktor/contracts";
import { and, asc, desc, eq, inArray, isNotNull, isNull, ne, sql } from "drizzle-orm";
import { Effect } from "effect";
import type {
  TaskOwnershipReader,
  TaskWorktreeDirectories,
} from "../../ports/task-repository-ports";
import type {
  LiveSessionRoot,
  WorkspaceSessionStoreScope,
  WorktreeOwnershipChat,
} from "../../ports/workspace-session-store-port";
import { repositoryScopeForSession } from "../../domain/workspace-sessions/workspace-session-role";
import { sqliteValues } from "./sqlite-parameters";
import {
  readActivation,
  delegationFields,
  workspaceDelegation,
  taskDelegation,
  taskHandoffMember,
} from "./sqlite-subagent-owners";
import { workspaceSideChat } from "./sqlite-side-chat-links";
import { parseSavedRuntimeKind } from "./sqlite-runtime-session-owners";
import type { SqliteTaskStoreDataError } from "./sqlite-task-store-errors";
import {
  readWorkspaceSet,
  type SqliteWorkspacesReadProvider,
} from "./sqlite-task-repository-context";
import {
  type HostDatabaseSession,
  taskSessions,
  runtimeHandoffs,
  tasks,
  sideChats,
} from "./sqlite-host-database-schema";
import { workspaceSessions } from "./sqlite-workspace-session-schema";

// Each read takes the workspaces that its caller admitted and reads all of them in one query.

/** Reads the saved chats of the workspaces, archived chats included. */
export const readWorktreeOwnershipChats = (
  session: HostDatabaseSession,
  workspaceIds: readonly string[],
  runnerId?: string,
) =>
  Effect.gen(function* () {
    const rows = yield* session.execute(
      (db) =>
        db
          .select({
            workspaceId: workspaceSessions.workspaceId,
            id: workspaceSessions.id,
            runtimeKind: workspaceSessions.runtimeKind,
            externalSessionId: workspaceSessions.externalSessionId,
            workingDirectory: workspaceSessions.workingDirectory,
            generatedTitle: workspaceSessions.generatedTitle,
            manualTitle: workspaceSessions.manualTitle,
            archivedAt: workspaceSessions.archivedAt,
            sideChatParentKey: sideChats.parentKey,
          })
          .from(workspaceSessions)
          .leftJoin(sideChats, workspaceSideChat)
          .where(
            and(
              inArray(workspaceSessions.workspaceId, sqliteValues(workspaceIds)),
              runnerId ? eq(workspaceSessions.runnerId, runnerId) : undefined,
            ),
          )
          .orderBy(asc(workspaceSessions.workspaceId), desc(workspaceSessions.updatedAt)),
      "workspaceSessionStore.worktreeOwners",
    );
    return yield* Effect.forEach(
      rows,
      ({
        sideChatParentKey,
        ...row
      }): Effect.Effect<WorktreeOwnershipChat, SqliteTaskStoreDataError> =>
        parseSavedRuntimeKind(row.runtimeKind).pipe(
          Effect.map((runtimeKind) => {
            const owner: WorktreeOwnershipChat = { ...row, runtimeKind };
            if (sideChatParentKey) owner.sideChatParentKey = sideChatParentKey;
            return owner;
          }),
        ),
    );
  });

/** Reads tasks with the trimmed working directories of their sessions. */
const readTaskWorktreeDirectories = (
  session: HostDatabaseSession,
  workspaceIds: readonly string[],
  includeClosedTasks: boolean,
  runnerId?: string,
) =>
  Effect.gen(function* () {
    const rows = yield* session.execute(
      (db) =>
        db
          .select({
            workspaceId: tasks.workspaceId,
            taskId: tasks.id,
            title: tasks.title,
            workingDirectory: taskSessions.workingDirectory,
          })
          .from(tasks)
          .leftJoin(
            taskSessions,
            and(eq(taskSessions.workspaceId, tasks.workspaceId), eq(taskSessions.taskId, tasks.id)),
          )
          .where(
            and(
              inArray(tasks.workspaceId, sqliteValues(workspaceIds)),
              runnerId
                ? sql`coalesce(${tasks.runnerId},${tasks.pendingRunnerId}) = ${runnerId}`
                : undefined,
              includeClosedTasks ? undefined : ne(tasks.status, TASK_CLOSED_STATE),
            ),
          )
          .orderBy(
            asc(tasks.workspaceId),
            asc(tasks.id),
            desc(taskSessions.startedAt),
            asc(taskSessions.position),
          ),
      "taskStore.worktreeOwners",
    );
    const byTask = new Map<string, TaskWorktreeDirectories & { workspaceId: string }>();
    for (const row of rows) {
      const key = JSON.stringify([row.workspaceId, row.taskId]);
      let task = byTask.get(key);
      if (!task) {
        task = {
          workspaceId: row.workspaceId,
          taskId: row.taskId,
          title: row.title,
          sessionDirectories: [],
        };
        byTask.set(key, task);
      }
      const directory = row.workingDirectory?.trim();
      if (directory) task.sessionDirectories.push(directory);
    }
    return [...byTask.values()];
  });

/** Reads the native conversations of active chats and of tasks that are not closed. */
export const readLiveSessionRoots = (
  session: HostDatabaseSession,
  workspaceIds: readonly string[],
) =>
  Effect.gen(function* () {
    const chats = yield* session.execute(
      (db) =>
        db
          .select({
            runnerId: workspaceSessions.runnerId,
            workspaceId: workspaceSessions.workspaceId,
            runtimeKind: workspaceSessions.runtimeKind,
            runtimeProfileId: workspaceSessions.runtimeProfileId,
            id: workspaceSessions.id,
            // The filter below drops chats without a native conversation.
            externalSessionId: sql<string>`${workspaceSessions.externalSessionId}`,
            workingDirectory: workspaceSessions.workingDirectory,
            roleSnapshotId: workspaceSessions.roleSnapshotId,
            ...delegationFields,
          })
          .from(workspaceSessions)
          .leftJoin(sideChats, workspaceDelegation)
          .where(
            and(
              inArray(workspaceSessions.workspaceId, sqliteValues(workspaceIds)),
              isNull(workspaceSessions.archivedAt),
              isNotNull(workspaceSessions.externalSessionId),
            ),
          )
          .orderBy(asc(workspaceSessions.workspaceId), desc(workspaceSessions.updatedAt)),
      "workspaceSessionStore.liveRoots.chats",
    );
    const taskRoots = yield* session.execute(
      (db) =>
        db
          .select({
            runnerId: taskSessions.runnerId,
            workspaceId: taskSessions.workspaceId,
            taskId: taskSessions.taskId,
            role: taskSessions.role,
            runtimeKind: taskSessions.runtimeKind,
            runtimeProfileId: taskSessions.runtimeProfileId,
            externalSessionId: taskSessions.externalSessionId,
            workingDirectory: taskSessions.workingDirectory,
            ...delegationFields,
          })
          .from(taskSessions)
          .leftJoin(runtimeHandoffs, taskHandoffMember)
          .leftJoin(sideChats, taskDelegation)
          .innerJoin(
            tasks,
            and(eq(tasks.workspaceId, taskSessions.workspaceId), eq(tasks.id, taskSessions.taskId)),
          )
          .where(
            and(
              inArray(taskSessions.workspaceId, sqliteValues(workspaceIds)),
              ne(tasks.status, TASK_CLOSED_STATE),
            ),
          )
          .orderBy(
            asc(taskSessions.workspaceId),
            asc(taskSessions.taskId),
            desc(taskSessions.startedAt),
            asc(taskSessions.position),
          ),
      "workspaceSessionStore.liveRoots.tasks",
    );
    const roots: LiveSessionRoot[] = [];
    for (const chat of chats) {
      const { workspaceId, runtimeKind, runtimeProfileId, externalSessionId, workingDirectory } =
        chat;
      const subagent = yield* readActivation(chat);
      roots.push({
        runnerId: chat.runnerId,
        sessionScope: {
          ...repositoryScopeForSession(workspaceId, chat.roleSnapshotId),
          ...(subagent && { subagent }),
        },
        runtimeKind: yield* parseSavedRuntimeKind(runtimeKind),
        runtimeProfileId,
        externalSessionId,
        workingDirectory,
      });
    }
    for (const row of taskRoots) {
      const {
        workspaceId,
        taskId,
        role,
        runtimeKind,
        runtimeProfileId,
        externalSessionId,
        workingDirectory,
      } = row;
      const subagent = yield* readActivation(row);
      roots.push({
        runnerId: row.runnerId,
        sessionScope: {
          kind: "workflow",
          workspaceId,
          taskId,
          role,
          ...(subagent && { subagent }),
        },
        runtimeKind: yield* parseSavedRuntimeKind(runtimeKind),
        runtimeProfileId,
        externalSessionId,
        workingDirectory,
      });
    }
    return roots;
  });

/** Reads the tasks that can own a worktree. Removal reads them in every registered state. */
export const createSqliteTaskOwnershipReader = (
  readWorkspaces: SqliteWorkspacesReadProvider,
): TaskOwnershipReader => {
  const read = (
    workspaces: readonly WorkspaceSessionStoreScope[],
    access: "administrative" | "ownership",
    includeClosedTasks: boolean,
    operation: string,
    runnerId?: string,
  ) =>
    readWorkspaceSet(readWorkspaces, workspaces, access, operation, (context) =>
      readTaskWorktreeDirectories(
        context.session,
        context.workspaceIds,
        includeClosedTasks,
        runnerId,
      ),
    );
  return {
    listTaskDirectoriesForWorktreeOwnership: ({ workspaces, runnerId }) =>
      read(workspaces, "administrative", true, "taskStore.worktreeClaims", runnerId),
    listOpenTasksForWorktreeOwnership: ({ workspaces, runnerId }) =>
      read(workspaces, "ownership", false, "taskStore.worktreeOwners", runnerId),
  };
};
