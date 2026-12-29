import {
  type ExternalTaskSyncEvent,
  type TaskAutoCloseFailure,
  type WorkspaceRef,
  type TaskArtifactChange,
  type TaskEventCursor,
  externalTaskSyncEventSchema,
  type TaskCard,
  type TaskChangeSet,
  type TaskEventTaskSnapshot,
  type TaskEventStatusChange,
} from "@openducktor/contracts";
import { Effect, type Result } from "effect";
import { HostOperationError, type HostOperationErrorAggregate } from "../../../effect/host-errors";
import type { TaskEventStreamPort } from "../../../events/task-event-stream";
import type { WorkspaceSettingsService } from "../../workspaces/workspace-settings-service";
import type { SettingsConfigPort } from "../../../ports/settings-config-port";
import {
  collectTaskStatusChanges,
  collectTaskMutationChanges,
} from "../../../ports/task-status-changes";
import {
  createTaskMutationGates,
  type TaskMutationGates,
  type TaskMutationScope,
} from "../task-mutation-gates";
import { TaskMutationProgressFailure } from "../task-mutation-progress-failure";
import type {
  CommittedTaskStatusChange,
  CommittedTaskStatusChangeObserver,
  TaskMutationOperation,
} from "../task-mutation-operation";
import type { RepoPullRequestSyncResult, TaskService, TaskServiceError } from "../task-service";
import { runnerSyncFailure } from "./runner-sync-failure";
import { workspaceSyncSkip } from "./pull-request-sync-target";
import type { PullRequestSync, PullRequestSyncOpening } from "./pull-request-sync-target";
import type { TaskMergeDetectionService } from "../merge-detection/task-merge-detection-service";
import { syncedMergedTaskFailure } from "../support/close-synced-merged-task";
import {
  type CreateTaskSyncLoopInput,
  createTaskSyncLoop,
  type TaskSyncLoop,
} from "./task-sync-loop";

export type { TaskSyncLoopHandle } from "./task-sync-loop";
export type TaskSyncService = TaskSyncLoop & {
  runMutation: TaskMutationGates["runMutation"];
  runCleanup: TaskMutationGates["runCleanup"];
  /**
   * Runs a task mutation in the repository mutation gate. It reports each status change when it
   * commits, so a later failure or interruption keeps the report. `afterCommit` runs next in the
   * same gate turn.
   */
  runStatusMutation<A, E, R, B, E2, R2>(
    workspace: TaskMutationScope,
    operation: TaskMutationOperation,
    mutation: Effect.Effect<A, E, R>,
    afterCommit: (committed: {
      result: Result.Result<A, E>;
      statusChanges: TaskEventStatusChange[];
    }) => Effect.Effect<B, E2, R2>,
  ): Effect.Effect<B, E2, R | R2>;
  publishExternalTaskCreated(
    workspace: WorkspaceRef,
    taskSnapshot: TaskEventTaskSnapshot,
  ): Effect.Effect<void, HostOperationErrorAggregate>;
  publishTasksUpdated(
    workspace: WorkspaceRef,
    changes: TaskChangeSet,
    operation: TaskMutationOperation,
    statusChanges: readonly TaskEventStatusChange[],
    mutationFailure?: TaskServiceError,
    artifactChanges?: TaskArtifactChange[],
  ): Effect.Effect<TaskEventCursor, HostOperationErrorAggregate>;
  syncRepoPullRequests(
    workspaceId: string,
  ): Effect.Effect<RepoPullRequestSyncResult, TaskServiceError>;
};
type SkippedSync = Extract<RepoPullRequestSyncResult, { ran: false }>;
/** The task step of a sync, with the pass that the session step uses next. */
type SyncedTasks = Extract<RepoPullRequestSyncResult, { ran: true }> & {
  pass: PullRequestSync;
};
type TaskEventPublicationFailureBase = {
  operation: string;
  workspaceId: string;
  changes: TaskChangeSet;
  cause: unknown;
};
type TaskEventPublicationFailure =
  | (TaskEventPublicationFailureBase & {
      stage: "acceptance";
      event: ExternalTaskSyncEvent;
    })
  | (TaskEventPublicationFailureBase & { stage: "snapshot" });
export type TaskEventPublicationReporter = {
  report(failure: TaskEventPublicationFailure): Effect.Effect<void, never>;
};
export type CreateTaskSyncServiceInput = Omit<
  CreateTaskSyncLoopInput,
  "syncRepoPullRequests" | "settingsConfig" | "mergeDetection"
