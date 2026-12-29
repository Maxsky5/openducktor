import { sqliteValues } from "./sqlite-parameters";
import type { SourceIssueReference } from "@openducktor/contracts";
import { and, eq, inArray } from "drizzle-orm";
import { Effect } from "effect";
import type { TaskRecord } from "../../ports/task-repository-ports";
import type { IssueImportStorePort } from "../../ports/issue-import-store-port";
import { commitTaskMutation } from "./sqlite-task-mutation";
import { getTaskRecord } from "./sqlite-task-card-read-model";
import { insertTaskFromCreateInput } from "./sqlite-task-create";
import type { SqliteTaskRepositoryContextProvider } from "./sqlite-task-repository-context";
import { type HostDatabaseSession, taskIssueLinks, tasks } from "./sqlite-host-database-schema";

const linkedTask = (
  session: HostDatabaseSession,
  workspaceId: string,
  source: SourceIssueReference,
) =>
  session
    .execute(
      (db) =>
        db
          .select({ id: taskIssueLinks.taskId })
          .from(taskIssueLinks)
          .where(
            and(
              eq(taskIssueLinks.workspaceId, workspaceId),
              eq(taskIssueLinks.providerId, source.providerId),
              eq(taskIssueLinks.providerScope, source.scope),
              eq(taskIssueLinks.externalId, source.sourceId),
            ),
          )
          .limit(1),
      "sqliteIssueImportStore.linkedTask",
    )
    .pipe(Effect.map((rows) => rows[0]?.id));

export const createSqliteIssueImportStore = ({
  contextProvider: withDatabase,
}: {
  contextProvider: SqliteTaskRepositoryContextProvider;
}): IssueImportStorePort => {
  return {
    getSourceIssue: (input) =>
      withDatabase(input, "sqliteIssueImportStore.getSourceIssue", ({ session, workspaceId }) =>
        session
          .execute(
            (db) =>
              db
                .select({
                  providerId: taskIssueLinks.providerId,
                  scope: taskIssueLinks.providerScope,
                  sourceId: taskIssueLinks.externalId,
                  number: taskIssueLinks.displayNumber,
                  url: taskIssueLinks.url,
                  description: tasks.description,
                })
                .from(taskIssueLinks)
                .innerJoin(
                  tasks,
                  and(
                    eq(tasks.workspaceId, taskIssueLinks.workspaceId),
                    eq(tasks.id, taskIssueLinks.taskId),
                  ),
                )
                .where(
                  and(
                    eq(taskIssueLinks.workspaceId, workspaceId),
                    eq(taskIssueLinks.taskId, input.taskId),
                  ),
                )
                .limit(1),
            "sqliteIssueImportStore.getSourceIssue.query",
          )
          .pipe(Effect.map((rows) => rows[0])),
      ),
    findLinkedTaskIds: (input) =>
      input.sourceIds.length === 0
        ? Effect.succeed({})
        : withDatabase(
            input,
            "sqliteIssueImportStore.findLinkedTaskIds",
            ({ session, workspaceId }) =>
              session
                .execute(
                  (db) =>
                    db
                      .select({ id: taskIssueLinks.taskId, sourceId: taskIssueLinks.externalId })
                      .from(taskIssueLinks)
                      .where(
                        and(
                          eq(taskIssueLinks.workspaceId, workspaceId),
                          eq(taskIssueLinks.providerId, input.providerId),
                          eq(taskIssueLinks.providerScope, input.scope),
                          inArray(taskIssueLinks.externalId, sqliteValues(input.sourceIds)),
                        ),
                      ),
                  "sqliteIssueImportStore.findLinkedTaskIds.query",
                )
                .pipe(
                  Effect.map((rows) =>
                    Object.fromEntries(rows.map((row) => [row.sourceId, row.id])),
                  ),
                ),
          ),
    createImportedTask: (input) =>
      withDatabase(input, "sqliteIssueImportStore.createImportedTask", (context) =>
        commitTaskMutation<
          { outcome: "created"; task: TaskRecord } | { outcome: "duplicate"; taskId: string },
          unknown
        >(context, "sqliteIssueImportStore.createImportedTask", (session) =>
          Effect.gen(function* () {
            const existing = yield* linkedTask(session, context.workspaceId, input.sourceIssue);
            if (existing) return { value: { outcome: "duplicate" as const, taskId: existing } };
            const taskId = yield* insertTaskFromCreateInput({
              createdAt: new Date(),
              session,
              status: input.status,
              workflow: input.workflow,
              task: input.task,
              workspaceId: context.workspaceId,
            });
            yield* session.execute(
              (db) =>
                db.insert(taskIssueLinks).values({
                  workspaceId: context.workspaceId,
                  taskId,
                  providerId: input.sourceIssue.providerId,
                  providerScope: input.sourceIssue.scope,
                  externalId: input.sourceIssue.sourceId,
                  displayNumber: input.sourceIssue.number,
                  url: input.sourceIssue.url,
                }),
              "sqliteIssueImportStore.createImportedTask.link",
            );
            const task = yield* getTaskRecord(
              session,
              context.workspaceId,
              taskId,
              context.taskWorkflows,
            );
            return { value: { outcome: "created" as const, task }, taskId };
          }),
        ),
      ),
  };
};
