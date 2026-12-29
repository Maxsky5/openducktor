import { createSqliteTaskPlacement } from "./sqlite-task-placement";
import { clearTaskSideChats, type SideChatPublisher } from "./sqlite-side-chat-records";
import { listAgentSessionsForTasks } from "./sqlite-task-session-queries";
import type { ClearedQueues } from "../../ports/session-message-queue-store-port";
import { clearMessageQueues, taskQueuesFilter } from "./sqlite-session-message-queues";
import { resolveTaskWorkflow } from "./sqlite-task-workflow-versions";
import { searchTasksInDatabase } from "./sqlite-task-search";
import { latestWorkflowArtifactRows } from "./sqlite-task-workflow-artifact-queries";
import { HostValidationError } from "../../effect/host-errors";
import { Effect } from "effect";
import { errorMessage } from "../../effect/host-errors";
import type { TaskRecord, TaskStorePort } from "../../ports/task-repository-ports";
import {
  clearAgentSessionsByRoles,
  deleteAgentSession,
  recordAgentSessionActivity,
  updateAgentSessionModel,
  upsertAgentSession,
} from "./sqlite-task-agent-sessions";
import { findTaskRecord, getTaskRecord, listTasksInDatabase } from "./sqlite-task-card-read-model";
import { insertTaskFromCreateInput } from "./sqlite-task-create";
import { listArtifactsInDatabase, readArtifactInDatabase } from "./sqlite-task-artifact-queries";
import {
  createArtifactInDatabase,
  deleteArtifactInDatabase,
  renameArtifactInDatabase,
  replaceArtifactInDatabase,
} from "./sqlite-task-artifact-writes";
import { clearTaskArtifacts, clearWorkflowArtifacts } from "./sqlite-task-workflow-artifact-writes";
import { taskMetadata, taskDelivery, toMetadataArtifact } from "./sqlite-task-metadata-read-model";
import {
  listPullRequestLinkCandidatesInDatabase,
  listPullRequestSyncCandidatesInDatabase,
} from "./sqlite-task-pull-request-read-model";
import {
  listDirectMergeTaskIdsInDatabase,
  listTaskIdsInDatabase,
  requireTaskRow,
  taskReferenceCandidates,
  mergeCandidates,
} from "./sqlite-task-queries";
import {
  type SqliteTaskRepositoryContextProvider,
  type SqliteTaskRepositoryContext,
} from "./sqlite-task-repository-context";
import {
  applyTaskPatch,
  deleteTasks,
  setDirectMergeRecord,
  setPullRequestRecord,
} from "./sqlite-task-writes";
import { commitTaskMutation, type TaskMutationResult } from "./sqlite-task-mutation";
import { createSqliteTaskWorkflowMutations } from "./sqlite-task-workflow-mutations";

const readyTaskStoreHealth = (databasePath: string) => ({
  category: "healthy" as const,
  status: "ready" as const,
  isReady: true,
  detail: "The host database is ready.",
  databasePath,
});
const blockingTaskStoreHealth = (detail: string) => ({
  category: "database_unavailable" as const,
  status: "blocking" as const,
  isReady: false,
  detail,
  databasePath: null,
});

/** The result of a mutation that changed or removed these artifacts of a task. */
const artifactMutation = <A>(
  taskId: string,
  value: A,
  artifactIds: string[],
  removedArtifactIds: string[] = [],
): TaskMutationResult<A> => ({
  value,
  taskId,
  artifactChanges: artifactIds.length > 0 ? [{ taskId, artifactIds, removedArtifactIds }] : [],
});

export type CreateSqliteTaskRepositoryInput = {
  publishSideChat?: SideChatPublisher | undefined;
  onSessionsCleared?:
    | ((scope: { workspaceId: string; taskId: string; roles?: string[] }) => void)
    | undefined;
  onQueuesCleared?: ((result: ClearedQueues) => void) | undefined;
  contextProvider: SqliteTaskRepositoryContextProvider;
  now?: () => Date;
};