> & {
  eventIdFactory?: () => string;
  acceptNotificationInput?: ((event: ExternalTaskSyncEvent) => void) | undefined;
  /** Notifies the first failure of a merged task that the pull request sync could not close. */
  notifyAutoCloseBlocked?:
    | ((workspace: WorkspaceRef, failure: TaskAutoCloseFailure) => void)
    | undefined;
  mergeDetection: Pick<TaskMergeDetectionService, "runPass" | "recordAutoCloseFailures">;
  /** Reads the settings and the Git provider of one pull request sync of a workspace. */
  openPullRequestPass: (
    workspaceId: string,
  ) => Effect.Effect<PullRequestSyncOpening, TaskServiceError>;
  /** Links, refreshes, and archives the Workspace Sessions of the pass, after the tasks. */
  syncSessionPullRequests: (pass: PullRequestSync) => Effect.Effect<void, TaskServiceError>;
  observeStatusChanges?: CommittedTaskStatusChangeObserver | undefined;
  publicationReporter: TaskEventPublicationReporter;
  taskEventStream: TaskEventStreamPort;
  taskService: Pick<TaskService, "listTasks" | "repoPullRequestSyncDetailed">;
  settingsConfig: Pick<SettingsConfigPort, "readGlobalConfig" | "readWorkspaceCatalogSnapshot">;
  workspaceSettingsService: Pick<WorkspaceSettingsService, "getWorkspaceCatalog">;
};
/**
 * The operations that take the cleanup gate, so they run one at a time in a workspace. Reset
 * Implementation is an `apply-task-event`, so it can run while one of them removes worktrees.
 */
