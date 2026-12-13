import type { TaskAgentSessions } from "@openducktor/contracts";
import { and, eq, inArray } from "drizzle-orm";
import { Effect } from "effect";
import { HostResourceError } from "../../effect/host-errors";
import type { TaskStorePort } from "../../ports/task-repository-ports";
import { sideChats, tasks, type HostDatabaseSession } from "./sqlite-host-database-schema";
import { sqliteValues } from "./sqlite-parameters";
import {
  indexTaskSideChats,
  readSideChatLinks,
  groupSideChatLinksByTask,
} from "./sqlite-side-chat-links";
import { readTaskSessionsForTasks } from "./sqlite-task-relations";
import type { SqliteTaskStoreReadError } from "./sqlite-task-store-errors";

export const listAgentSessionsForTasks = (
  session: HostDatabaseSession,
  workspaceId: string,
  input: Parameters<TaskStorePort["listAgentSessionsForTasks"]>[0],
): Effect.Effect<TaskAgentSessions[], SqliteTaskStoreReadError> =>
  Effect.gen(function* () {
    const rows = yield* session.execute(
      (database) =>
        database
          .select({
            id: tasks.id,
          })
          .from(tasks)
          .where(
            and(eq(tasks.workspaceId, workspaceId), inArray(tasks.id, sqliteValues(input.taskIds))),
          ),
      "sqliteTaskRepository.listAgentSessionsForTasks.selectTasks",
      { taskIds: input.taskIds },
    );
    const rowsByTaskId = new Map(rows.map((row) => [row.id, row]));
    const sessionsByTask = yield* readTaskSessionsForTasks(session, workspaceId, input.taskIds);
    const links = input.rootsOnly
      ? yield* readSideChatLinks(
          session,
          input,
          inArray(sideChats.taskId, sqliteValues(input.taskIds)),
        )
      : [];
    const linksByTask = groupSideChatLinksByTask(links);
    const results: TaskAgentSessions[] = [];
    for (const taskId of input.taskIds) {
      const row = rowsByTaskId.get(taskId);
      if (!row) {
        return yield* new HostResourceError({
          resource: "task",
          operation: "sqliteTaskRepository.listAgentSessionsForTasks",
          message: `Task not found: ${taskId}`,
          details: { workspaceId, taskId },
        });
      }
      const records = sessionsByTask.get(row.id) ?? [];
      const taskLinks = linksByTask.get(taskId);
      results.push({
        taskId,
        agentSessions: taskLinks
          ? indexTaskSideChats(taskLinks, { ...input, taskId }, records).roots()
          : records,
      });
    }
    return results;
  });
