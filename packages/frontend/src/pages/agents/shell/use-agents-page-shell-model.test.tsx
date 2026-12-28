import { createTasksStateFixture } from "@openducktor/frontend-core/test-support/shared-test-fixtures";
import { createTestClientConnection } from "@openducktor/frontend-core/test-support/test-client-connection";
import { runnerQueryKeys } from "@openducktor/frontend-core/queries/runners";
import { gitQueryKeys } from "@openducktor/frontend-core/queries/git";
import { updateAgentSessionListQuery } from "@openducktor/frontend-core/queries/agent-sessions";
import { workspaceCheckoutRef } from "@openducktor/frontend-core/workspaces/workspace-runner";
import { afterEach, beforeEach, describe, expect, mock, spyOn, test } from "bun:test";
import type { PropsWithChildren, ReactElement } from "react";
import type { SessionStartModalModel } from "@openducktor/frontend-core/sessions/start/session-start-modal-model";
import type { TaskArtifactsViewProps } from "@/components/features/task-artifacts/task-artifacts";
import type { HumanReviewFeedbackModalModel } from "@openducktor/frontend-core/tasks/workflow/human-review-feedback-types";
import { handoffNativeSessionOf } from "@openducktor/frontend-core/lib/agent-session-identity";
import { createAgentSessionCollection } from "@openducktor/frontend-core/sessions/agent-session-collection";
import {
  createAgentSessionsStore,
  toAgentSessionSummary,
} from "@openducktor/frontend-core/sessions/agent-sessions-store";
import { TasksStateContext } from "@openducktor/frontend-core/app-state/app-state-contexts";
import { WorkspaceBranchStateContext, WorkspaceStateContext } from "@/state/app-state-contexts";
import {
  AgentOperationsContext,
  AgentSessionReadModelStateContext,
  AgentSessionsContext,
} from "@openducktor/frontend-core/sessions/session-contexts";
import { NotificationContext } from "@/state/notifications/notification-context";
import type { TasksStateContextValue } from "@openducktor/frontend-core/types/state-slices";
import type { AgentOperationsContextValue, WorkspaceStateContextValue } from "@/types/state-slices";
import { TaskWorkflowActionsContext } from "@openducktor/frontend-core/tasks/workflow/task-workflow-actions-context";
import {
  createTaskWorkflowActionsFixture,
  createNotificationContextFixture,
  createWorkspaceRecordFixture,
  createWorkspaceStateFixture,
} from "@/test-utils/shared-test-fixtures";
import {
  createAgentSessionFixture,
  createHookHarness as createSharedHookHarness,
  createTaskCardFixture,
  createSelectedSession,
} from "../agent-studio-test-utils";
import { BrowserRuntimeProvider } from "@/features/browser";
import type { AgentStudioSessionQuickActionOption } from "@openducktor/frontend-core/sessions/start/agent-studio-quick-actions";
import {
  createGitActionsFixture,
  createBuildToolsFixture,
} from "./agents-page-build-tools.test-support";
import {
  createAgentChatModelFixture,
  createAgentStudioHeaderModelFixture,
} from "./use-agents-page-shell-model.test-support";
import { createAgentOperationsFixture } from "@openducktor/frontend-core/test-support/agent-operations-fixture";
import { createFavoriteStateFixture } from "@openducktor/frontend-core/test-support/favorite-state-fixture";
import {
  TEST_RUNNER_ID,
  testRunnersList,
  sessionIdentityFixture,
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

const retryNavigationPersistence = mock(() => {});
const navigationPersistenceError = new Error("navigation failed");
const retryChatSettingsLoad = mock(() => undefined);
const retryGitProviderContext = mock(() => {});
const handleResolveRebaseConflict = mock(async () => false as const);

type SelectionState = ReturnType<
  typeof routeSessionModule.useAgentsPageRouteSessionModel
>["selection"];
type OrchestrationState = ReturnType<
  typeof orchestrationShellModule.useAgentsPageOrchestrationShellModel
>["orchestration"];

const agentStudioHeaderModel = createAgentStudioHeaderModelFixture();
const agentChatModel = createAgentChatModelFixture();

let workspaceState: Pick<
  WorkspaceStateContextValue,
  "activeWorkspace" | "activeBranch" | "branches"
>;
let tasksState: TasksStateContextValue;
let agentSessions = [createSession()];
let sessionStore = createAgentSessionsStore("/repo");
let repoSettingsState: RepoSettingsStateContract;
let agentOperations: AgentOperationsContextValue;
let selectionState: SelectionState;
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
  confirmLabel: "Start session",
  selectedModelSelection: null,
  selectedRuntimeKind: "opencode",
  modelPickerRuntimes: [],
  favoriteState: createFavoriteStateFixture(),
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
  onSelectTargetBranch: mock(() => {}),
  isStarting: false,
  onOpenChange: mock(() => {}),
  onConfirm: mock(() => {}),
};
let orchestrationState: OrchestrationState;
type OrchestrationShellArgs = Parameters<
  typeof orchestrationShellModule.useAgentsPageOrchestrationShellModel