const CLEANUP_OPERATIONS: ReadonlySet<TaskMutationOperation> = new Set([
  "close-task",
  "complete-direct-merge",
  "delete-task",
  "direct-merge",
  "link-merged-pull-request",
  "repo-pull-request-sync",
  "reset-task",
]);
export const createTaskSyncService = ({
  eventIdFactory = () => crypto.randomUUID(),
  acceptNotificationInput,
  notifyAutoCloseBlocked,
  observeStatusChanges,
  openPullRequestPass,
  syncSessionPullRequests,
  intervalMs,
  logger,
  mergeDetection,
  onBackgroundFailure,
  publicationReporter,
  taskEventStream,
  taskService,
  settingsConfig,
  workspaceSettingsService,
}: CreateTaskSyncServiceInput): TaskSyncService => {
  const { runMutation, runCleanup } = createTaskMutationGates();
  const runStatusMutation: TaskSyncService["runStatusMutation"] = (
    workspace,
    operation,
    mutation,
    afterCommit,
  ) => {
    const commitAndPublish = collectTaskStatusChanges(
      collectTaskMutationChanges(mutation, (commits, statusChanges) => {
        const taskIds = [...new Set(commits.flatMap((commit) => commit.taskIds))];
        const publication =
          operation === "create-task"
            ? Effect.gen(function* () {
                const tasks = yield* taskService.listTasks({ ...workspace, taskIds });
                for (const task of tasks) yield* publishExternalTaskCreated(workspace, task);
              })
            : publishTasksUpdated(
                workspace,
                {
                  taskIds,
                  removedTaskIds: [...new Set(commits.flatMap((commit) => commit.removedTaskIds))],
                },
                operation,
                statusChanges,
                undefined,
                commits.flatMap((commit) => commit.artifactChanges),
              );
        return publication.pipe(
          Effect.asVoid,
          Effect.catch((failure) =>
            onBackgroundFailure(
              new HostOperationError({
                operation: "task.publish-interrupted-mutation",
                message: failure.message,
                cause: failure,
              }),
            ),
          ),
        );
      }),
      (statusChange, signal, metadata) => {
        const change: CommittedTaskStatusChange = {
          ...workspace,
          operation,
          statusChange,
          ...metadata,
        };
        if (signal !== undefined) change.signal = signal;
        observeStatusChanges?.(change);
      },
    ).pipe(Effect.flatMap(afterCommit));
    return CLEANUP_OPERATIONS.has(operation)
      ? runCleanup(workspace, commitAndPublish)
      : runMutation(workspace, commitAndPublish);
  };
  const publish = (
    event: ExternalTaskSyncEvent,
    operation: string,
    workspaceId: string,
    changes: TaskChangeSet,
    mutationFailure?: TaskServiceError,
  ): Effect.Effect<TaskEventCursor, HostOperationErrorAggregate> =>
    Effect.gen(function* () {
      const eventValidation = externalTaskSyncEventSchema.safeParse(event);
      const result = yield* Effect.result(
        eventValidation.success
          ? Effect.try({ try: () => taskEventStream.publish(event), catch: (cause) => cause })
          : Effect.fail(eventValidation.error),
      );
      if (result._tag === "Failure") {
        const failure: TaskEventPublicationFailure = {
          operation,
          workspaceId,
          changes,
          event,
          stage: "acceptance",
          cause: result.failure,
        };
        yield* publicationReporter.report(failure);
        return yield* publicationError(failure, mutationFailure);
      }
      return result.success;
    });
  const readBoardChanges = (workspaceId: string, taskIds: string[]) =>
    Effect.gen(function* () {
      const settings = yield* settingsConfig.readGlobalConfig();
      const doneVisibleDays = settings.kanban.doneVisibleDays;
      const cards =
        taskIds.length > 0 ? yield* taskService.listTasks({ workspaceId, taskIds }) : [];
      return { cards, doneVisibleDays };
    });
  const publishExternalTaskCreated: TaskSyncService["publishExternalTaskCreated"] = (
    { workspaceId },
    taskSnapshot,
  ) =>
    Effect.gen(function* () {
      const event = buildExternalTaskCreatedEvent(eventIdFactory, workspaceId, taskSnapshot);
      acceptNotificationInput?.(event);
      const changes = { taskIds: [taskSnapshot.id], removedTaskIds: [] };
      const board = yield* Effect.result(readBoardChanges(workspaceId, changes.taskIds));
      if (board._tag === "Failure") {
        const failure: TaskEventPublicationFailure = {
          operation: "create-task",
          workspaceId,
          changes,
          stage: "snapshot",
          cause: board.failure,
        };
        yield* publicationReporter.report(failure);
        return yield* publicationError(failure);
      }
      yield* publish(
        { ...event, boardChanges: { ...board.success, artifactChanges: [] } },
        "create-task",
        workspaceId,
        changes,
      );
    });
  const publishTasksUpdated: TaskSyncService["publishTasksUpdated"] = (
    { workspaceId },
    changes: TaskChangeSet,
    operation: TaskMutationOperation,
    statusChanges: readonly TaskEventStatusChange[],
    mutationFailure?: TaskServiceError,
    artifactChanges: TaskArtifactChange[] = [],
  ): Effect.Effect<TaskEventCursor, HostOperationErrorAggregate> =>
    Effect.gen(function* () {
      const event = buildTasksUpdatedEvent(eventIdFactory, workspaceId, changes, statusChanges);
      acceptNotificationInput?.(event);
      if (operation.startsWith("agent-session-") && statusChanges.length === 0) {
        return yield* publish(event, operation, workspaceId, changes, mutationFailure);
      }
      const tasks = yield* Effect.result(
        readBoardChanges(
          workspaceId,
          changes.taskIds.filter((id) => !changes.removedTaskIds.includes(id)),
        ),
      );
      if (tasks._tag === "Failure") {
        const failure: TaskEventPublicationFailure = {
          operation,
          workspaceId,
          changes,
          stage: "snapshot",
          cause: tasks.failure,
        };
        yield* publicationReporter.report(failure);
        return yield* publicationError(failure, mutationFailure);
      }
      const taskSnapshots = taskSnapshotsForChanges(tasks.success.cards, changes);
      acceptNotificationInput?.({ ...event, taskSnapshots });
      return yield* publish(
        { ...event, taskSnapshots, boardChanges: { ...tasks.success, artifactChanges } },
        operation,
        workspaceId,
        changes,
        mutationFailure,
      );
    });
  const syncRepoPullRequests = (
    expectedWorkspaceId: string,
  ): Effect.Effect<RepoPullRequestSyncResult, TaskServiceError> =>
    Effect.gen(function* () {
      const workspace = { workspaceId: expectedWorkspaceId };
      const result = yield* runStatusMutation(
        workspace,
        "repo-pull-request-sync",
        Effect.gen(function* () {
          const catalog = yield* workspaceSettingsService.getWorkspaceCatalog();
          const skip = workspaceSyncSkip(catalog, expectedWorkspaceId);
          if (skip) return skip;
          const opening = yield* openPullRequestPass(expectedWorkspaceId);
          if (!opening.ran) {
            const skipped: SkippedSync = { ...opening, changedTaskIds: [] };
            return skipped;
          }
          const { pass } = opening;
          const synced: SyncedTasks = {
            ran: true,
            pass,
            ...(yield* taskService.repoPullRequestSyncDetailed(pass)),
          };
          return synced;
        }),
        ({ result: syncResult, statusChanges }) =>
          Effect.gen(function* () {
            if (syncResult._tag === "Success") {
              const changes = { taskIds: syncResult.success.changedTaskIds, removedTaskIds: [] };
              if (changes.taskIds.length > 0) {
                yield* publishTasksUpdated(
                  workspace,
                  changes,
                  "repo-pull-request-sync",
                  statusChanges,
                );
              }
              return syncResult.success;
            }
            if (syncResult.failure instanceof TaskMutationProgressFailure) {
              yield* publishTasksUpdated(
                workspace,
                syncResult.failure.changes,
                syncResult.failure.operation,
                statusChanges,
                syncResult.failure.failure,
                syncResult.failure.artifactChanges,
              );
              return yield* Effect.fail(syncResult.failure.failure);
            }
            return yield* Effect.fail(syncResult.failure);
          }),
      );
      if (!result.ran) return result;
      const { pass, runnerFailures = [], ...synced } = result;
      // An archive can take long, so the session step runs outside the task gate. It runs also
      // when a merged task could not close.
      const sessions = yield* Effect.result(syncSessionPullRequests(pass));
      const { autoCloseFailures } = synced;
      const blocked = yield* mergeDetection.recordAutoCloseFailures(
        workspace,
        autoCloseFailures.map(({ taskId, failure }) => ({ taskId, message: failure.message })),
        synced.deferredTaskIds,
      );
      for (const failure of blocked) notifyAutoCloseBlocked?.(workspace, failure);
      if (sessions._tag === "Failure") runnerFailures.push(sessions.failure);
      const failure =
        runnerSyncFailure("repo-pull-request-sync", runnerFailures) ??
        syncedMergedTaskFailure(autoCloseFailures);
      if (failure) return yield* Effect.fail(failure);
      return synced;
    });
  return {
    runMutation,
    runCleanup,
    runStatusMutation,
    publishExternalTaskCreated,
    publishTasksUpdated,
    syncRepoPullRequests,
    ...createTaskSyncLoop({
      intervalMs,
      logger,
      mergeDetection,
      onBackgroundFailure,
      syncRepoPullRequests,
      settingsConfig,
    }),
  };
};

