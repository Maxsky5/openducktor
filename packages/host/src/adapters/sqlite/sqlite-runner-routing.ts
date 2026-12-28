import { and, eq } from "drizzle-orm";
import { Effect } from "effect";
import { toHostOperationError } from "../../effect/host-errors";
import { tasks, sideChats, workspaceSessions } from "./sqlite-host-database-schema";
import type { SqliteHostDatabaseProvider } from "./sqlite-task-repository-context";

export const createRunnerOwnerLookup =
  (database: SqliteHostDatabaseProvider) =>
  ({
    workspaceId,
    taskId,
    sessionId,
    sideChatId,
  }: {
    workspaceId: string;
    taskId?: string | undefined;
    sessionId?: string | undefined;
    sideChatId?: string | undefined;
  }) =>
    database("runner.owner", (session) =>
      Effect.gen(function* () {
        if (sideChatId) {
          const [chat] = yield* session.execute(
            (db) =>
              db
                .select({ taskId: sideChats.taskId, sessionId: sideChats.workspaceSessionId })
                .from(sideChats)
                .where(and(eq(sideChats.workspaceId, workspaceId), eq(sideChats.id, sideChatId))),
            "runner.childOwner",
          );
          taskId = chat?.taskId ?? undefined;
          sessionId = chat?.sessionId ?? undefined;
        }
        if (taskId) {
          const key = taskId;
          const [placement] = yield* session.execute(
            (db) =>
              db
                .select({ owner: tasks.runnerId, pending: tasks.pendingRunnerId })
                .from(tasks)
                .where(and(eq(tasks.workspaceId, workspaceId), eq(tasks.id, key))),
            "runner.taskOwner",
          );
          return placement?.owner ?? placement?.pending ?? null;
        }
        if (sessionId) {
          const key = sessionId;
          const [chat] = yield* session.execute(
            (db) =>
              db
                .select({ runnerId: workspaceSessions.runnerId })
                .from(workspaceSessions)
                .where(
                  and(
                    eq(workspaceSessions.workspaceId, workspaceId),
                    eq(workspaceSessions.id, key),
                  ),
                ),
            "runner.workspaceOwner",
          );
          return chat?.runnerId ?? null;
        }
        return null;
      }),
    ).pipe(Effect.mapError((error) => toHostOperationError(error, "runner.owner")));

export const pendingTasksForRunner = (database: SqliteHostDatabaseProvider) => (runnerId: string) =>
  database("runner.pendingTasks", (session) =>
    session.execute(
      (db) =>
        db
          .select({ workspaceId: tasks.workspaceId, taskId: tasks.id })
          .from(tasks)
          .where(eq(tasks.pendingRunnerId, runnerId)),
      "runner.pendingTasks",
    ),
  ).pipe(Effect.mapError((error) => toHostOperationError(error, "runner.pendingTasks")));
