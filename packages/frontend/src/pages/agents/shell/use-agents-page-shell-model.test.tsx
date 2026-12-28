import { createTestClientConnection } from "@openducktor/frontend-core/test-support/test-client-connection";
import { runnerQueryKeys } from "@openducktor/frontend-core/queries/runners";
import { gitQueryKeys } from "@openducktor/frontend-core/queries/git";
import { updateAgentSessionListQuery } from "@openducktor/frontend-core/queries/agent-sessions";
import { workspaceCheckoutRef } from "@openducktor/frontend-core/workspaces/workspace-runner";
import { createWireTaskCardFixture } from "@openducktor/frontend-core/test-support/shared-test-fixtures";
import { savedSettingsResult } from "@/test-utils/settings-save-fixtures";
import { afterEach, beforeEach, describe, expect, mock, spyOn, test } from "bun:test";
import { DEFAULT_AGENT_RUNTIMES, checkoutBinding } from "@openducktor/contracts";
import type { PropsWithChildren, ReactElement } from "react";
import type { SessionStartModalModel } from "@openducktor/frontend-core/sessions/start/session-start-modal-model";
import type { AgentStudioHeaderModel } from "@/components/features/agents/agent-studio-header";
import type { AgentChatModel } from "@/components/features/agents/agent-chat";
import type { TaskExecutionDocumentPanelModel } from "@/components/features/agents/task-execution-document-panel";
import type { HumanReviewFeedbackModalModel } from "@openducktor/frontend-core/tasks/workflow/human-review-feedback-types";
import {
  agentSessionIdentityKey,
  handoffNativeSessionOf,
} from "@openducktor/frontend-core/lib/agent-session-identity";
import { createAgentSessionCollection } from "@openducktor/frontend-core/sessions/agent-session-collection";
import {
  type AgentSessionSummary,
  createAgentSessionsStore,
  toAgentSessionSummary,
} from "@openducktor/frontend-core/sessions/agent-sessions-store";
import {
  RuntimeDefinitionsContext,
  TasksStateContext,
} from "@openducktor/frontend-core/app-state/app-state-contexts";
import {
  ChecksStateContext,
  WorkspaceBranchStateContext,
  WorkspaceStateContext,
} from "@/state/app-state-contexts";
import {
  AgentOperationsContext,
  AgentSessionReadModelStateContext,
  AgentSessionsContext,
  HostRuntimeStatusContext,
} from "@openducktor/frontend-core/sessions/session-contexts";
import {
  NotificationContext,
  type NotificationContextValue,
} from "@/state/notifications/notification-context";
import type { TasksStateContextValue } from "@openducktor/frontend-core/types/state-slices";
import type {
  AgentOperationsContextValue,
  ChecksStateContextValue,
  WorkspaceStateContextValue,
} from "@/types/state-slices";
import { TaskWorkflowActionsContext } from "@openducktor/frontend-core/tasks/workflow/task-workflow-actions-context";
import {
  createObservedCheckFixture,
  createHostRuntimeStatusContextValue,
  createTaskWorkflowActionsFixture,
} from "@/test-utils/shared-test-fixtures";
import { agentStudioChatDraftScopeKey } from "@openducktor/frontend-core/sessions/composer/agent-studio-chat-draft";
import {
  createAgentSessionFixture,
  createSelectedSessionTranscriptStateFixture,
  createHookHarness as createSharedHookHarness,
  createTaskCardFixture,
} from "../agent-studio-test-utils";
import { BrowserRuntimeProvider } from "@/features/browser";
import type { AgentStudioSessionQuickActionOption } from "@openducktor/frontend-core/sessions/start/agent-studio-quick-actions";
import {
  createGitActionsFixture,
  createBuildToolsFixture,
} from "./agents-page-build-tools.test-support";
import type { AgentStudioQueryUpdate } from "../query-sync/agent-studio-navigation";
import type { useAgentStudioSessionActions } from "../use-agent-studio-session-actions";
import {
  createAgentChatModelFixture,
  createAgentStudioHeaderModelFixture,
} from "./use-agents-page-shell-model.test-support";
import { createAgentOperationsFixture } from "@openducktor/frontend-core/test-support/agent-operations-fixture";
import {
  TEST_RUNNER_ID,
  testRunnersList,
  testWorkspaceRecordCheckout,
} from "@openducktor/frontend-core/test-support/runner-fixture";

type RepoSettingsStateContract = ReturnType<
  typeof import("@/state/queries/use-workspace-repository-settings").useWorkspaceRepositorySettings
>;

const task = createTaskCardFixture({ id: "task-1", title: "Task 1" });
const createSession = () =>
  createAgentSessionFixture({
    externalSessionId: "session-1",
    sessionAssociation: {
      kind: "workflow",
      workspaceId: "workspace-1",
      taskId: "task-1",
      role: "planner",
    },

    runtimeKind: "opencode",
  });
type SessionFixture = ReturnType<typeof createSession>;
const selectedSessionKey = (): string => agentSessionIdentityKey(createSession());

const retryNavigationPersistence = mock(() => {});
const updateQuery = mock((_updates?: AgentStudioQueryUpdate) => {});
const retryChatSettingsLoad = mock(() => {});
const retryGitProviderContext = mock(() => {});
const handleResolveRebaseConflict = mock(async () => false as const);

