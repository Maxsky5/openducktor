import { sideChats } from "./sqlite-host-database-schema";
import { indexTaskSideChats, readSideChatLinks } from "./sqlite-side-chat-links";
import {
  pullRequestSchema,
  directMergeRecordSchema,
  type TaskMetadataArtifact,
  type TaskMetadataPayload,
  taskMetadataPayloadSchema,
} from "@openducktor/contracts";
import { Effect } from "effect";
import { z } from "zod";
import { and, eq } from "drizzle-orm";
import { taskTargetBranchFromRow, validateWithSchema } from "./sqlite-task-store-validation";
import { readTaskSessions } from "./sqlite-task-relations";
import {
  latestWorkflowArtifactRows,
  type WorkflowArtifactRow,
} from "./sqlite-task-workflow-artifact-queries";
import type { SqliteTaskStoreReadError } from "./sqlite-task-store-errors";
import type { TaskWorkflow } from "@openducktor/workflows";
import {
  type TaskRow,
  type HostDatabaseSession,
  taskDirectMerges,
  taskPullRequests,
  tasks,
} from "./sqlite-host-database-schema";
import {
  directMergeFromRow,
  directMergeOfTask,
  pullRequestFromRow,
  pullRequestOfTask,
} from "./sqlite-task-delivery-rows";
import { taskNotFoundError } from "./sqlite-task-queries";

export const taskMetadata = (
  session: HostDatabaseSession,
  row: TaskRow,
  workflow: TaskWorkflow,
  roots?: { workspaceId: string; taskId: string },
): Effect.Effect<TaskMetadataPayload, SqliteTaskStoreReadError> =>
  Effect.gen(function* () {
    const artifacts: Record<string, TaskMetadataArtifact> = {};
    const artifactRows = yield* latestWorkflowArtifactRows(
      session,
      row.workspaceId,
      row.id,
      workflow.definition.artifacts.map(({ id }) => id),
    );
    const artifactsByCode = new Map(
      artifactRows.map((artifactRow) => [artifactRow.code, artifactRow]),
    );
    for (const { id: code } of workflow.definition.artifacts) {
      const artifactRow = artifactsByCode.get(code);
      if (artifactRow) artifacts[code] = toMetadataArtifact(artifactRow);
    }
    const records = yield* readTaskSessions(session, row.workspaceId, row.id);
    const agentSessions = roots
      ? indexTaskSideChats(
          yield* readSideChatLinks(session, roots, eq(sideChats.taskId, row.id)),
          roots,
          records,
        ).roots()
      : records;
    const delivery = yield* taskDelivery(session, row.workspaceId, row.id);
    const targetBranch = yield* taskTargetBranchFromRow(row, row.workspaceId);
    return yield* validateWithSchema(
      taskMetadataPayloadSchema,
      {
        agentSessions,
        artifacts,
        ...delivery,
        targetBranch,
      },
      "task metadata read model",
      { taskId: row.id },
    );
  });

export const taskDelivery = (session: HostDatabaseSession, workspaceId: string, taskId: string) =>
  Effect.gen(function* () {
    const [row] = yield* session.execute(
      (database) =>
        database
          .select({ pullRequest: taskPullRequests, directMerge: taskDirectMerges })
          .from(tasks)
          .leftJoin(taskPullRequests, pullRequestOfTask)
          .leftJoin(taskDirectMerges, directMergeOfTask)
          .where(and(eq(tasks.workspaceId, workspaceId), eq(tasks.id, taskId))),
      "sqliteTaskStore.taskMetadata.selectDelivery",
    );
    if (!row) return yield* taskNotFoundError(workspaceId, taskId);
    return yield* validateWithSchema(
      z.object({
        pullRequest: pullRequestSchema.optional(),
        directMerge: directMergeRecordSchema.optional(),
      }),
      {
        pullRequest: row.pullRequest ? pullRequestFromRow(row.pullRequest) : undefined,
        directMerge: row.directMerge ? directMergeFromRow(row.directMerge) : undefined,
      },
      "task delivery",
      { taskId },
    );
  });

export const toMetadataArtifact = (row: WorkflowArtifactRow): TaskMetadataArtifact => {
  const artifact: TaskMetadataArtifact = {
    markdown: row.markdown,
    revision: row.revision,
    updatedAt: row.updatedAt?.toISOString(),
  };
  if (row.verdict !== null) artifact.verdict = row.verdict;
  return artifact;
};