export const createSqliteTaskRepository = ({
  contextProvider: withDatabase,
  publishSideChat,
  onSessionsCleared,
  onQueuesCleared,
  now = () => new Date(),
}: CreateSqliteTaskRepositoryInput): TaskStorePort => {
  const withReadDatabase = <A>(
    input: { workspaceId: string },
    operation: string,
    use: (context: SqliteTaskRepositoryContext) => Effect.Effect<A, unknown>,
  ) =>
    withDatabase(input, operation, (context) =>
      context.session.readTransaction(operation, (session) => use({ ...context, session })),
    );
  const mutate = <A, E>(
    input: { workspaceId: string },
    operation: string,
    use: (context: SqliteTaskRepositoryContext) => Effect.Effect<TaskMutationResult<A>, E>,
  ) =>
    withDatabase(input, operation, (context) =>
      commitTaskMutation(context, operation, (session) => use({ ...context, session })),
    );
  return {
    listArtifacts: (input) =>
      withReadDatabase(input, "sqliteTaskRepository.listArtifacts", ({ session, workspaceId }) =>
        Effect.gen(function* () {
          yield* requireTaskRow(session, workspaceId, input.taskId);
          return yield* listArtifactsInDatabase(session, workspaceId, input.taskId);
        }),
      ),
    readArtifact: (input) =>
      withReadDatabase(input, "sqliteTaskRepository.readArtifact", ({ session, workspaceId }) =>
        Effect.gen(function* () {
          yield* requireTaskRow(session, workspaceId, input.taskId);
          return yield* readArtifactInDatabase(session, workspaceId, input);
        }),
      ),
    createArtifact: (input) =>
      mutate(
        input,
        "sqliteTaskRepository.createArtifact",
        ({ session, workspaceId, taskWorkflows }) =>
          createArtifactInDatabase(session, workspaceId, input, now(), taskWorkflows).pipe(
            Effect.map((value) => artifactMutation(input.taskId, value, [value.artifactId])),
          ),
      ),
    renameArtifact: (input) =>
      mutate(
        input,
        "sqliteTaskRepository.renameArtifact",
        ({ session, workspaceId, taskWorkflows }) =>
          renameArtifactInDatabase(session, workspaceId, input, now(), taskWorkflows).pipe(
            Effect.map((value) => artifactMutation(input.taskId, value, [value.artifactId])),
          ),
      ),
    replaceArtifact: (input) =>
      mutate(
        input,
        "sqliteTaskRepository.replaceArtifact",
        ({ session, workspaceId, taskWorkflows }) =>
          replaceArtifactInDatabase(session, workspaceId, input, now(), taskWorkflows).pipe(
            Effect.map((value) => artifactMutation(input.taskId, value, [value.artifactId])),
          ),
      ),
    deleteArtifact: (input) =>
      mutate(
        input,
        "sqliteTaskRepository.deleteArtifact",
        ({ session, workspaceId, taskWorkflows }) =>
          deleteArtifactInDatabase(session, workspaceId, input, taskWorkflows).pipe(
            Effect.map((value) =>
              artifactMutation(input.taskId, value, [input.artifactId], [input.artifactId]),
            ),
          ),
      ),
    clearAgentSessionsByRoles: (input) =>
      mutate(input, "sqliteTaskRepository.clearAgentSessionsByRoles", ({ session, workspaceId }) =>
        clearAgentSessionsByRoles(
          session,
          workspaceId,
          input,
          now(),
          onQueuesCleared,
          publishSideChat,
        ).pipe(
          Effect.tap(() => session.afterCommit(Effect.sync(() => onSessionsCleared?.(input)))),
          Effect.map((value) => ({ value, taskId: input.taskId })),
        ),
      ),
    deleteAgentSession: (input) =>
      mutate(input, "sqliteTaskRepository.deleteAgentSession", ({ session, workspaceId }) =>
        deleteAgentSession(session, workspaceId, input, now(), onQueuesCleared).pipe(
          Effect.map((value) => ({ value, taskId: input.taskId })),
        ),
      ),
    clearWorkflowArtifacts: (input) =>
      mutate(input, "sqliteTaskRepository.clearWorkflowArtifacts", ({ session, workspaceId }) =>
        clearWorkflowArtifacts(session, workspaceId, input.taskId, input.codes).pipe(
          Effect.map((artifactIds) =>
            artifactMutation(input.taskId, true, artifactIds, artifactIds),
          ),
        ),
      ),
    clearTaskArtifacts: (input) =>
      mutate(input, "sqliteTaskRepository.clearTaskArtifacts", ({ session, workspaceId }) =>
        clearTaskArtifacts(session, workspaceId, input.taskId).pipe(
          Effect.map((artifactIds) =>
            artifactMutation(input.taskId, true, artifactIds, artifactIds),
          ),
        ),
      ),
    createTask: (input) =>
      mutate(input, "sqliteTaskRepository.createTask", ({ session, workspaceId, taskWorkflows }) =>
        Effect.gen(function* () {
          const taskId = yield* insertTaskFromCreateInput({
            createdAt: now(),
            session,
            status: input.status,
            workflow: input.workflow,
            task: input.task,
            workspaceId,
          });
          const value = yield* getTaskRecord(session, workspaceId, taskId, taskWorkflows);
          return { value, taskId };
        }),
      ),
    deleteTask: (input) =>
      mutate(input, "sqliteTaskRepository.deleteTask", ({ session, workspaceId }) =>
        Effect.gen(function* () {
          yield* requireTaskRow(session, workspaceId, input.taskId);
          yield* clearMessageQueues(
            session,
            taskQueuesFilter(workspaceId, input.taskId),
            onQueuesCleared,
          );
          yield* clearTaskSideChats(session, input, publishSideChat);
          yield* deleteTasks(session, workspaceId, [input.taskId]);
          yield* session.afterCommit(Effect.sync(() => onSessionsCleared?.(input)));
          return { value: true, taskId: input.taskId, removed: true };
        }),
      ),
    diagnoseRepoStore(input) {
      return withDatabase(input, "sqliteTaskRepository.diagnoseRepoStore", ({ databasePath }) =>
        Effect.succeed(readyTaskStoreHealth(databasePath)),
      ).pipe(Effect.catch((cause) => Effect.succeed(blockingTaskStoreHealth(errorMessage(cause)))));
    },
    findTask: (input) =>
      withReadDatabase(
        input,
        "sqliteTaskRepository.findTask",
        ({ session, workspaceId, taskWorkflows }) =>
          findTaskRecord(session, workspaceId, input.taskId, taskWorkflows),
      ),
    listTaskReferences: (input) =>
      withReadDatabase(
        input,
        "sqliteTaskRepository.listTaskReferences",
        ({ session, workspaceId }) => taskReferenceCandidates(session, workspaceId),
      ),
    getTask: (input) =>
      withReadDatabase(
        input,
        "sqliteTaskRepository.getTask",
        ({ session, workspaceId, taskWorkflows }) =>
          getTaskRecord(session, workspaceId, input.taskId, taskWorkflows),
      ),
    getTaskMetadata: (input) =>
      withReadDatabase(
        input,
        "sqliteTaskRepository.getTaskMetadata",
        ({ session, workspaceId, taskWorkflows }) =>
          Effect.gen(function* () {
            const row = yield* requireTaskRow(session, workspaceId, input.taskId);
            return yield* taskMetadata(
              session,
              row,
              yield* resolveTaskWorkflow(session, taskWorkflows, row),
              input.rootsOnly ? input : undefined,
            );
          }),
      ),
    listDirectMergeTaskIds: (input) =>
      withReadDatabase(
        input,
        "sqliteTaskRepository.listDirectMergeTaskIds",
        ({ session, workspaceId }) => listDirectMergeTaskIdsInDatabase(session, workspaceId),
      ),
    listPullRequestSyncCandidates: (input) =>
      withReadDatabase(
        input,
        "sqliteTaskRepository.listPullRequestSyncCandidates",
        ({ session, workspaceId }) => listPullRequestSyncCandidatesInDatabase(session, workspaceId),
      ),
    listPullRequestLinkCandidates: (input) =>
      withReadDatabase(
        input,
        "sqliteTaskRepository.listPullRequestLinkCandidates",
        ({ session, workspaceId }) => listPullRequestLinkCandidatesInDatabase(session, workspaceId),
      ),
    listAgentSessionsForTasks: (input) =>
      input.taskIds.length === 0
        ? Effect.succeed([])
        : withReadDatabase(
            input,
            "sqliteTaskRepository.listAgentSessionsForTasks",
            ({ session, workspaceId }) => listAgentSessionsForTasks(session, workspaceId, input),
          ),
    listTaskIds: (input) =>
      withReadDatabase(input, "sqliteTaskRepository.listTaskIds", ({ session, workspaceId }) =>
        listTaskIdsInDatabase(session, workspaceId, input.runnerId),
      ),
    getTaskDelivery: (input) =>
      withReadDatabase(input, "sqliteTaskRepository.getTaskDelivery", ({ session, workspaceId }) =>
        taskDelivery(session, workspaceId, input.taskId),
      ),
    getWorkflowArtifact: (input) =>
      withReadDatabase(
        input,
        "sqliteTaskRepository.getWorkflowArtifact",
        ({ session, workspaceId, taskWorkflows }) =>
          Effect.gen(function* () {
            const task = yield* requireTaskRow(session, workspaceId, input.taskId);
            const workflow = yield* resolveTaskWorkflow(session, taskWorkflows, task);
            if (!workflow.artifact(input.code))
              return yield* new HostValidationError({
                field: "code",
                message: `Unknown workflow artifact ${input.code}. Use one of ${workflow.definition.artifacts.map(({ id }) => id).join(", ")}.`,
                details: { code: input.code },
              });
            const [artifact] = yield* latestWorkflowArtifactRows(
              session,
              workspaceId,
              input.taskId,
              [input.code],
            );
            return artifact ? toMetadataArtifact(artifact) : { markdown: "" };
          }),
      ),
    listMergeCandidates: (input) =>
      withReadDatabase(
        input,
        "sqliteTaskRepository.listMergeCandidates",
        ({ session, workspaceId, taskWorkflows }) =>
          mergeCandidates(session, workspaceId, taskWorkflows),
      ),
    searchTasks: (input) =>
      withReadDatabase(
        input,
        "sqliteTaskRepository.searchTasks",
        ({ session, workspaceId, taskWorkflows }) =>
          searchTasksInDatabase(session, workspaceId, input, taskWorkflows),
      ),
    listTasks: (input) =>
      withReadDatabase(
        input,
        "sqliteTaskRepository.listTasks",
        ({ session, workspaceId, taskWorkflows }) =>
          listTasksInDatabase(session, workspaceId, input, now, taskWorkflows),
      ),
    ...createSqliteTaskPlacement(withDatabase),
    setDirectMerge: (input) =>
      mutate(input, "sqliteTaskRepository.setDirectMerge", ({ session, workspaceId }) =>
        Effect.gen(function* () {
          yield* requireTaskRow(session, workspaceId, input.taskId);
          const value = yield* setDirectMergeRecord(session, workspaceId, {
            ...input,
            updatedAt: now(),
          });
          return { value, taskId: input.taskId };
        }),
      ),
    setPullRequest: (input) =>
      mutate(input, "sqliteTaskRepository.setPullRequest", ({ session, workspaceId }) =>
        Effect.gen(function* () {
          yield* requireTaskRow(session, workspaceId, input.taskId);
          const value = yield* setPullRequestRecord(session, workspaceId, {
            ...input,
            updatedAt: now(),
          });
          return { value, taskId: input.taskId };
        }),
      ),
    ...createSqliteTaskWorkflowMutations({
      contextProvider: withDatabase,
      now,
      onQueuesCleared,
      publishSideChat,
    }),
    updateTask: (input) =>
      mutate(input, "sqliteTaskRepository.updateTask", ({ session, workspaceId, taskWorkflows }) =>
        Effect.gen(function* () {
          const { task: value, changed } = yield* applyTaskPatch(
            session,
            workspaceId,
            input,
            now(),
            taskWorkflows,
          );
          const result: TaskMutationResult<TaskRecord> = { value };
          if (changed) result.taskId = input.taskId;
          return result;
        }),
      ),
    recordAgentSessionActivity: (input) =>
      mutate(input, "sqliteTaskRepository.recordAgentSessionActivity", ({ session, workspaceId }) =>
        recordAgentSessionActivity(session, workspaceId, input, publishSideChat).pipe(
          Effect.map((value) => {
            const result: TaskMutationResult<typeof value> = { value };
            if (value !== null) result.taskId = value.taskId;
            return result;
          }),
        ),
      ),
    upsertAgentSession: (input) =>
      mutate(input, "sqliteTaskRepository.upsertAgentSession", ({ session, workspaceId }) =>
        upsertAgentSession(session, workspaceId, input, now(), onQueuesCleared).pipe(
          Effect.map((value) => ({ value, taskId: input.taskId })),
        ),
      ),
    updateAgentSessionModel: (input) =>
      mutate(input, "sqliteTaskRepository.updateAgentSessionModel", ({ session, workspaceId }) =>
        updateAgentSessionModel(session, workspaceId, input, now(), publishSideChat).pipe(
          Effect.map((value) => ({ value, taskId: input.taskId })),
        ),
      ),
  };
};