type QuerySyncState = {
  taskIdParam: string;
  sessionExternalIdParam: string;
  hasExplicitRoleParam: boolean;
  roleFromQuery: "planner";
  launchActionId: "planner_initial";
  navigationPersistenceError: Error | null;
  retryNavigationPersistence: typeof retryNavigationPersistence;
  updateQuery: typeof updateQuery;
};

type SelectionState = {
  routeSessionResolution: { kind: "none" };
  selectedSessionFromRoute: null;
  selectedTask: typeof task | null;
  resolvedRouteSession: AgentSessionSummary | null;
  queryUpdate: AgentStudioQueryUpdate | null;
  isLoadingTasks: boolean;
  view: {
    taskId: string;
    role: "planner";
    launchActionId: "planner_initial";
    selectedTask: typeof task | null;
    sessionsForTask: AgentSessionSummary[];
    selectedSessionSummary: AgentSessionSummary | null;
    selectedSession: {
      preparation: { ready: boolean; error: string | null };
      identity: ReturnType<typeof sessionIdentity> | null;
      activityState: null;
      selectedModel: null;
      loadedSession: SessionFixture | null;
      runtimeData: {
        modelCatalog: null;
        todos: [];
        isLoadingModelCatalog: false;
        catalogError: null;
        todosError: null;
        runtimePolicyError: null;
        contextError: null;
      };
      runtimeReadiness: {
        state: "ready";
        message: null;
        isLoadingChecks: false;
        refreshChecks: () => Promise<void>;
      };
      transcriptState: ReturnType<typeof createSelectedSessionTranscriptStateFixture>;
      sessionAuxiliaryError: string | null;
    };
    isTaskReady: boolean;
  };
  taskId: string;
  sessionsForTask: AgentSessionSummary[];
};

type OrchestrationState = {
  repoSettings: null;
  chatSettingsLoadError: Error | null;
  retryChatSettingsLoad: typeof retryChatSettingsLoad;
  humanReviewFeedbackModal: HumanReviewFeedbackModalModel | null;
  sessionStartModal: SessionStartModalModel | null;
  startSessionRequest: ReturnType<typeof useAgentStudioSessionActions>["startSessionRequest"];
  agentStudioHeaderModel: AgentStudioHeaderModel;
  sessionMcpControl: null;
  gitConflictQuickAction: AgentStudioSessionQuickActionOption | null;
  taskExecutionDocumentPanelModel: TaskExecutionDocumentPanelModel | null;
  agentChatModel: AgentChatModel;
  pullRequestReview: {
    canShowPullRequestReview: boolean;
    hasLinkedPullRequest: boolean;
    unavailableReason: string | null;
  };
};
type OrchestrationControllerArgs = {
  selection: ReturnType<
    (typeof import("../use-agent-studio-selection-controller"))["useAgentStudioSelectionController"]
  > & { isLoadingTasks: boolean };
  draftStateKey: string;
};

const agentStudioHeaderModel = createAgentStudioHeaderModelFixture();
const agentChatModel = createAgentChatModelFixture();

let workspaceState: Pick<
  WorkspaceStateContextValue,
  "activeWorkspace" | "activeBranch" | "branches"
