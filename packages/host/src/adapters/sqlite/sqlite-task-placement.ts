import { and, eq, notExists } from "drizzle-orm";
import { Effect } from "effect";
import { HostValidationError } from "../../effect/host-errors";
import type { TaskStorePort } from "../../ports/task-repository-ports";
import { tasks, taskSessions } from "./sqlite-host-database-schema";
import type { SqliteTaskRepositoryContextProvider } from "./sqlite-task-repository-context";
import { requireTaskRow } from "./sqlite-task-queries";

export const createSqliteTaskPlacement = (
  withDatabase: SqliteTaskRepositoryContextProvider,
): Pick<TaskStorePort, "reserveTaskRunner" | "settleTaskRunner" | "releaseTaskRunner"> => ({
  reserveTaskRunner: (input) =>
    withDatabase(input, "task.reserveRunner", ({ session, workspaceId }) =>
      session.transaction("task.reserveRunner", (tx) =>
        Effect.gen(function* () {
          const row = yield* requireTaskRow(tx, workspaceId, input.taskId);
          if (row.runnerId === input.runnerId) return "owned" as const;
          if (row.runnerId !== null || row.pendingRunnerId !== null)
            return yield* new HostValidationError({
              field: "runnerId",
              message: row.runnerId
                ? "This task belongs to another runner. Use the original runner."
                : "A previous start is waiting for its runner. Reconnect that runner before starting again.",
            });
          yield* tx.execute(
            (db) =>
              db
                .update(tasks)
                .set({ pendingRunnerId: input.runnerId })
                .where(and(eq(tasks.workspaceId, workspaceId), eq(tasks.id, input.taskId))),
            "task.reserveRunner",
          );
          return "reserved" as const;
        }),
      ),
    ),
  settleTaskRunner: (input, outcome) =>
    withDatabase(input, "task.settleRunner", ({ session, workspaceId }) =>
      session.transaction("task.settleRunner", (tx) =>
        Effect.gen(function* () {
          const row = yield* requireTaskRow(tx, workspaceId, input.taskId);
          if (row.runnerId === input.runnerId) return false;
          if (row.pendingRunnerId !== input.runnerId)
            return yield* new HostValidationError({
              field: "runnerId",
              message:
                "Task placement changed before the runner reported its result. Refresh this task.",
            });
          const [saved] = yield* tx.execute(
            (db) =>
              db
                .update(tasks)
                .set({
                  pendingRunnerId: null,
                  runnerId: outcome === "prepared" ? input.runnerId : null,
                })
                .where(
                  and(
                    eq(tasks.workspaceId, workspaceId),
                    eq(tasks.id, input.taskId),
                    eq(tasks.pendingRunnerId, input.runnerId),
                  ),
                )
                .returning({ id: tasks.id }),
            "task.settleRunner",
          );
          return saved !== undefined;
        }),
      ),
    ),
  releaseTaskRunner: (input) =>
    withDatabase(input, "task.releaseRunner", ({ session, workspaceId }) =>
      session
        .execute(
          (db) =>
            db
              .update(tasks)
              .set({ runnerId: null })
              .where(
                and(
                  eq(tasks.workspaceId, workspaceId),
                  eq(tasks.id, input.taskId),
                  eq(tasks.runnerId, input.runnerId),
                  notExists(
                    db
                      .select({ taskId: taskSessions.taskId })
                      .from(taskSessions)
                      .where(
                        and(
                          eq(taskSessions.workspaceId, tasks.workspaceId),
                          eq(taskSessions.taskId, tasks.id),
                        ),
                      ),
                  ),
                ),
              )
              .returning({ id: tasks.id }),
          "task.releaseRunner",
        )
        .pipe(Effect.map((rows) => rows.length > 0)),
    ),
});