>[0];
let lastOrchestrationWorkspaceId: string | null = null;
let lastOrchestrationGitProviderReadError: string | null = null;
let useAgentsPageShellModel: (typeof import("./use-agents-page-shell-model"))["useAgentsPageShellModel"];

const syncAgentSessionsStore = (): void => {
  sessionStore.setSessionCollection(() => createAgentSessionCollection(agentSessions));
};

const workspaceStateValue = (): WorkspaceStateContextValue =>
  createWorkspaceStateFixture({ workspaces: [], ...workspaceState });

const notificationContextValue = createNotificationContextFixture();

const readModelState = {
  sessionReadModelLoadState: { kind: "ready", workspaceId: "workspace-repo" },
  workspaceSessionRecordsError: null,
  reloadSessionReadModel: () => {},
  getSessionFault: () => null,
} as const;

const AppStateTestWrapper = ({ children }: PropsWithChildren): ReactElement => (
  <WorkspaceStateContext.Provider value={workspaceStateValue()}>
    <WorkspaceBranchStateContext.Provider value={workspaceStateValue()}>
      <TasksStateContext.Provider value={tasksState}>
        <AgentOperationsContext.Provider value={agentOperations}>
          <AgentSessionReadModelStateContext.Provider value={readModelState}>
            <AgentSessionsContext.Provider value={sessionStore}>
              <NotificationContext.Provider value={notificationContextValue}>
                <TaskWorkflowActionsContext.Provider value={createTaskWorkflowActionsFixture()}>
                  <BrowserRuntimeProvider>{children}</BrowserRuntimeProvider>
                </TaskWorkflowActionsContext.Provider>
              </NotificationContext.Provider>
            </AgentSessionsContext.Provider>
          </AgentSessionReadModelStateContext.Provider>
        </AgentOperationsContext.Provider>
      </TasksStateContext.Provider>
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
      navigationPersistenceError,
      navigationPersistenceOperation: "load" as const,
      isRetryingNavigationPersistence: false,
      retryNavigationPersistence,
      scheduleQueryUpdate: () => {},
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
        const { activeWorkspaceId, gitProviderReadError, routeSession, agentOperations } = args;
        lastOrchestrationWorkspaceId = activeWorkspaceId;
        const draftScope = {
          taskId: routeSession.selection.view.taskId,
          role: routeSession.selection.view.role,
          session: routeSession.selection.view.selectedSession.identity,
        };
        lastOrchestrationGitProviderReadError = gitProviderReadError;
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
            selection: routeSession.selection,
            composer: { workspaceId: activeWorkspaceId, draftScope },
            actions: {
              scheduleQueryUpdate: routeSession.scheduleQueryUpdate,
              openTaskDetails: args.openTaskDetails,
              runTaskQuickAction: args.runTaskQuickAction,
              runSessionStartWorkflow: args.runSessionStartWorkflow,
              ...agentOperations,
              assertCanPrepareSession: () => {},
              selectAgentStudioSelection: routeSession.selectAgentStudioSelection,
            },
          },
          orchestration: orchestrationState,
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
    activeWorkspace: createWorkspaceRecordFixture({
      workspaceId: "workspace-repo",
      workspaceName: "Repo",
    }),
    activeBranch: { name: "main", detached: false },
    branches: [],
  };
  tasksState = createTasksStateFixture({ tasks: [task] });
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
  selectionState = {
    routeSessionResolution: { kind: "none" },
    queryUpdate: null,
    view: {
      taskId: "task-1",
      role: "planner",
      launchActionId: "planner_initial",
      selectedTask: task,
      sessionsForTask: [toAgentSessionSummary(session)],
      selectedSession: createSelectedSession({ loadedSession: session }),
      isTaskReady: true,
    },
  };
  orchestrationState = {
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
  lastOrchestrationWorkspaceId = null;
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
      const onSelectionChange = mock<TaskArtifactsViewProps["onSelectionChange"]>(() => {});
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
      expect(lastOrchestrationWorkspaceId).toBe("workspace-repo");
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
      expect(state.navigationPersistenceError).toBe(navigationPersistenceError);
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
        tasksState.pendingMergedPullRequest!.pullRequest,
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
        repoSettings: repoSettingsState.repoSettings,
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
        selectedSession: {
          ...selectionState.view.selectedSession,
          loadedSession: null,
        },
        sessionsForTask: [],
      },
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
    const active = sessionIdentityFixture("after-handoff");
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