> = {
  activeWorkspace: {
    workspaceId: "workspace-repo",
    workspaceName: "Repo",
    abbreviation: null,
    tileColor: null,
    isActive: true,
    checkouts: [
      checkoutBinding({
        ...testWorkspaceRecordCheckout(),
        defaultWorktreeBasePath: "/tmp/default-worktrees",
        effectiveWorktreeBasePath: "/tmp/default-worktrees",
      }),
    ],
  },
  activeBranch: { name: "main", detached: false },
  branches: [],
};
let checksState = {
  refreshChecks: async () => undefined,
};
let tasksState: TasksStateContextValue = {
  tasksAreCurrent: true,
  isForegroundLoadingTasks: false,
  isRefreshingTasksInBackground: false,
  isLoadingTasks: false,
  tasks: [task],
  refreshTasks: mock(async () => undefined),
  syncPullRequests: mock(async () => undefined),
  linkMergedPullRequest: mock(async () => undefined),
  cancelLinkMergedPullRequest: mock(() => undefined),
  unlinkPullRequest: mock(async () => undefined),
  createTask: mock(async () => undefined),
  updateTask: mock(async () => undefined),
  setTaskTargetBranch: mock(async () => undefined),
  deleteTask: mock(async () => undefined),
  closeTask: mock(async (taskId: string) =>
    createWireTaskCardFixture({ id: taskId, status: "closed" }),
  ),
  removeTaskWorktree: mock(async () => {}),
  resetTaskImplementation: mock(async (taskId: string) =>
    createWireTaskCardFixture({ id: taskId }),
  ),
  resetTask: mock(async (taskId: string) => createWireTaskCardFixture({ id: taskId })),
  detectingPullRequestTaskIds: new Set<string>(),
  linkingMergedPullRequestTaskId: null,
  unlinkingPullRequestTaskIds: new Set<string>(),
  pendingMergedPullRequest: null,
};
let agentSessions = [createSession()];
let sessionStore = createAgentSessionsStore("/repo");
let repoSettingsState: RepoSettingsStateContract = {
  repoSettings: null,
  repoSettingsError: null,
  loadRepoSettings: async () => {
    throw new Error("Unexpected repository settings read.");
  },
  gitProvider: {
    context: null,
    error: null,
    load: async () => null,
    retry: retryGitProviderContext,
  },
  isLoadingRepoSettings: false,
};
const sessionIdentity = (externalSessionId: string) => ({
  runnerId: TEST_RUNNER_ID,
  externalSessionId,
  runtimeKind: "opencode" as const,
  workingDirectory: `/repo/worktrees/${externalSessionId}`,
});
let agentOperations: AgentOperationsContextValue = createAgentOperationsFixture({
  readSessionTodos: mock(async () => []),
  readSessionHistory: mock(async () => []),
  loadAgentSessionHistory: mock(async () => null),
  loadAgentSessionContext: mock(async () => undefined),
  sendAgentMessage: mock(async () => null),
  stopAgentSession: mock(async () => undefined),
  continueInterruptedTurn: mock(async () => undefined),
  updateAgentSessionModel: mock(async () => undefined),
  replyAgentApproval: mock(async () => undefined),
  answerAgentQuestion: mock(async () => undefined),
});
let querySyncState: QuerySyncState = {
  taskIdParam: "task-1",
  sessionExternalIdParam: selectedSessionKey(),
  hasExplicitRoleParam: false,
  roleFromQuery: "planner" as const,
  launchActionId: "planner_initial" as const,
  navigationPersistenceError: new Error("navigation failed"),
  retryNavigationPersistence,
  updateQuery,
};
const initialSelectionSession = createSession();
let selectionState: SelectionState = {
  routeSessionResolution: { kind: "none" },
  selectedSessionFromRoute: null,
  selectedTask: task,
  resolvedRouteSession: null,
  queryUpdate: null,
  isLoadingTasks: false,
  view: {
    taskId: "task-1",
    role: "planner" as const,
    launchActionId: "planner_initial" as const,
    selectedTask: task,
    sessionsForTask: [toAgentSessionSummary(initialSelectionSession)],
    selectedSessionSummary: toAgentSessionSummary(initialSelectionSession),
    selectedSession: {
      preparation: { ready: true, error: null },
      identity: null,
      activityState: null,
      selectedModel: null,
      loadedSession: initialSelectionSession,
      runtimeData: {
        modelCatalog: null,
        todos: [],
        isLoadingModelCatalog: false,
        catalogError: null,
        todosError: null,
        runtimePolicyError: null,
        contextError: null,
      },
      runtimeReadiness: {
        state: "ready",
        message: null,
        isLoadingChecks: false,
        refreshChecks: async () => {},
      },
      transcriptState: createSelectedSessionTranscriptStateFixture(),
      sessionAuxiliaryError: null,
    },
    isTaskReady: true,
  },
  taskId: "task-1",
  sessionsForTask: [toAgentSessionSummary(initialSelectionSession)],
};
const baseHumanReviewFeedbackModal: HumanReviewFeedbackModalModel = {
  confirmLabel: "Request Changes",
  roleLabel: "Builder",
  open: true,
  taskId: "task-1",
  message: "Please address review feedback.",
  isSubmitting: false,
  onOpenChange: mock((_open: boolean) => {}),
  onMessageChange: mock((_message: string) => {}),
  onConfirm: mock(async () => undefined),
};
const baseSessionStartModal: SessionStartModalModel = {
  open: true,
  phase: { kind: "choices" },
  onContinueInBackground: () => {},
  onEditChoices: () => {},
  title: "Start Planner Session",
  description: "Pick a model and launch a session.",
  confirmLabel: "Start session",
  selectedModelSelection: null,
  selectedRuntimeKind: "opencode",
  modelPickerRuntimes: [],
  favoriteState: {
    favorites: [],
    isLoading: false,
    readError: null,
    isMutationPending: false,
    mutationError: null,
    canMutate: true,
    toggleFavorite: mock(() => {}),
    retryRead: mock(() => {}),
    retryMutation: mock(() => {}),
  },
  supportsProfiles: true,
  supportsVariants: true,
  selectionCatalogError: null,
  isSelectionCatalogLoading: false,
  runtimeDefinitionsError: null,
  isRuntimeDefinitionsLoading: false,
  onRetryRuntimeDefinitions: () => {},
  runtimeSettingsError: null,
  isRuntimeSettingsLoading: false,
  hasRuntimeSettingsSnapshot: true,
  onRetryRuntimeSettings: () => {},
  runtimeProfileOptions: [],
  variantOptions: [],
  availableStartModes: ["fresh"],
  selectedStartMode: "fresh",
  existingSessionOptions: [],
  selectedSourceSessionValue: "",
  onSelectStartMode: mock(() => {}),
  onSelectSourceSessionValue: mock(() => {}),
  onSelectRuntimeProfile: mock(() => {}),
  onSelectModelPair: mock(() => {}),
  onSelectVariant: mock(() => {}),
  isStarting: false,
  onOpenChange: mock(() => {}),
  onConfirm: mock(() => {}),
};
let orchestrationState: OrchestrationState = {
  repoSettings: null,
  chatSettingsLoadError: new Error("chat settings failed"),
  retryChatSettingsLoad,
  humanReviewFeedbackModal: {
    ...baseHumanReviewFeedbackModal,
  },
  sessionStartModal: { ...baseSessionStartModal },
  startSessionRequest: async () => undefined,
  agentStudioHeaderModel,
  sessionMcpControl: null,
  gitConflictQuickAction: null,
  taskExecutionDocumentPanelModel: null,
  agentChatModel,
  pullRequestReview: {
    canShowPullRequestReview: false,
    hasLinkedPullRequest: false,
    unavailableReason: null,
  },
};
let orchestrationControllerArgs: OrchestrationControllerArgs[] = [];
type OrchestrationShellArgs = Parameters<
  typeof orchestrationShellModule.useAgentsPageOrchestrationShellModel
