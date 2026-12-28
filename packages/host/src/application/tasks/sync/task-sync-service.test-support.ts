import type { TaskWorkflowAssignment } from "../../../ports/task-workflow-port";
import { BUILTIN_TASK_ASSIGNMENT } from "../task-workflows";
import { specPlanBuildReference } from "@openducktor/workflows/test-support";
import type {
  ExternalTaskSyncEvent,
  TaskCard,
  WorkspaceRecord,
  WorkspaceRef,
} from "@openducktor/contracts";
import { createDefaultGlobalConfig } from "../../../config/global-config";
import { Effect } from "effect";
import { createTaskEventStream } from "../../../events/task-event-stream";
import type { WorkspaceSettingsService } from "../../workspaces/workspace-settings-model";
import { createTaskSyncService } from "./task-sync-service";
import { TEST_RUNNER_ID } from "../../../test-support/runner-id";
import { repoConfigFixture } from "../../../test-support/repo-config-fixture";
import { workspacePullRequestPassFixture } from "../../../test-support/pull-request-sync-test-doubles";

type TaskSyncServiceTestInput = Omit<
  Parameters<typeof createTaskSyncService>[0],
  | "mergeDetection"
  | "onBackgroundFailure"
  | "publicationReporter"
  | "taskEventStream"
  | "taskService"
  | "settingsConfig"
  | "workspaceSettingsService"
  | "openPullRequestPass"
  | "syncSessionPullRequests"
> &
  Partial<
    Pick<
      Parameters<typeof createTaskSyncService>[0],
      | "mergeDetection"
      | "onBackgroundFailure"
      | "publicationReporter"
      | "settingsConfig"
      | "openPullRequestPass"
      | "syncSessionPullRequests"
    >
  > & {
    /** `listWorkspaces` gives the open workspaces of the sync loop. */
    workspaceSettingsService: Pick<WorkspaceSettingsService, "listWorkspaces"> &
      Partial<Pick<WorkspaceSettingsService, "getWorkspaceCatalog">>;
    eventBus: { publish(event: ExternalTaskSyncEvent): void };
    taskService: Omit<Parameters<typeof createTaskSyncService>[0]["taskService"], "listTasks"> &
      Partial<Pick<Parameters<typeof createTaskSyncService>[0]["taskService"], "listTasks">>;
  };

/** A merge detection pass that finds no candidates. */
export const noMergeDetection = {
  runPass: (workspace: WorkspaceRef) =>
    Effect.succeed({ workspaceId: workspace.workspaceId, tasks: [], autoCloseFailures: [] }),
  recordAutoCloseFailures: () => Effect.succeed([]),
};

export const syncWorkspace = (repoPath = "/repo", workspaceId = "repo"): WorkspaceRecord => ({
  workspaceId,
  workspaceName: workspaceId,
  abbreviation: null,
  tileColor: null,
  isActive: false,
  checkouts: [
    {
      runnerId: TEST_RUNNER_ID,
      checkout: {
        repoPath,
        hasConfig: true,
        configuredWorktreeBasePath: null,
        defaultWorktreeBasePath: null,
        effectiveWorktreeBasePath: null,
      },
    },
  ],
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
      listTasks: () => Effect.succeed([task(), task({ id: "task-2", title: "Task 2" })]),
      ...input.taskService,
    },
    mergeDetection: input.mergeDetection ?? noMergeDetection,
    onBackgroundFailure: input.onBackgroundFailure ?? (() => Effect.void),
    publicationReporter: input.publicationReporter ?? { report: () => Effect.void },
    taskEventStream: {
      cursor: stream.cursor,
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
    subscribe() {
      throw new Error("unexpected task event stream subscription");
    },
    acknowledge() {
      throw new Error("unexpected task event stream acknowledgement");
    },
  };
  return { eventBus, events };
};

export const task = (
  overrides: Partial<TaskCard & TaskWorkflowAssignment> = {},
): TaskCard & TaskWorkflowAssignment => ({
  ...BUILTIN_TASK_ASSIGNMENT,
  id: "task-1",
  title: "Task 1",
  description: "",
  status: "open",
  priority: 2,
  issueType: "task",
  removeWorktreeOnClose: null,
  pendingRunnerId: null,
  runnerId: null,
  workflow: specPlanBuildReference(),
  workflowSteps: [],
  availableActions: [],
  labels: [],
  artifactSummary: {
    spec: { present: false },
    plan: { present: false },
    qaReport: { present: false },
  },
  agentWorkflows: {
    spec: { required: false, canSkip: true, available: false, completed: false },
    planner: { required: false, canSkip: true, available: false, completed: false },
    build: { required: true, canSkip: false, available: false, completed: false },
    qa: { required: true, canSkip: false, available: false, completed: false },
  },
  updatedAt: "2026-01-02T03:04:05Z",
  createdAt: "2026-01-01T03:04:05Z",
  ...overrides,
});