const nowIso = (): string => new Date().toISOString();
const buildExternalTaskCreatedEvent = (
  eventIdFactory: () => string,
  workspaceId: string,
  taskSnapshot: TaskEventTaskSnapshot,
): ExternalTaskSyncEvent => ({
  eventId: eventIdFactory(),
  kind: "external_task_created",
  workspaceId,
  taskId: taskSnapshot.id,
  taskSnapshot: {
    id: taskSnapshot.id,
    title: taskSnapshot.title,
    status: taskSnapshot.status,
    workflow: taskSnapshot.workflow,
  },
  boardChanges: null,
  emittedAt: nowIso(),
});
const buildTasksUpdatedEvent = (
  eventIdFactory: () => string,
  workspaceId: string,
  changes: TaskChangeSet,
  statusChanges: readonly TaskEventStatusChange[],
): Extract<ExternalTaskSyncEvent, { kind: "tasks_updated" }> => ({
  eventId: eventIdFactory(),
  kind: "tasks_updated",
  workspaceId,
  ...changes,
  taskSnapshots: [],
  statusChanges: [...statusChanges],
  boardChanges: null,
  emittedAt: nowIso(),
});
const taskSnapshotsForChanges = (
  tasks: readonly TaskCard[],
  changes: TaskChangeSet,
): TaskEventTaskSnapshot[] => {
  const changedTaskIds = new Set(changes.taskIds);
  const removedTaskIds = new Set(changes.removedTaskIds);
  return tasks
    .filter((task) => changedTaskIds.has(task.id) && !removedTaskIds.has(task.id))
    .map(({ id, title, status, workflow }) => ({ id, title, status, workflow }));
};

const publicationError = (
  failure: TaskEventPublicationFailure,
  mutationFailure?: TaskServiceError,
): HostOperationErrorAggregate => {
  const { operation, workspaceId, changes, stage } = failure;
  let cause = failure.cause;
  if (mutationFailure) {
    cause =
      stage === "acceptance"
        ? { mutationFailure, publicationFailure: cause }
        : { mutationFailure, snapshotFailure: cause };
  }
  const message =
    "Task changes were saved, but their update event could not be sent. Reload the workspace before continuing. Do not repeat the change.";
  return new HostOperationError({
    operation: `${operation}.publish-task-update`,
    message: mutationFailure ? `${mutationFailure.message} ${message}` : message,
    cause,
    details: { durableState: "committed", stage, workspaceId, changes },
  });
};