>[0];
type OrchestrationSelection = OrchestrationShellArgs["routeSession"]["selection"] & {
  isLoadingTasks: boolean;
};

let lastOrchestrationSelectionSource: OrchestrationShellArgs["routeSession"]["selection"] | null =
  null;
let lastOrchestrationSelectionLoadingTasks: boolean | null = null;
let lastOrchestrationSelection: OrchestrationSelection | null = null;
let lastOrchestrationGitProviderReadError: string | null = null;
let useAgentsPageShellModel: typeof import("./use-agents-page-shell-model").useAgentsPageShellModel;

const syncAgentSessionsStore = (): void => {
  sessionStore.setSessionCollection(() => createAgentSessionCollection(agentSessions));
};

const workspaceStateValue = (): WorkspaceStateContextValue => ({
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
  workspaces: [],
  commitWorkspaceProviderSetup: async () => {
    throw new Error("Not used");
  },
  selectWorkspace: async () => undefined,
  reorderWorkspaces: async () => undefined,
  refreshBranches: async () => undefined,
  switchBranch: async () => undefined,
  loadRepoSettings: async () => {
    if (!repoSettingsState.repoSettings) {
      throw new Error("repo settings are not available");
    }
    return repoSettingsState.repoSettings;
  },
  detectGithubRepository: async () => null,
  previewSettingsSnapshotRuntime: async () => ({ impact: null }),
  saveSettingsSnapshot: async () => savedSettingsResult(),
  saveAgentModelFavorites: async () => {
    throw new Error("saveAgentModelFavorites is not used in this test");
  },
  ...workspaceState,
});

const checksStateValue = (): ChecksStateContextValue => ({
  pathCheck: createObservedCheckFixture(),
  gitCheck: createObservedCheckFixture(),
  checksWorkspaceId: null,
  taskStoreCheck: createObservedCheckFixture(),
  isRefreshingChecks: false,
  ...checksState,
});

const runtimeDefinitionsValue = () => ({
  runtimeDefinitions: [],
  availableRuntimeDefinitions: [],
  agentRuntimes: DEFAULT_AGENT_RUNTIMES,
  isLoadingRuntimeDefinitions: false,
  runtimeDefinitionsError: null,
  isLoadingRuntimeSettings: false,
  runtimeSettingsError: null,
  hasRuntimeSettingsSnapshot: true,
  refreshRuntimeSettings: async () => {},
  refreshRuntimeDefinitions: async () => [],
  loadRepoRuntimeCatalog: async () => ({
    models: {
      status: "available" as const,
      catalog: {
        providers: [],
        models: [],
        variants: [],
        profiles: [],
        defaultModelsByProvider: {},
      },
    },
  }),
  loadRepoRuntimeFileSearch: async () => [],
});

