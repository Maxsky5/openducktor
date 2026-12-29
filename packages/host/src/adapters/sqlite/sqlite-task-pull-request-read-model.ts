import { pullRequestSchema, TASK_CLOSED_STATE } from "@openducktor/contracts";
import { and, asc, desc, eq, inArray, isNotNull, isNull, ne, or } from "drizzle-orm";
import { Effect } from "effect";
import { pullRequestFromRow } from "./sqlite-task-delivery-rows";
import { taskTargetBranchFromRow, validateWithSchema } from "./sqlite-task-store-validation";
import {
  taskDirectMerges,
  taskPullRequests,
  tasks,
  type HostDatabaseSession,
} from "./sqlite-host-database-schema";

export const listPullRequestSyncCandidatesInDatabase = (
  session: HostDatabaseSession,
  workspaceId: string,
) =>
  Effect.gen(function* () {
    const rows = yield* session.execute(
      (db) =>
        db
          .select({
            task: {
              id: tasks.id,
              runnerId: tasks.runnerId,
              pendingRunnerId: tasks.pendingRunnerId,
              status: tasks.status,
              removeWorktreeOnClose: tasks.removeWorktreeOnClose,
            },
            pullRequest: taskPullRequests,
          })
          .from(tasks)
          .innerJoin(
            taskPullRequests,
            and(
              eq(taskPullRequests.workspaceId, tasks.workspaceId),
              eq(taskPullRequests.taskId, tasks.id),
            ),
          )
          .where(
            and(
              eq(tasks.workspaceId, workspaceId),
              ne(tasks.status, TASK_CLOSED_STATE),
              inArray(taskPullRequests.state, ["open", "draft"]),
            ),
          )
          .orderBy(desc(tasks.updatedAt), asc(tasks.id)),
      "sqliteTaskStore.listPullRequestSyncCandidates.selectTasks",
    );
    return yield* Effect.forEach(rows, ({ task, pullRequest }) =>
      validateWithSchema(pullRequestSchema, pullRequestFromRow(pullRequest), "pull request", {
        workspaceId,
        taskId: task.id,
      }).pipe(
        Effect.map((record) => ({
          ...task,
          pullRequest: record,
        })),
      ),
    );
  });

/**
 * Reads the open tasks that the pull request sync can link to a pull request of their branch: no
 * recorded direct merge, and no pull request or a closed one. A task without a runner never had a
 * worktree, so it has no branch.
 */
export const listPullRequestLinkCandidatesInDatabase = (
  session: HostDatabaseSession,
  workspaceId: string,
) =>
  Effect.gen(function* () {
    const rows = yield* session.execute(
      (db) =>
        db
          .select({
            id: tasks.id,
            runnerId: tasks.runnerId,
            pendingRunnerId: tasks.pendingRunnerId,
            targetBranch: tasks.targetBranch,
            targetRemote: tasks.targetRemote,
          })
          .from(tasks)
          .leftJoin(
            taskPullRequests,
            and(
              eq(taskPullRequests.workspaceId, tasks.workspaceId),
              eq(taskPullRequests.taskId, tasks.id),
            ),
          )
          .leftJoin(
            taskDirectMerges,
            and(
              eq(taskDirectMerges.workspaceId, tasks.workspaceId),
              eq(taskDirectMerges.taskId, tasks.id),
            ),
          )
          .where(
            and(
              eq(tasks.workspaceId, workspaceId),
              ne(tasks.status, TASK_CLOSED_STATE),
              isNotNull(tasks.runnerId),
              isNull(taskDirectMerges.taskId),
              or(isNull(taskPullRequests.taskId), eq(taskPullRequests.state, "closed_unmerged")),
            ),
          )
          .orderBy(desc(tasks.updatedAt), asc(tasks.id)),
      "sqliteTaskStore.listPullRequestLinkCandidates.selectTasks",
    );
    return yield* Effect.forEach(rows, (task) =>
      Effect.gen(function* () {
        const targetBranch = yield* taskTargetBranchFromRow(task, workspaceId);
        return {
          id: task.id,
          runnerId: task.runnerId,
          pendingRunnerId: task.pendingRunnerId,
          targetBranch: targetBranch ?? null,
        };
      }),
    );
  });
