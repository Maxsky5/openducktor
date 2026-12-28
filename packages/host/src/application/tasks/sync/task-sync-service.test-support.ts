import { TEST_RUNNER_ID } from "../../../test-support/runner-id";
import type { WorkspaceSettingsService } from "../../workspaces/workspace-settings-model";
import {
  workspaceCheckoutFixture,
  workspaceRecordFixture,
} from "../../../test-support/workspace-record-fixture";
import type { ExternalTaskSyncEvent, WorkspaceRecord, WorkspaceRef } from "@openducktor/contracts";
import { createDefaultGlobalConfig } from "../../../config/global-config";
import { Effect } from "effect";
import { createTaskEventStream } from "../../../events/task-event-stream";
import { createTaskSyncService, type CreateTaskSyncServiceInput } from "./task-sync-service";
import { task } from "../test-support/task-fixture";
import { repoConfigFixture } from "../../../test-support/repo-config-fixture";
import { workspacePullRequestPassFixture } from "../../../test-support/pull-request-sync-test-doubles";

type WorkspaceSettingsReads = WorkspaceSettingsService;
type TaskSyncReads = CreateTaskSyncServiceInput["taskService"];
type TaskSyncServiceTestInput = Partial<
  Omit<CreateTaskSyncServiceInput, "taskEventStream" | "taskService" | "workspaceSettingsService">
> & {
  workspaceSettingsService: Pick<WorkspaceSettingsReads, "listWorkspaces"> &
    Partial<Pick<WorkspaceSettingsReads, "getWorkspaceCatalog">>;
  eventBus: { publish(event: ExternalTaskSyncEvent): void };
  taskService: Omit<TaskSyncReads, "listTasks"> & Partial<Pick<TaskSyncReads, "listTasks">>;
};

/** A merge detection pass that finds no candidates. */
export const noMergeDetection = {
  runPass: (workspace: WorkspaceRef) =>
    Effect.succeed({ workspaceId: workspace.workspaceId, tasks: [], autoCloseFailures: [] }),
  recordAutoCloseFailures: () => Effect.succeed([]),
};

export const syncWorkspace = (repoPath = "/repo", workspaceId = "repo"): WorkspaceRecord =>
  workspaceRecordFixture({
    workspaceId,
    workspaceName: workspaceId,
    isActive: false,
    checkouts: [{ runnerId: TEST_RUNNER_ID, checkout: workspaceCheckoutFixture(repoPath) }],
  });

export const createTaskSyncServiceForTest = (input: TaskSyncServiceTestInput) => {
  const stream = createTaskEventStream({ reporter: { report: () => {} } });
  const { listWorkspaces, getWorkspaceCatalog } = input.workspaceSettingsService;
  return createTaskSyncService({
    openPullRequestPass: (workspaceId) =>
      Effect.succeed({
        ran: true,
        pass: workspacePullRequestPassFixture(undefined, repoConfigFixture({ workspaceId })),
      }),
    syncSessionPullRequests: () => Effect.void,
    ...input,
    settingsConfig: input.settingsConfig ?? {
      readGlobalConfig: () => Effect.succeed(createDefaultGlobalConfig()),
      readWorkspaceCatalogSnapshot: () =>
        listWorkspaces().pipe(
          Effect.map((open) => ({
            catalogRevision: 0,
            workspaceOrder: open.map(({ workspaceId }) => workspaceId),
            workspaces: open.map(({ workspaceId, workspaceName }) => ({
              workspaceId,
              workspaceName,
              closed: false,
            })),
          })),
        ),
    },
    workspaceSettingsService: {
      getWorkspaceCatalog:
        getWorkspaceCatalog ??
        (() =>
          listWorkspaces().pipe(
            Effect.map((openWorkspaces) => ({
              catalogRevision: 0,
              openWorkspaces,
              closedWorkspaces: [],
              incompleteRemovals: [],
            })),
          )),
    },
    taskService: {
      listTasks: ({ taskIds }) =>
        Effect.succeed(
          [task(), task({ id: "task-2", title: "Task 2" })].filter(
            ({ id }) => !taskIds || taskIds.includes(id),
          ),
        ),
      ...input.taskService,
    },
    mergeDetection: input.mergeDetection ?? noMergeDetection,
    onBackgroundFailure: input.onBackgroundFailure ?? (() => Effect.void),
    publicationReporter: input.publicationReporter ?? { report: () => Effect.void },
    taskEventStream: {
      reset: stream.reset,
      publish: (event) => {
        input.eventBus.publish(event);
        return stream.publish(event);
      },
      subscribe: () => {
        throw new Error("unexpected task event stream subscription");
      },
      acknowledge: () => {
        throw new Error("unexpected task event stream acknowledgement");
      },
    },
  });
};
export const createEventBus = () => {
  const events: ExternalTaskSyncEvent[] = [];
  const eventBus = {
    publish(event: ExternalTaskSyncEvent) {
      events.push(event);
    },
  };
  return { eventBus, events };
};

export { task };