const notificationContextValue: NotificationContextValue = {
  deliveryFailure: null,
  getCapability: async () => ({
    platform: "unavailable",
    supported: false,
    permission: "not_applicable",
    canGuaranteeSilent: false,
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
};

const readModelState = {
  sessionReadModelLoadState: { kind: "ready", workspaceId: "workspace-repo" },
  workspaceSessionRecordsError: null,
  reloadSessionReadModel: () => {},
  getSessionFault: () => null,
} as const;

const AppStateTestWrapper = ({ children }: PropsWithChildren): ReactElement => (
  <WorkspaceStateContext.Provider value={workspaceStateValue()}>
    <WorkspaceBranchStateContext.Provider value={workspaceStateValue()}>
      <ChecksStateContext.Provider value={checksStateValue()}>
        <TasksStateContext.Provider value={tasksState}>
          <HostRuntimeStatusContext value={createHostRuntimeStatusContextValue()}>
            <AgentOperationsContext.Provider value={agentOperations}>
              <AgentSessionReadModelStateContext.Provider value={readModelState}>
                <AgentSessionsContext.Provider value={sessionStore}>
                  <NotificationContext.Provider value={notificationContextValue}>
                    <RuntimeDefinitionsContext.Provider value={runtimeDefinitionsValue()}>
                      <TaskWorkflowActionsContext.Provider
                        value={createTaskWorkflowActionsFixture()}
                      >
                        <BrowserRuntimeProvider>{children}</BrowserRuntimeProvider>
                      </TaskWorkflowActionsContext.Provider>
                    </RuntimeDefinitionsContext.Provider>
                  </NotificationContext.Provider>
                </AgentSessionsContext.Provider>
              </AgentSessionReadModelStateContext.Provider>
            </AgentOperationsContext.Provider>
          </HostRuntimeStatusContext>
        </TasksStateContext.Provider>
      </ChecksStateContext.Provider>
    </WorkspaceBranchStateContext.Provider>
  </WorkspaceStateContext.Provider>
);

const routeSessionModule = await import("./use-agents-page-route-session-model");
const orchestrationShellModule = await import("./use-agents-page-orchestration-shell-model");
const buildToolsModule = await import("./use-agents-page-build-tools");
let shellModelSpies: Array<{ mockRestore(): void }> = [];
type BuildToolsArgs = Parameters<typeof buildToolsModule.useAgentsPageBuildTools>[0];
let buildToolsState = createBuildToolsFixture();
let buildToolsArgs: BuildToolsArgs[] = [];

const registerModuleMocks = (): void => {
  shellModelSpies = [
    spyOn(routeSessionModule, "useAgentsPageRouteSessionModel").mockImplementation(() => ({
      repository: repoSettingsState,
      workspaceCheckout: workspaceState.activeWorkspace
        ? workspaceCheckoutRef(workspaceState.activeWorkspace)
        : null,
      navigationPersistenceError: querySyncState.navigationPersistenceError,
      navigationPersistenceOperation: "load" as const,
      isRetryingNavigationPersistence: false,
      retryNavigationPersistence: querySyncState.retryNavigationPersistence,
      scheduleQueryUpdate: querySyncState.updateQuery,
      selection: selectionState,
      selectAgentStudioSelection: mock(() => {}),
      fileTabsLeave: {
        requestContextTransition: (applyTransition) => void applyTransition(),
        cancelPending: () => {},
        dialog: {
          open: false,
          fileCount: 0,
          isApplying: false,
          onKeepEditing: () => null,
          onDiscard: () => {},
        },
      },
    })),
    spyOn(orchestrationShellModule, "useAgentsPageOrchestrationShellModel").mockImplementation(
      (args: OrchestrationShellArgs) => {
        const {
          activeWorkspaceId,
          gitProviderReadError,
          isForegroundLoadingTasks,
          routeSession,
          agentOperations,
        } = args;
        lastOrchestrationGitProviderReadError = gitProviderReadError;
        if (
          lastOrchestrationSelectionSource !== routeSession.selection ||
          lastOrchestrationSelectionLoadingTasks !== isForegroundLoadingTasks
        ) {
          lastOrchestrationSelectionSource = routeSession.selection;
          lastOrchestrationSelectionLoadingTasks = isForegroundLoadingTasks;
          lastOrchestrationSelection = {
            ...routeSession.selection,
            isLoadingTasks: isForegroundLoadingTasks,
          };
        }

        const draftScope = {
          taskId: routeSession.selection.view.taskId,
          role: routeSession.selection.view.role,
          session: routeSession.selection.view.selectedSession.identity,
        };
        const draftStateKey = agentStudioChatDraftScopeKey(activeWorkspaceId, draftScope);

        if (!lastOrchestrationSelection) {
          throw new Error("Missing orchestration selection");
        }

        orchestrationControllerArgs.push({
          selection: lastOrchestrationSelection,
          draftStateKey,
        });

        return {
          renderSideChat: () => null,
          sideChatController: {
            sideChats: args.sideChats,
            activeWorkspaceId,
            runtimeDefinitions: args.runtimeDefinitions,
            repoSettings: args.repoSettings,
            gitProviderContext: args.gitProviderContext,
            gitProviderReadError,
            workspaceName: args.workspaceName,
            workspaceCheckout: args.workspaceCheckout,
            selection: lastOrchestrationSelection,
            composer: { workspaceId: activeWorkspaceId, draftScope },
            actions: {
              scheduleQueryUpdate: routeSession.scheduleQueryUpdate,
              openTaskDetails: args.openTaskDetails,
              runTaskQuickAction: args.runTaskQuickAction,
              runSessionStartWorkflow: args.runSessionStartWorkflow,
              sendAgentMessage: agentOperations.sendAgentMessage,
              assertCanPrepareSession: () => {},
              continueInterruptedTurn: agentOperations.continueInterruptedTurn,
              cancelUsageLimitAutoResume: agentOperations.cancelUsageLimitAutoResume,
              stopAgentSession: agentOperations.stopAgentSession,
              loadAgentSessionHistory: agentOperations.loadAgentSessionHistory,
              updateAgentSessionModel: agentOperations.updateAgentSessionModel,
              replyAgentApproval: agentOperations.replyAgentApproval,
              answerAgentQuestion: agentOperations.answerAgentQuestion,
              selectAgentStudioSelection: routeSession.selectAgentStudioSelection,
            },
          },
          orchestration: orchestrationState,
          orchestrationSelection: lastOrchestrationSelection,
          handleResolveRebaseConflict,
        };
      },
    ),
    spyOn(buildToolsModule, "useAgentsPageBuildTools").mockImplementation((args) => {
      buildToolsArgs.push(args);
      return buildToolsState;
    }),
  ];
};

beforeEach(async () => {
  buildToolsState = createBuildToolsFixture();
  buildToolsArgs = [];
  registerModuleMocks();
  ({ useAgentsPageShellModel } = await import("./use-agents-page-shell-model"));
  workspaceState = {
    activeWorkspace: {
      workspaceId: "workspace-repo",
      workspaceName: "Repo",
      abbreviation: null,
      tileColor: null,
      isActive: true,
      checkouts: [
        checkoutBinding({
          ...testWorkspaceRecordCheckout(),
          defaultWorktreeBasePath: "/tmp/default-worktrees",
          effectiveWorktreeBasePath: "/tmp/default-worktrees",
        }),
      ],
    },
    activeBranch: { name: "main", detached: false },
    branches: [],
  };
  checksState = {
    refreshChecks: async () => undefined,
  };
  tasksState = {
    tasksAreCurrent: true,
    isForegroundLoadingTasks: false,
    isRefreshingTasksInBackground: false,
    isLoadingTasks: false,
    tasks: [task],
    refreshTasks: mock(async () => undefined),
    syncPullRequests: mock(async () => undefined),
    linkMergedPullRequest: mock(async () => undefined),
    cancelLinkMergedPullRequest: mock(() => undefined),
    unlinkPullRequest: mock(async () => undefined),
    createTask: mock(async () => undefined),
    updateTask: mock(async () => undefined),
    setTaskTargetBranch: mock(async () => undefined),
    deleteTask: mock(async () => undefined),
    closeTask: mock(async (taskId: string) =>
      createWireTaskCardFixture({ id: taskId, status: "closed" }),
    ),
    removeTaskWorktree: mock(async () => {}),
    resetTaskImplementation: mock(async (taskId: string) =>
      createWireTaskCardFixture({ id: taskId }),
    ),
    resetTask: mock(async (taskId: string) => createWireTaskCardFixture({ id: taskId })),
    detectingPullRequestTaskIds: new Set<string>(),
    linkingMergedPullRequestTaskId: null,
    unlinkingPullRequestTaskIds: new Set<string>(),
    pendingMergedPullRequest: null,
  };
  const session = createSession();
  agentSessions = [session];
  sessionStore = createAgentSessionsStore("/repo");
  syncAgentSessionsStore();
  repoSettingsState = {
    repoSettings: null,
    repoSettingsError: null,
    loadRepoSettings: async () => {
      throw new Error("Unexpected repository settings read.");
    },
    gitProvider: {
      context: null,
      error: null,
      load: async () => null,
      retry: retryGitProviderContext,
    },
    isLoadingRepoSettings: false,
  };
  agentOperations = createAgentOperationsFixture({
    readSessionTodos: mock(async () => []),
    readSessionHistory: mock(async () => []),
    loadAgentSessionHistory: mock(async () => null),
    loadAgentSessionContext: mock(async () => undefined),
    sendAgentMessage: mock(async () => null),
    stopAgentSession: mock(async () => undefined),
    continueInterruptedTurn: mock(async () => undefined),
    updateAgentSessionModel: mock(async () => undefined),
    replyAgentApproval: mock(async () => undefined),
    answerAgentQuestion: mock(async () => undefined),
  });
  querySyncState = {
    taskIdParam: "task-1",
    sessionExternalIdParam: selectedSessionKey(),
    hasExplicitRoleParam: false,
    roleFromQuery: "planner",
    launchActionId: "planner_initial",
    navigationPersistenceError: new Error("navigation failed"),
    retryNavigationPersistence,
    updateQuery,
  };
  selectionState = {
    routeSessionResolution: { kind: "none" },
    selectedSessionFromRoute: null,
    selectedTask: task,
    resolvedRouteSession: null,
    queryUpdate: null,
    isLoadingTasks: false,
    view: {
      taskId: "task-1",
      role: "planner",
      launchActionId: "planner_initial",
      selectedTask: task,
      sessionsForTask: [toAgentSessionSummary(session)],
      selectedSessionSummary: toAgentSessionSummary(session),
      selectedSession: {
        preparation: { ready: true, error: null },
        identity: null,
        activityState: null,
        selectedModel: null,
        loadedSession: session,
        runtimeData: {
          modelCatalog: null,
          todos: [],
          isLoadingModelCatalog: false,
          catalogError: null,
          todosError: null,
          runtimePolicyError: null,
          contextError: null,
        },
        runtimeReadiness: {
          state: "ready",
          message: null,
          isLoadingChecks: false,
          refreshChecks: async () => {},
        },
        transcriptState: createSelectedSessionTranscriptStateFixture(),
        sessionAuxiliaryError: null,
      },
      isTaskReady: true,
    },
    taskId: "task-1",
    sessionsForTask: [toAgentSessionSummary(session)],
  };
  orchestrationState = {
    repoSettings: null,
    chatSettingsLoadError: new Error("chat settings failed"),
    retryChatSettingsLoad,
    humanReviewFeedbackModal: {
      ...baseHumanReviewFeedbackModal,
    },
    sessionStartModal: {
      ...baseSessionStartModal,
    },
    startSessionRequest: async () => undefined,
    agentStudioHeaderModel,
    sessionMcpControl: null,
    gitConflictQuickAction: null,
    taskExecutionDocumentPanelModel: null,
    agentChatModel,
    pullRequestReview: {
      canShowPullRequestReview: false,
      hasLinkedPullRequest: false,
      unavailableReason: null,
    },
  };
  orchestrationControllerArgs = [];
  lastOrchestrationSelectionSource = null;
  lastOrchestrationSelectionLoadingTasks = null;
  lastOrchestrationSelection = null;
  lastOrchestrationGitProviderReadError = null;
});

afterEach(() => {
  for (const shellModelSpy of shellModelSpies) shellModelSpy.mockRestore();
  shellModelSpies = [];
});

const createHookHarness = (connection = createTestClientConnection()) => {
  const checkout =
    workspaceState.activeWorkspace && workspaceCheckoutRef(workspaceState.activeWorkspace);
  if (checkout)
    connection.queryClient.setQueryData(
      gitQueryKeys.currentBranch(checkout),
      workspaceState.activeBranch,
    );
  return createSharedHookHarness(() => useAgentsPageShellModel(), undefined, {
    connection,
    wrapper: AppStateTestWrapper,
  });
};

describe("useAgentsPageShellModel", () => {
  for (const panelState of ["another-tab", "hidden", "closed-tab"] as const) {
    test(`artifact navigation selects the exact artifact when the panel has ${panelState}`, async () => {
      const onSelectionChange = mock<TaskExecutionDocumentPanelModel["onSelectionChange"]>(
        () => {},
      );
      orchestrationState.taskExecutionDocumentPanelModel = {
        workspaceId: "workspace-1",
        taskId: "task-1",
        selection: { kind: "workflow", code: "plan" },
        onSelectionChange,
      };
      const harness = createHookHarness();
      try {
        await harness.mount();
        await harness.run((state) => state.panels.right.onPick("files"));
        if (panelState === "hidden") {
          await harness.run((state) => state.panels.rightToggle?.onToggle());
          expect(harness.getLatest().panels.rightToggle?.isOpen).toBe(false);
        }
        if (panelState === "closed-tab") {
          await harness.run((state) => {
            const document = state.panels.right.tabs.find((tab) => tab.kind === "document");
            if (!document) throw new Error("Missing document tab in the test.");
            state.panels.right.onClose(document.id);
          });
          expect(harness.getLatest().panels.right.tabs.some((tab) => tab.kind === "document")).toBe(
            false,
          );
        }
        await harness.run((state) =>
          state.chatArtifactLinkOwner?.showArtifact({
            kind: "artifact",
            artifactId: "exact-artifact-id",
          }),
        );
        expect(onSelectionChange.mock.calls).toEqual([
          [{ kind: "artifact", artifactId: "exact-artifact-id" }],
        ]);
        expect(harness.getLatest().panels.rightToggle?.isOpen).toBe(true);
        expect(harness.getLatest().panels.right.activeKind).toBe("document");
        expect(
          harness.getLatest().panels.right.tabs.filter((tab) => tab.kind === "document"),
        ).toHaveLength(1);
      } finally {
        await harness.unmount();
      }
    });
  }

  test("passes provider read errors to the orchestration and right panel models", async () => {
    repoSettingsState = {
      ...repoSettingsState,
      gitProvider: {
        ...repoSettingsState.gitProvider,
        error: new Error("connection failed"),
      },
    };
    const harness = createHookHarness();

    try {
      await harness.mount();

      const error = "Could not load the current Git provider: connection failed";
      expect(lastOrchestrationGitProviderReadError).toBe(error);
      expect(harness.getLatest().rightPanelBridge?.rightPanel.gitProviderReadError).toBe(error);
    } finally {
      await harness.unmount();
    }
  });

  test("surfaces hook state and wires modal/controller models", async () => {
    tasksState = {
      ...tasksState,
      pendingMergedPullRequest: {
        taskId: "task-1",
        taskTitle: "Original task",
        taskRunnerId: null,
        taskRemoveWorktreeOnClose: null,
        pullRequest: {
          providerId: "github",
          number: 268,
          url: "https://github.com/Maxsky5/openducktor/pull/268",
          state: "merged",
          createdAt: "2026-03-20T11:00:00Z",
          updatedAt: "2026-03-20T11:21:32Z",
          lastSyncedAt: "2026-03-20T11:21:32Z",
          mergedAt: "2026-03-20T11:21:32Z",
          closedAt: "2026-03-20T11:21:32Z",
        },
      },
    };
    const harness = createHookHarness();

    try {
      await harness.mount();

      const state = harness.getLatest();
      expect(state.activeWorkspace?.checkouts[0]?.checkout?.repoPath).toBe("/repo");
      expect(state.navigationPersistenceError).toBe(querySyncState.navigationPersistenceError);
      expect(state.chatSettingsLoadError).toBe(orchestrationState.chatSettingsLoadError);
      expect(state.gitProviderContextLoadError).toBe(repoSettingsState.gitProvider.error);
      expect(state.onRetryNavigationPersistence).toBe(retryNavigationPersistence);
      expect(state.onRetryChatSettingsLoad).toBe(retryChatSettingsLoad);
      expect(state.onRetryGitProviderContext).toBe(retryGitProviderContext);
      expect(state.hasSelectedTask).toBe(true);
      expect(state.panels.right.isVisible).toBe(true);
      expect(state.rightPanelBridge?.rightPanel.selectedView.taskId).toBe(
        selectionState.view.taskId,
      );
      expect(state.rightPanelBridge?.rightPanel.documentsModel).toBe(
        orchestrationState.taskExecutionDocumentPanelModel,
      );
      expect(state.modalContent.sessionStartModal).toBe(orchestrationState.sessionStartModal);
      expect(state.modalContent.humanReviewFeedbackModal).toBe(
        orchestrationState.humanReviewFeedbackModal,
      );
      expect(state.modalContent.mergedPullRequestModal?.pullRequest).toEqual(
        tasksState.pendingMergedPullRequest?.pullRequest ?? null,
      );
    } finally {
      await harness.unmount();
    }
  });

  test("omits pending modals when no requests are active and reports no selected task", async () => {
    orchestrationState = {
      ...orchestrationState,
      sessionStartModal: null,
    };
    selectionState = {
      ...selectionState,
      view: {
        ...selectionState.view,
        taskId: "",
        selectedTask: null,
      },
    };

    const harness = createHookHarness();

    try {
      await harness.mount();

      const state = harness.getLatest();
      expect(state.hasSelectedTask).toBe(false);
      expect(state.modalContent.sessionStartModal).toBeNull();
      expect(state.modalContent.mergedPullRequestModal).toBeNull();
    } finally {
      await harness.unmount();
    }
  });

  test("keeps the active terminal scope while the selected task card loads", async () => {
    selectionState = {
      ...selectionState,
      taskId: "task-2",
      view: {
        ...selectionState.view,
        taskId: "task-2",
        selectedTask: null,
      },
    };
    const harness = createHookHarness();

    try {
      await harness.mount();

      expect(harness.getLatest().panels.bottom.terminals.scopeKey).toBe(
        JSON.stringify(["workspace-repo", "task", "task-2"]),
      );
    } finally {
      await harness.unmount();
    }
  });

  test("reads the build tools state from the right panel selection, with Document selected first", async () => {
    const harness = createHookHarness();

    try {
      await harness.mount();

      expect(buildToolsArgs.at(-1)).toMatchObject({
        activeWorkspace: workspaceState.activeWorkspace,
        activeBranch: workspaceState.activeBranch,
        isDiffsActive: false,
        isPanelOpen: true,
        repoSettings: orchestrationState.repoSettings,
        onResolveGitConflict: handleResolveRebaseConflict,
      });
      expect(buildToolsArgs.at(-1)?.selectedView).toBe(selectionState.view);
      expect(harness.getLatest().rightPanelBridge?.rightPanel.buildTools).toBe(buildToolsState);
    } finally {
      await harness.unmount();
    }
  });

  test("adds the git conflict quick action from the build tools to the chat header", async () => {
    const gitConflictQuickAction: AgentStudioSessionQuickActionOption = {
      kind: "session_start",
      id: "quick:build_rebase_conflict_resolution",
      role: "build",
      launchActionId: "build_rebase_conflict_resolution",
      label: "Resolve git conflict",
      description: "Ask Builder to resolve the active git conflict.",
      postStartAction: "send_message",
      disabled: false,
    };
    const resolveWithBuilder = mock(async () => {});
    orchestrationState = { ...orchestrationState, gitConflictQuickAction };
    buildToolsState = createBuildToolsFixture({
      gitActions: {
        ...createGitActionsFixture("rebase"),
        askBuilderToResolveGitConflict: resolveWithBuilder,
      },
    });
    const harness = createHookHarness();

    try {
      await harness.mount();

      const headerModel = harness.getLatest().chatHeaderModel;
      expect(headerModel.primaryQuickAction).toBe(gitConflictQuickAction);
      headerModel.onResolveGitConflictQuickAction?.();
      expect(resolveWithBuilder).toHaveBeenCalledTimes(1);
    } finally {
      await harness.unmount();
    }
  });

  test("keeps the shell stable while workspace restore clears stale selection", async () => {
    selectionState = {
      ...selectionState,
      view: {
        ...selectionState.view,
        taskId: "",
        selectedTask: null,
        selectedSessionSummary: null,
        selectedSession: {
          ...selectionState.view.selectedSession,
          loadedSession: null,
        },
        sessionsForTask: [],
      },
      taskId: "",
      sessionsForTask: [],
    };

    const harness = createHookHarness();

    try {
      await harness.mount();

      const state = harness.getLatest();
      expect(state.activeWorkspace?.checkouts[0]?.checkout?.repoPath).toBe("/repo");
      expect(state.hasSelectedTask).toBe(false);
      // Without a selected task there is no panel owner, so the right panel does not show.
      expect(state.panels.right.isVisible).toBe(false);
      expect(state.panels.rightToggle).toBeNull();
    } finally {
      await harness.unmount();
    }
  });

  test("reads an offline task draft from the first session after a runtime handoff", async () => {
    const connection = createTestClientConnection();
    const list = testRunnersList();
    connection.queryClient.setQueryData(runnerQueryKeys.list, {
      ...list,
      runners: [{ ...list.runners[0]!, kind: "remote", status: "offline", instanceId: null }],
    });
    const workspace = { workspaceId: "workspace-repo" };
    const active = sessionIdentity("after-handoff");
    const first = { ...active, runtimeKind: "codex" as const, externalSessionId: "before-handoff" };
    const link = {
      runnerId: TEST_RUNNER_ID,
      from: handoffNativeSessionOf(first),
      to: handoffNativeSessionOf(active),
      partialHistory: false,
      firstMessageId: "message",
    };
    const record = {
      role: "planner" as const,
      startedAt: "2026-03-01T12:00:00Z",
      selectedModel: null,
    };
    updateAgentSessionListQuery(connection.queryClient, workspace, {
      taskId: "task-1",
      agentSessions: [
        { ...record, ...first, handoff: { links: [link] } },
        { ...record, ...active },
      ],
    });
    selectionState.view.selectedSession.identity = active;
    const harness = createHookHarness(connection);
    try {
      await harness.mount();
      expect(harness.getLatest().owner.reason).toContain("Runner offline");
      expect(harness.getLatest().draftIdentity).toEqual({ ...first, ...workspace });
    } finally {
      await harness.unmount();
      await connection.dispose();
    }
  });
});
