import {
  createTaskActionRunner,
  type TaskActionRunnerHandlers,
} from "@openducktor/frontend-core/tasks/workflow/task-action-runner";
import type { TaskWorkflowActions } from "@openducktor/frontend-core/tasks/workflow/task-workflow-actions-context";
import {
  createObservedCheckFixture,
  createWireTaskCardFixture,
  createWorkspaceRecordFixture,
} from "@openducktor/frontend-core/test-support/shared-test-fixtures";
import type { NotificationContextValue } from "@/state/notifications/notification-context";
import { savedSettingsResult } from "@/test-utils/settings-save-fixtures";
import {
  SPEC_PLAN_BUILD_BOARD,
  type KanbanColumn,
  type ResolvedTaskCard,
} from "@openducktor/workflows";
import type {
  ChecksStateContextValue,
  WorkspacePresenceContextValue,
  WorkspaceStateContextValue,
} from "@/types/state-slices";

export * from "@openducktor/frontend-core/test-support/shared-test-fixtures";

/** A column of the built-in board with its tasks. Explicit fields win. */
export const createKanbanColumnFixture = (
  id: string,
  tasks: ResolvedTaskCard[] = [],
  overrides: Partial<Omit<KanbanColumn, "id" | "tasks">> = {},
): KanbanColumn => {
  const state = SPEC_PLAN_BUILD_BOARD.states.find((candidate) => candidate.id === id);
  if (!state) throw new Error(`The built-in board has no state "${id}".`);
  return { ...state, ...overrides, id, tasks };
};

/**
 * Task workflow actions that do nothing, for views that only need the action context. The shared
 * runner calls the context handlers of the fixture and the given runner handlers.
 */
export const createTaskWorkflowActionsFixture = (
  overrides: Partial<TaskWorkflowActions> = {},
  runner: Partial<TaskActionRunnerHandlers> = {},
): TaskWorkflowActions => {
  const actions: TaskWorkflowActions = {
    runAction: (task, action, options) =>
      createTaskActionRunner({
        onLaunch: actions.onLaunch,
        onApplyEvent: () => {},
        onOpenTaskDetails: actions.onOpenTaskDetails,
        onOpenSession: actions.onOpenSession,
        onHumanApprove: () => {},
        onHumanFeedback: () => {},
        onConfirm: (taskId, confirmation) => {
          if (confirmation !== "reset_implementation")
            actions.onConfirmTaskAction(taskId, confirmation);
        },
        continueTaskWorkflow: async () => {},
        showError: (title, description) => {
          throw new Error(`${title}: ${description}`);
        },
        ...runner,
      })(task, action, options),
    onLaunch: () => {},
    onCreateTask: () => {},
    onOpenSession: () => {},
    onEdit: () => {},
    onOpenTaskDetails: () => {},
    onResetTask: async (taskId) => createWireTaskCardFixture({ id: taskId }),
    onCloseTask: async (taskId) => createWireTaskCardFixture({ id: taskId, status: "closed" }),
    onRemoveTaskWorktree: async () => {},
    onDelete: async () => {},
    onConfirmTaskAction: () => {},
    onDetectPullRequest: () => {},
    onUnlinkPullRequest: () => {},
    detectingPullRequestTaskIds: new Set<string>(),
    unlinkingPullRequestTaskIds: new Set<string>(),
    gitProviderContext: undefined,
    gitProviderReadError: null,
    registerTaskDetailsClose: () => () => {},
    claimWorkflowDialog: (_owner, run) => run(),
    taskSessionsByTaskId: new Map(),
    activeTaskSessionContextByTaskId: new Map(),
    ...overrides,
  };
  return actions;
};

export const createChecksStateFixture = (
  overrides: Partial<ChecksStateContextValue> = {},
): ChecksStateContextValue => ({
  pathCheck: createObservedCheckFixture(),
  gitCheck: createObservedCheckFixture(),
  checksWorkspaceId: null,
  taskStoreCheck: createObservedCheckFixture(),
  isRefreshingChecks: false,
  refreshChecks: async () => undefined,
  ...overrides,
});

/** Loaded and current workspace lists. */
export const createWorkspacePresenceFixture = (
  overrides: Partial<WorkspacePresenceContextValue> = {},
): WorkspacePresenceContextValue => ({
  hasWorkspaces: true,
  hasLoadedWorkspaceList: true,
  workspaceRecordsAreCurrent: true,
  isLoadingWorkspaces: false,
  workspaceLoadError: null,
  retryWorkspaces: async () => {},
  ...overrides,
});

/** Workspace state with one active workspace. Operations do nothing unless a test overrides them. */
export const createWorkspaceStateFixture = (
  overrides: Partial<WorkspaceStateContextValue> = {},
): WorkspaceStateContextValue => {
  const activeWorkspace = createWorkspaceRecordFixture();
  return {
    isSwitchingWorkspace: false,
    closedWorkspaces: [],
    incompleteRemovals: [],
    closeWorkspace: async () => {},
    removeWorkspace: async () => {},
    reopenWorkspace: async () => {},
    resolveWorkspacePath: async () => ({ kind: "new" }),
    isLoadingBranches: false,
    isSwitchingBranch: false,
    branchSyncDegraded: false,
    workspaces: [activeWorkspace],
    activeWorkspace,
    branches: [],
    activeBranch: null,
    commitWorkspaceProviderSetup: async () => {
      throw new Error("commitWorkspaceProviderSetup is not configured for this test.");
    },
    selectWorkspace: async () => {},
    reorderWorkspaces: async () => {},
    refreshBranches: async () => {},
    switchBranch: async () => {},
    loadRepoSettings: async () => {
      throw new Error("loadRepoSettings is not configured for this test.");
    },
    detectGithubRepository: async () => null,
    previewSettingsSnapshotRuntime: async () => {
      throw new Error("previewSettingsSnapshotRuntime is not configured for this test.");
    },
    saveSettingsSnapshot: async () => savedSettingsResult(),
    saveAgentModelFavorites: async () => {
      throw new Error("saveAgentModelFavorites is not configured for this test.");
    },
    ...overrides,
  };
};

/** Notifications that do nothing, on a browser that can still ask for the permission. */
export const createNotificationContextFixture = (
  overrides: Partial<NotificationContextValue> = {},
): NotificationContextValue => ({
  deliveryFailure: null,
  getCapability: async () => ({
    platform: "browser",
    supported: true,
    permission: "prompt",
    canGuaranteeSilent: true,
    canOpenSystemSettings: false,
  }),
  requestPermission: async () => {
    throw new Error("Unexpected notification permission request.");
  },
  openSystemSettings: async () => {},
  previewCue: async () => {},
  testInApp: async () => {},
  testOs: async () => ({ status: "shown" }),
  registerNavigator: () => () => {},
  sessionStartNotifications: {
    publishSessionStarted: () => {},
    publishSessionError: async () => true,
    markInAppFeedbackHandled: () => {},
    reportFailure: () => {},
  },
  ...overrides,
});
