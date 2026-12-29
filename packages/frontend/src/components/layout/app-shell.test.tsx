import {
  seedTestRunner,
  TEST_RUNNER_ID,
  testWorkspaceRecordCheckouts,
} from "@openducktor/frontend-core/test-support/runner-fixture";
import { ShortcutTestProviders } from "@/test-utils/shortcut-providers";
import { setupTestingLibraryFakeTimers } from "@openducktor/frontend-core/test-support/testing-library-fake-timers";
import { createWireTaskCardFixture } from "@openducktor/frontend-core/test-support/shared-test-fixtures";
import { savedSettingsResult } from "@/test-utils/settings-save-fixtures";
import { workspaceRefFixture } from "@openducktor/frontend-core/test-support/workspace-ref-fixture";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  jest,
  mock,
  onTestFinished,
  spyOn,
  test,
} from "bun:test";
import type { ClientConnection } from "@openducktor/frontend-core/connection/client-connection";
import {
  type ClientStorage,
  createMemoryClientStorage,
} from "@openducktor/frontend-core/platform/client-storage";
import { createTestClientConnection } from "@openducktor/frontend-core/test-support/test-client-connection";
import {
  type AgentSessionRecord,
  CLAUDE_RUNTIME_DESCRIPTOR,
  CODEX_RUNTIME_DESCRIPTOR,
  OPENCODE_RUNTIME_DESCRIPTOR,
  type EffectiveRepoConfig,
  type RepositoryGitProviderContext,
  type TaskMergeStatusSnapshot,
  type WorkspaceRecord,
  type WorkspaceSession,
} from "@openducktor/contracts";
import type { HostClient } from "@openducktor/host-client";
import type { QueryClient } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { type ReactElement, useEffect, useState } from "react";
import { Link, MemoryRouter, Navigate, Outlet, Route, Routes, useLocation } from "react-router";
import { toast } from "sonner";
import {
  buildMessage,
  buildSession,
} from "@openducktor/frontend-core/test-support/agent-chat-transcript-fixtures";
import { useAgentChatTranscriptModel } from "@openducktor/frontend-core/sessions/transcript/use-agent-chat-transcript-model";
import { MAX_SYNC_MESSAGES } from "@openducktor/frontend-core/sessions/transcript/agent-chat-transcript-model-build";
import { SessionMenuProvider } from "@/components/layout/sidebar/session-menu-provider";
import { ThemeProvider } from "@/components/layout/theme-provider";
import { WorkspaceDialogsProvider } from "@/components/layout/workspace-dialogs";
import { WorkspacePreviewTransitionGuardProvider } from "@/components/layout/workspace-preview-transition-guard";
import { createAgentSessionsStore } from "@openducktor/frontend-core/sessions/agent-sessions-store";
import {
  ActiveWorkspaceContext,
  RuntimeDefinitionsContext,
  TaskControlContext,
  TasksStateContext,
  useActiveWorkspaceContext,
} from "@openducktor/frontend-core/app-state/app-state-contexts";
import {
  ChecksStateContext,
  WorkspaceBranchStateContext,
  WorkspacePresenceContext,
  WorkspaceStateContext,
} from "@/state/app-state-contexts";
import {
  AgentSessionsContext,
  HostRuntimeStatusContext,
} from "@openducktor/frontend-core/sessions/session-contexts";
import { createSessionMessagesState } from "@openducktor/frontend-core/sessions/agent-orchestrator/support/messages";
import {
  NotificationContext,
  type NotificationContextValue,
} from "@/state/notifications/notification-context";
import { filesystemQueryKeys } from "@openducktor/frontend-core/queries/filesystem";
import { repositoryGitProviderContextQueryKeys } from "@openducktor/frontend-core/queries/git-provider-context";
import {
  runtimeDefinitionsQueryOptions,
  runtimeExecutableQueryOptions,
} from "@openducktor/frontend-core/queries/runtime";
import { platformQueryOptions } from "@openducktor/frontend-core/queries/system";
import { repoTaskDataQueryOptions } from "@openducktor/frontend-core/queries/tasks";
import { agentSessionQueryKeys } from "@openducktor/frontend-core/queries/agent-sessions";
import { RECENT_ITEMS_STORAGE_KEY } from "@/features/command-palette/constants";
import { CommandPaletteProvider } from "@/features/command-palette/command-palette-provider";
import type { CommandPaletteShell } from "@/features/command-palette/command-palette-types";
import type { RecentItem } from "@/features/command-palette/recent-items";
import { documentVisibility } from "@/features/session-navigation/document-visibility";
import { SessionReadStateProvider } from "@openducktor/frontend-core/sessions/navigation/session-read-state";
import { VisibleSessionTargetProvider } from "@openducktor/frontend-core/sessions/navigation/visible-session-target";
import {
  repoConfigQueryOptions,
  settingsSnapshotQueryOptions,
} from "@openducktor/frontend-core/queries/workspace";
import { DiagnosticsAutoOpenProvider } from "@/state/providers/diagnostics-auto-open-provider";
import { ManualMergeCheckProvider } from "@/state/providers/manual-merge-check-provider";
import { ManualPullRequestSyncProvider } from "@/state/providers/manual-pull-request-sync-provider";
import { WorkspaceActivityContext } from "@openducktor/frontend-core/workspace-activity/workspace-activity-context";
import { SettingsModalProvider } from "@/components/features/settings/settings-modal";
import { FeatureTourProvider } from "@/features/feature-tour/feature-tour-context";
import { FeatureTourDialogHost } from "@/features/feature-tour/feature-tour-dialog-host";
import { featureTourDialogLoader } from "@/features/feature-tour/feature-tour-dialog-loader";
import { DiagnosticsPanelProvider } from "@/components/features/diagnostics";
import {
  type TaskWorkflowActions,
  TaskWorkflowActionsContext,
} from "@openducktor/frontend-core/tasks/workflow/task-workflow-actions-context";
import { replaceNavigatorClipboard } from "@/test-utils/mock-clipboard";
import {
  createChecksStateFixture,
  createGitProviderContextFixture,
  createHostRuntimeStatusContextValue,
  createSettingsSnapshotFixture,
  createTaskCardFixture,
  createTaskStoreCheckFixture,
  createTaskWorkflowActionsFixture,
  createWorkspaceActivityObserverStub,
} from "@/test-utils/shared-test-fixtures";
import {
  localOnlyProviderSetupClient,
  type LocalWorkspaceDetails,
  localOnlyWorkspaceDetails,
} from "@/test-utils/workspace-provider-setup-fixture";
import type { TasksStateContextValue } from "@openducktor/frontend-core/types/state-slices";
import type {
  ActiveWorkspace,
  ChecksStateContextValue,
  WorkspaceBranchStateContextValue,
  WorkspacePresenceContextValue,
  WorkspaceStateContextValue,
} from "@/types/state-slices";
import { AppShell } from "./app-shell";
import type { ResolvedTaskCard as TaskCard } from "@openducktor/workflows";

// The shell loads these views lazily. Load them here, so no test pays for the first load.
await import("@/features/feature-tour/feature-tour-dialog");
await import("@/components/features/settings/settings-dialog");
await import("@/pages/onboarding/onboarding-page");

setupTestingLibraryFakeTimers();

const LEFT_SIDEBAR_STORAGE_KEY = "openducktor:app-shell:left-sidebar";
const SESSION_SCOPE_STORAGE_KEY = "openducktor:sidebar:session-scope";

const activeWorkspace = {
  workspaceId: "workspace-1",
  workspaceName: "OpenDucktor",
  abbreviation: null,
  tileColor: null,
  iconDataUrl: undefined,
  isActive: true,
  checkouts: testWorkspaceRecordCheckouts("/repo"),
} satisfies WorkspaceRecord;

const activeRepoConfig = {
  workspaceId: activeWorkspace.workspaceId,
  workspaceName: activeWorkspace.workspaceName,
  environment: {},
  checkouts: [{ runnerId: TEST_RUNNER_ID, checkout: { repoPath: "/repo" } }],
  branchPrefix: "odt",
  defaultTargetBranch: { remote: "origin", branch: "main" },
  git: {},
  hooks: { beforeWorktreeRemoval: [] },
  actions: { items: [], defaultActionId: null },
  worktreeCopyPaths: [],
  promptOverrides: {},
  promptAppends: {},
  agentDefaults: {},
  agentStudioState: { openTaskIds: [] },
  blockedSharedSettings: null,
} satisfies EffectiveRepoConfig;

const taskControlValue = {
  refreshTaskData: async () => {},
  loadWorkspaceTasks: async () => {},
  refreshTasksWithOptions: async () => {},
  clearTaskData: () => {},
  setIsLoadingTasks: () => {},
};

const notificationContextValue = {
  deliveryFailure: null,
  getCapability: async () => ({
    platform: "unavailable" as const,
    supported: false,
    permission: "not_applicable" as const,
    canGuaranteeSilent: false,
    canOpenSystemSettings: false,
  }),
  requestPermission: async () => {
    throw new Error("Unexpected notification permission request.");
  },
  openSystemSettings: async () => {},
  previewCue: async () => {},
  testInApp: async () => {},
  testOs: async () => ({ status: "shown" as const }),
  registerNavigator: () => () => {},
  sessionStartNotifications: {
    publishSessionStarted: () => {},
    publishSessionError: async () => true,
    markInAppFeedbackHandled: () => {},
    reportFailure: () => {},
  },
} satisfies NotificationContextValue;

class MemoryStorage implements Storage {
  readonly #items = new Map<string, string>();

  get length(): number {
    return this.#items.size;
  }

  clear(): void {
    this.#items.clear();
  }

  getItem(key: string): string | null {
    return this.#items.get(key) ?? null;
  }

  key(index: number): string | null {
    return [...this.#items.keys()][index] ?? null;
  }

  removeItem(key: string): void {
    this.#items.delete(key);
  }

  setItem(key: string, value: string): void {
    this.#items.set(key, value);
  }
}

const originalLocalStorageDescriptor = Object.getOwnPropertyDescriptor(globalThis, "localStorage");

const installLocalStorage = (storage: Storage): void => {
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: storage,
  });
};

const createWorkspaceState = (
  overrides: Partial<WorkspaceStateContextValue> = {},
): WorkspaceStateContextValue => ({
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
    throw new Error("Not used");
  },
  selectWorkspace: async () => undefined,
  reorderWorkspaces: async () => undefined,
  refreshBranches: async () => undefined,
  switchBranch: async () => undefined,
  loadRepoSettings: async () => {
    throw new Error("loadRepoSettings is not used in this test");
  },
  detectGithubRepository: async () => null,
  previewSettingsSnapshotRuntime: async () => ({ impact: null }),
  saveSettingsSnapshot: async () => savedSettingsResult(),
  saveAgentModelFavorites: async () => {
    throw new Error("saveAgentModelFavorites is not used in this test");
  },
  ...overrides,
});

const createWorkspaceBranchState = (
  overrides: Partial<WorkspaceBranchStateContextValue> = {},
): WorkspaceBranchStateContextValue => ({
  activeWorkspace,
  branches: [],
  activeBranch: null,
  isLoadingBranches: false,
  isSwitchingBranch: false,
  branchSyncDegraded: false,
  switchBranch: async () => undefined,
  ...overrides,
});

type RenderAppShellForTestOptions = {
  closedOnly?: boolean;
  closedWorkspaces?: WorkspaceRecord[];
  incompleteRemovals?: WorkspaceStateContextValue["incompleteRemovals"];
  extraWorkspaces?: WorkspaceRecord[];
  initialEntry?: string;
  initiallyUnselectedWorkspace?: boolean;
  isLoadingRuntimeDefinitions?: boolean;
  runtimeDefinitionsError?: string | null;
  workspaceAdd?: (input: LocalWorkspaceDetails) => Promise<WorkspaceRecord>;
  workspacePresence?: Partial<WorkspacePresenceContextValue>;
  routeElement?: ReactElement;
  prepareQueryClient?: (queryClient: QueryClient) => void;
  /** Host storage of the connection, such as a saved Recent list. */
  storage?: ClientStorage;
  sessionContent?: ReactElement;
  /** Tasks that the task state shows for the active workspace, by repository path. */
  tasksByWorkspaceId?: Record<string, TaskCard[]>;
  taskWorkflowActions?: Partial<TaskWorkflowActions>;
};

function CurrentRoute(): ReactElement {
  const location = useLocation();

  return (
    <>
      <div data-testid="current-route">{location.pathname}</div>
      <div data-testid="current-address">{`${location.pathname}${location.search}`}</div>
    </>
  );
}

const createChecksState = (): ChecksStateContextValue => createChecksStateFixture();

const createTasksState = (tasks: TaskCard[] = []): TasksStateContextValue => ({
  tasksAreCurrent: true,
  isForegroundLoadingTasks: false,
  isRefreshingTasksInBackground: false,
  isLoadingTasks: false,
  detectingPullRequestTaskIds: new Set<string>(),
  linkingMergedPullRequestTaskId: null,
  unlinkingPullRequestTaskIds: new Set<string>(),
  pendingMergedPullRequest: null,
  tasks,
  refreshTasks: async () => undefined,
  syncPullRequests: async () => undefined,
  linkMergedPullRequest: async () => undefined,
  cancelLinkMergedPullRequest: () => undefined,
  unlinkPullRequest: async () => undefined,
  createTask: async () => undefined,
  updateTask: async () => undefined,
  setTaskTargetBranch: async () => undefined,
  deleteTask: async () => undefined,
  closeTask: async (taskId: string) => createWireTaskCardFixture({ id: taskId, status: "closed" }),
  removeTaskWorktree: async () => undefined,
  resetTaskImplementation: async (taskId: string) => createWireTaskCardFixture({ id: taskId }),
  resetTask: async (taskId: string) => createWireTaskCardFixture({ id: taskId }),
});

function AppShellTestEnvironment({
  options,
  connection,
  settingsSnapshot,
}: {
  options: RenderAppShellForTestOptions;
  connection: ClientConnection;
  settingsSnapshot: ReturnType<typeof createSettingsSnapshotFixture>;
}): ReactElement {
  const startsWithWorkspaces =
    !options.closedOnly && (options.workspacePresence?.hasWorkspaces ?? true);
  const [workspaces, setWorkspaces] = useState<WorkspaceRecord[]>(
    startsWithWorkspaces ? [activeWorkspace, ...(options.extraWorkspaces ?? [])] : [],
  );
  const [currentWorkspace, setCurrentWorkspace] = useState<WorkspaceRecord | null>(
    startsWithWorkspaces ? activeWorkspace : null,
  );
  const [currentActiveWorkspace, setCurrentActiveWorkspace] = useState<ActiveWorkspace | null>(
    startsWithWorkspaces && !options.initiallyUnselectedWorkspace ? activeWorkspace : null,
  );
  useEffect(() => {
    if (options.initiallyUnselectedWorkspace) setCurrentActiveWorkspace(activeWorkspace);
  }, [options.initiallyUnselectedWorkspace]);
  const publishesWorkspaceAfterAdd = options.workspaceAdd !== undefined;
  const hasWorkspaces =
    options.closedOnly ||
    (publishesWorkspaceAfterAdd ? workspaces.length > 0 : startsWithWorkspaces);
  const createWorkspace = async (input: LocalWorkspaceDetails): Promise<WorkspaceRecord> => {
    if (!options.workspaceAdd) throw new Error("Not used");
    const workspace = await options.workspaceAdd(input);
    setWorkspaces([workspace]);
    setCurrentWorkspace(workspace);
    setCurrentActiveWorkspace(workspace);
    return workspace;
  };

  return (
    <MemoryRouter initialEntries={[options.initialEntry ?? "/kanban"]} useTransitions={false}>
      <CurrentRoute />
      <ShortcutTestProviders connection={connection}>
        <ThemeProvider>
          <ActiveWorkspaceContext.Provider
            value={{
              activeWorkspace: currentActiveWorkspace,
              setActiveWorkspace: setCurrentActiveWorkspace,
            }}
          >
            <WorkspacePresenceContext.Provider
              value={{
                hasLoadedWorkspaceList: true,
                workspaceRecordsAreCurrent: true,
                isLoadingWorkspaces: false,
                workspaceLoadError: null,
                retryWorkspaces: async () => {},
                ...options.workspacePresence,
                hasWorkspaces,
              }}
            >
              <WorkspaceStateContext.Provider
                value={createWorkspaceState({
                  workspaces,
                  closedWorkspaces: options.closedOnly
                    ? [{ ...activeWorkspace, isActive: false }]
                    : (options.closedWorkspaces ?? []),
                  incompleteRemovals: options.incompleteRemovals ?? [],
                  activeWorkspace: currentWorkspace,
                  commitWorkspaceProviderSetup: async (input) => ({
                    workspace: await createWorkspace(localOnlyWorkspaceDetails(input)),
                    registrationSaved: true,
                    settingsSaved: true,
                    credentialsSaved: true,
                    phase: "complete",
                    error: null,
                  }),
                  selectWorkspace: async (workspaceId) => {
                    const selected = workspaces.find(
                      (workspace) => workspace.workspaceId === workspaceId,
                    );
                    if (!selected) throw new Error(`Unknown workspace: ${workspaceId}`);
                    setWorkspaces((current) =>
                      current.map((workspace) => ({
                        ...workspace,
                        isActive: workspace.workspaceId === workspaceId,
                      })),
                    );
                    setCurrentWorkspace({ ...selected, isActive: true });
                    setCurrentActiveWorkspace(selected);
                  },
                })}
              >
                <WorkspaceBranchStateContext.Provider
                  value={createWorkspaceBranchState({ activeWorkspace: currentWorkspace })}
                >
                  <RuntimeDefinitionsContext.Provider
                    value={{
                      runtimeDefinitions: [],
                      availableRuntimeDefinitions: [],
                      agentRuntimes: settingsSnapshot.agentRuntimes,
                      isLoadingRuntimeDefinitions: options.isLoadingRuntimeDefinitions ?? false,
                      runtimeDefinitionsError: options.runtimeDefinitionsError ?? null,
                      isLoadingRuntimeSettings: false,
                      runtimeSettingsError: null,
                      hasRuntimeSettingsSnapshot: true,
                      refreshRuntimeSettings: async () => {},
                      refreshRuntimeDefinitions: async () => [],
                      loadRepoRuntimeCatalog: async () => {
                        throw new Error("loadRepoRuntimeCatalog is not used in this test");
                      },
                      loadRepoRuntimeFileSearch: async () => {
                        throw new Error("loadRepoRuntimeFileSearch is not used in this test");
                      },
                    }}
                  >
                    <HostRuntimeStatusContext.Provider
                      value={createHostRuntimeStatusContextValue({ statusByKind: {} })}
                    >
                      <DiagnosticsAutoOpenProvider>
                        <ChecksStateContext.Provider value={createChecksState()}>
                          <TasksStateContext.Provider
                            value={createTasksState(
                              options.tasksByWorkspaceId?.[currentWorkspace?.workspaceId ?? ""],
                            )}
                          >
                            <TaskControlContext.Provider value={taskControlValue}>
                              <AgentSessionsContext.Provider
                                value={createAgentSessionsStore("/repo")}
                              >
                                <NotificationContext.Provider value={notificationContextValue}>
                                  <WorkspaceActivityContext.Provider
                                    value={createWorkspaceActivityObserverStub()}
                                  >
                                    <WorkspacePreviewTransitionGuardProvider>
                                      <WorkspaceDialogsProvider>
                                        <FeatureTourProvider>
                                          <SettingsModalProvider>
                                            <DiagnosticsPanelProvider>
                                              <TaskWorkflowActionsContext.Provider
                                                value={createTaskWorkflowActionsFixture(
                                                  options.taskWorkflowActions,
                                                )}
                                              >
                                                <Routes>
                                                  <Route
                                                    element={
                                                      <ManualPullRequestSyncProvider>
                                                        <ManualMergeCheckProvider>
                                                          {options.routeElement ?? <AppShell />}
                                                        </ManualMergeCheckProvider>
                                                      </ManualPullRequestSyncProvider>
                                                    }
                                                  >
                                                    <Route
                                                      path="/kanban"
                                                      element={<main>Kanban</main>}
                                                    />
                                                    <Route
                                                      path="/sessions"
                                                      element={
                                                        options.sessionContent ? (
                                                          <div key={currentWorkspace?.workspaceId}>
                                                            {options.sessionContent}
                                                          </div>
                                                        ) : (
                                                          <main>Sessions</main>
                                                        )
                                                      }
                                                    />
                                                    <Route
                                                      path="/onboarding"
                                                      element={<Navigate to="/kanban" replace />}
                                                    />
                                                    <Route
                                                      path="/usage"
                                                      element={<main>Usage</main>}
                                                    />
                                                  </Route>
                                                </Routes>
                                                {/* `ApplicationOverlays` mounts the tour host. */}
                                                <FeatureTourDialogHost />
                                              </TaskWorkflowActionsContext.Provider>
                                            </DiagnosticsPanelProvider>
                                          </SettingsModalProvider>
                                        </FeatureTourProvider>
                                      </WorkspaceDialogsProvider>
                                    </WorkspacePreviewTransitionGuardProvider>
                                  </WorkspaceActivityContext.Provider>
                                </NotificationContext.Provider>
                              </AgentSessionsContext.Provider>
                            </TaskControlContext.Provider>
                          </TasksStateContext.Provider>
                        </ChecksStateContext.Provider>
                      </DiagnosticsAutoOpenProvider>
                    </HostRuntimeStatusContext.Provider>
                  </RuntimeDefinitionsContext.Provider>
                </WorkspaceBranchStateContext.Provider>
              </WorkspaceStateContext.Provider>
            </WorkspacePresenceContext.Provider>
          </ActiveWorkspaceContext.Provider>
        </ThemeProvider>
      </ShortcutTestProviders>
    </MemoryRouter>
  );
}

// Host commands of the test host. Each describe block sets them in `beforeEach`.
let hostFakes: Partial<HostClient> = {};
const configureHostFakes = (client: Partial<HostClient>): void => {
  hostFakes = client;
};

const renderAppShellForTest = (
  options: RenderAppShellForTestOptions = {},
): Promise<ReturnType<typeof render>> => {
  const connection = createTestClientConnection({
    client: {
      workspaceGetKeyboardShortcuts: async () => ({ version: 1, overrides: {} }),
      browserTabsList: async () => ({ tabs: [] }),
      browserStateRead: async () => ({ kind: "no_window" }),
      ...localOnlyProviderSetupClient(),
      ...hostFakes,
    },
    ...(options.storage && { storage: options.storage }),
  });
  const { queryClient } = connection;
  seedTestRunner(queryClient);
  queryClient.setQueryData(["keyboard-shortcuts"], { version: 1, overrides: {} });
  const settingsSnapshot = createSettingsSnapshotFixture();
  queryClient.setQueryData(settingsSnapshotQueryOptions().queryKey, settingsSnapshot);
  queryClient.setQueryData(settingsSnapshotQueryOptions(TEST_RUNNER_ID).queryKey, settingsSnapshot);
  queryClient.setQueryData(
    repoConfigQueryOptions(activeWorkspace.workspaceId, TEST_RUNNER_ID).queryKey,
    activeRepoConfig,
  );
  queryClient.setQueryData(runtimeDefinitionsQueryOptions().queryKey, [
    OPENCODE_RUNTIME_DESCRIPTOR,
    CODEX_RUNTIME_DESCRIPTOR,
    CLAUDE_RUNTIME_DESCRIPTOR,
  ]);
  for (const kind of ["opencode", "codex", "claude"] as const) {
    queryClient.setQueryData(runtimeExecutableQueryOptions(TEST_RUNNER_ID, kind, "").queryKey, {
      kind,
      path: "",
      ok: false,
      version: null,
      error: "Path is empty.",
    });
  }
  // Keep the seeded listing fresh for the whole test. A stale refetch would call the unconfigured test host.
  queryClient.setQueryData(
    filesystemQueryKeys.directory(TEST_RUNNER_ID),
    {
      currentPath: "/repo",
      currentPathIsGitRepo: true,
      parentPath: "/",
      homePath: "/repo",
      entries: [],
    },
    { updatedAt: Date.now() + 60_000 },
  );
  options.prepareQueryClient?.(queryClient);

  // Shell providers publish their initial host and shortcut state after render.
  return act(async () =>
    render(
      <AppShellTestEnvironment
        options={options}
        connection={connection}
        settingsSnapshot={settingsSnapshot}
      />,
    ),
  );
};

async function prepareFirstWorkspace() {
  expect(screen.getByTestId("current-route").textContent).toBe("/onboarding");
  fireEvent.click(screen.getByRole("button", { name: "Configure coding agents" }));
  fireEvent.click(screen.getByRole("button", { name: "Continue to notifications" }));
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Continue without a coding agent" }));
  });
  fireEvent.click(screen.getByRole("button", { name: "Continue to workspace" }));
  expect(screen.getByRole("button", { name: "Back to notifications" })).toBeDefined();
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Use this folder" }));
  });
  expect(screen.getByLabelText("Selected repository path").textContent).toBe("/repo");
  const continueToModels = screen.getByRole<HTMLButtonElement>("button", {
    name: "Continue",
  });
  await waitFor(() => expect(continueToModels.disabled).toBe(false));
  fireEvent.click(continueToModels);
  return screen.findByRole("button", { name: "Create workspace" });
}

// The shell loads these views in real time, and the fake clock of findBy does not wait for them.
await Promise.all([
  featureTourDialogLoader.load(),
  import("@/components/features/repository/open-repository-modal"),
  import("@/components/features/settings/settings-dialog"),
  import("@/pages/onboarding/onboarding-page"),
]);

describe("AppShell", () => {
  beforeEach(() => {
    installLocalStorage(new MemoryStorage());
    configureHostFakes({
      tasksList: async () => [],
      workspaceSessionListActive: async () => [],
      agentSessionsListForTasks: async () => [],
      workspaceGetGitProviderContext: async () => null,
    });
  });

  afterEach(() => {
    cleanup();
    configureHostFakes({});
    if (originalLocalStorageDescriptor) {
      Object.defineProperty(globalThis, "localStorage", originalLocalStorageDescriptor);
      return;
    }

    Reflect.deleteProperty(globalThis, "localStorage");
  });

  test("opens a new draft session immediately on the first menu click without a modal", async () => {
    const SessionsLocation = () => {
      const location = useLocation();
      return (
        <main data-testid="sessions-location">{`${location.pathname}${location.search}`}</main>
      );
    };
    await renderAppShellForTest({ sessionContent: <SessionsLocation /> });
    fireEvent.click(screen.getByRole("button", { name: "More actions for OpenDucktor" }));
    fireEvent.click(await screen.findByRole("button", { name: "New session" }));

    expect(screen.queryByRole("dialog", { name: "New session" })).toBeNull();
    const location = await screen.findByTestId("sessions-location");
    expect(location.textContent).toMatch(
      /^\/sessions\?workspace=workspace-1&kind=workspace&draft=.+/,
    );
  });

  test("keeps the active repo config loaded outside Agent Studio", async () => {
    const updatedConfig = { ...activeRepoConfig, branchPrefix: "updated" };
    const workspaceGetRepoConfig = mock(async () => updatedConfig);
    configureHostFakes({ ...hostFakes, workspaceGetRepoConfig });
    const queryClients: QueryClient[] = [];
    await renderAppShellForTest({
      prepareQueryClient: (client) => {
        queryClients.push(client);
      },
    });

    const queryKey = repoConfigQueryOptions(activeWorkspace.workspaceId, TEST_RUNNER_ID).queryKey;
    await act(async () => {
      await queryClients[0]?.invalidateQueries({ queryKey, exact: true });
    });
    expect(workspaceGetRepoConfig).toHaveBeenCalledWith(
      activeWorkspace.workspaceId,
      TEST_RUNNER_ID,
    );
    expect(queryClients[0]?.getQueryData(queryKey)).toEqual(updatedConfig);
  });

  test("waits for the workspace list before choosing an entry path", async () => {
    await renderAppShellForTest({ workspacePresence: { isLoadingWorkspaces: true } });

    expect(screen.getByRole("status").textContent).toContain("Loading workspaces");
    expect(screen.queryByText("Kanban")).toBeNull();
  });

  test("shows host-wide Usage after the workspace list loads without workspaces or fails", async () => {
    // Usage waits for the list, so it mounts once: a second mount would cancel its read.
    const loading = await renderAppShellForTest({
      initialEntry: "/usage",
      workspacePresence: { isLoadingWorkspaces: true, hasWorkspaces: false },
    });
    expect(screen.getByText("Loading workspaces…")).toBeTruthy();
    loading.unmount();

    const view = await renderAppShellForTest({
      initialEntry: "/usage",
      workspacePresence: { hasWorkspaces: false },
    });
    expect(screen.getByRole("link", { name: "Setup" })).toBeTruthy();
    expect(screen.getByText("Usage", { selector: "main main" })).toBeTruthy();
    view.unmount();

    await renderAppShellForTest({
      initialEntry: "/usage",
      workspacePresence: {
        hasWorkspaces: false,
        hasLoadedWorkspaceList: false,
        workspaceLoadError: new Error("Workspace list unavailable"),
      },
    });
    expect(screen.getByRole("link", { name: "Setup" })).toBeTruthy();
    expect(
      screen.queryByRole("heading", { name: "OpenDucktor could not load your workspaces" }),
    ).toBeNull();
  });

  test("does not open the repository modal while selecting an existing workspace on startup", async () => {
    await renderAppShellForTest({ initiallyUnselectedWorkspace: true });

    await waitFor(() => expect(screen.getByText("OpenDucktor", { selector: "p" })).toBeTruthy());
    expect(screen.queryByRole("dialog", { name: /^(New workspace|Open a workspace)$/ })).toBeNull();
  });

  test("opens the repository modal when only closed workspaces exist", async () => {
    await renderAppShellForTest({ closedOnly: true });

    expect(await screen.findByRole("dialog", { name: "Open a workspace" })).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Closed workspaces" })).toBeTruthy();
  });

  test("shows the workspace load error and stays on that screen when Retry fails", async () => {
    const retryWorkspaces = mock(async () => {
      throw new Error("Workspace list still unavailable");
    });
    await renderAppShellForTest({
      workspacePresence: {
        hasWorkspaces: false,
        hasLoadedWorkspaceList: false,
        workspaceLoadError: new Error("Workspace list unavailable"),
        retryWorkspaces,
      },
    });

    const errorHeading = { name: "OpenDucktor could not load your workspaces" };
    expect(screen.getByRole("heading", errorHeading)).toBeTruthy();
    expect(screen.getByText("Workspace list unavailable")).toBeTruthy();
    expect(screen.queryByText("Kanban")).toBeNull();

    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Retry" })));
    expect(retryWorkspaces).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("heading", errorHeading)).toBeTruthy();
    expect(screen.queryByText("Kanban")).toBeNull();
  });

  test("keeps cached workspaces visible after a background refresh fails", async () => {
    await renderAppShellForTest({
      workspacePresence: { workspaceLoadError: new Error("Workspace refresh unavailable") },
    });

    expect(document.querySelector("main")?.textContent).toBe("Kanban");
    expect(
      screen.queryByRole("heading", { name: "OpenDucktor could not load your workspaces" }),
    ).toBeNull();
  });

  test("keeps onboarding visible when a cached empty workspace list refresh fails", async () => {
    await renderAppShellForTest({
      initialEntry: "/onboarding",
      workspacePresence: {
        hasWorkspaces: false,
        workspaceLoadError: new Error("Workspace refresh unavailable"),
      },
    });

    expect(
      await screen.findByRole("heading", { name: "Set up your local coding workspace" }),
    ).toBeTruthy();
    expect(
      screen.queryByRole("heading", { name: "OpenDucktor could not load your workspaces" }),
    ).toBeNull();
  });

  test("redirects an empty workspace from kanban to onboarding", async () => {
    await renderAppShellForTest({ workspacePresence: { hasWorkspaces: false } });

    await waitFor(() =>
      expect(screen.getByTestId("current-route").textContent).toBe("/onboarding"),
    );
    expect(
      await screen.findByRole("heading", { name: "Set up your local coding workspace" }),
    ).toBeTruthy();
    expect(screen.queryByText("Kanban")).toBeNull();
  });

  test("redirects onboarding to kanban when a workspace exists", async () => {
    await renderAppShellForTest({ initialEntry: "/onboarding" });

    await waitFor(() => expect(screen.getByTestId("current-route").textContent).toBe("/kanban"));
    expect(document.querySelector("main")?.textContent).toBe("Kanban");
    expect(
      screen.queryByRole("heading", { name: "Set up your local coding workspace" }),
    ).toBeNull();
    // A redirect is not a finished onboarding, so the tour stays closed.
    expect(screen.queryByText("Welcome to OpenDucktor")).toBeNull();
  });

  test("keeps the workspace draft after failure and exits onboarding after a ready retry", async () => {
    const failedWorkspaceAdd = Promise.withResolvers<WorkspaceRecord>();
    const workspaceAddResult = Promise.withResolvers<WorkspaceRecord>();
    const initialTaskLoad = Promise.withResolvers<void>();
    const platformLoad = Promise.withResolvers<void>();
    const workspaceAdd = mock(async () => workspaceAddResult.promise).mockImplementationOnce(
      async () => failedWorkspaceAdd.promise,
    );
    const createdWorkspace = {
      ...activeWorkspace,
      workspaceId: "repo",
      workspaceName: "repo",
    } satisfies WorkspaceRecord;
    await renderAppShellForTest({
      workspacePresence: { hasWorkspaces: false },
      workspaceAdd,
      prepareQueryClient: (queryClient) => {
        void queryClient.fetchQuery({
          ...repoTaskDataQueryOptions(workspaceRefFixture(createdWorkspace.workspaceId)),
          queryFn: async () => {
            await initialTaskLoad.promise;
            return { tasks: [] };
          },
        });
        void queryClient.fetchQuery({
          ...platformQueryOptions(TEST_RUNNER_ID),
          queryFn: async () => {
            await platformLoad.promise;
            return "darwin" as const;
          },
        });
      },
    });

    const openRepositoryButton = await prepareFirstWorkspace();
    expect(workspaceAdd).not.toHaveBeenCalled();
    await act(async () => {
      fireEvent.click(openRepositoryButton);
    });
    expect(screen.getByRole<HTMLButtonElement>("button", { name: "Back" }).disabled).toBe(true);

    await act(async () => failedWorkspaceAdd.reject(new Error("Repository open failed")));

    expect(screen.getByText("Repository open failed")).toBeDefined();
    expect(screen.getByTestId("current-route").textContent).toBe("/onboarding");
    expect(screen.getByRole<HTMLButtonElement>("button", { name: "Back" }).disabled).toBe(false);

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Create workspace" }));
    });

    expect(screen.getByRole("button", { name: "Creating workspace..." })).toBeDefined();
    expect(screen.getByRole<HTMLButtonElement>("button", { name: "Back" }).disabled).toBe(true);
    expect(screen.getByTestId("current-route").textContent).toBe("/onboarding");
    expect(screen.queryByText("Kanban")).toBeNull();
    expect(workspaceAdd).toHaveBeenCalledTimes(2);
    expect(workspaceAdd).toHaveBeenLastCalledWith({
      repoPath: "/repo",
      defaultTargetBranch: { branch: "main" },
      workspaceId: "repo",
      workspaceName: "repo",
    });

    const mainFrames: string[] = [];
    const frameObserver = new MutationObserver(() => {
      mainFrames.push(document.querySelector("main")?.textContent ?? "");
    });
    frameObserver.observe(document.body, { childList: true, subtree: true });
    onTestFinished(() => frameObserver.disconnect());

    await act(async () => {
      workspaceAddResult.resolve(createdWorkspace);
      await workspaceAddResult.promise;
      await Promise.resolve();
    });

    expect(screen.getByTestId("current-route").textContent).toBe("/onboarding");
    expect(screen.getByText("Preparing your workspace…")).toBeTruthy();

    await act(async () => initialTaskLoad.resolve());
    await act(async () => {
      jest.advanceTimersByTime(0);
    });

    expect(screen.getByTestId("current-route").textContent).toBe("/onboarding");

    await act(async () => platformLoad.resolve());
    await act(async () => jest.advanceTimersByTime(0));

    await waitFor(() => expect(screen.getByTestId("current-route").textContent).toBe("/kanban"));
    expect(document.querySelector("main")?.textContent).toBe("Kanban");
    expect(mainFrames).toContain("Kanban");
    expect(mainFrames).not.toContain("");
    expect(screen.queryByRole("heading", { name: "Open your first workspace" })).toBeNull();
    const tour = await screen.findByRole("dialog");
    expect(within(tour).getByText("1 of 9")).toBeDefined();
    expect(within(tour).getByRole("heading", { name: "Welcome to OpenDucktor" })).toBeDefined();
    // This flow renders the app shell and several onboarding stages.
  }, 2_500);

  test("moves from welcome to runtime setup without mounting the workspace shell", async () => {
    await renderAppShellForTest({ workspacePresence: { hasWorkspaces: false } });

    fireEvent.click(screen.getByRole("button", { name: "Configure coding agents" }));

    expect(screen.getByRole("heading", { name: "Configure coding agents" })).toBeTruthy();
    expect(screen.getAllByText("Executable path")).toHaveLength(3);
    expect(screen.queryByText("Kanban")).toBeNull();
  });

  test("keeps the settings trigger available when the sidebar is collapsed", async () => {
    await renderAppShellForTest();

    await waitFor(() => expect(screen.getByRole("button", { name: "Settings" })).toBeTruthy());

    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Hide sidebar" })));

    const collapsedSettingsButton = screen.getByRole("button", { name: "Settings" });
    expect(collapsedSettingsButton.getAttribute("aria-label")).toBe("Settings");
    expect(collapsedSettingsButton.getAttribute("title")).toBe("Settings (Ctrl+,)");
    expect(collapsedSettingsButton.textContent?.trim()).toBe("");
  });

  test("shows the Usage and Workflows links only in the expanded sidebar", async () => {
    await renderAppShellForTest();

    await waitFor(() => expect(screen.getByRole("link", { name: "Workflows" })).toBeTruthy());
    expect(screen.getByRole("link", { name: "Usage" })).toBeTruthy();
    expect(screen.queryByText("This computer")).toBeNull();
    expect(screen.queryByRole("button", { name: "Workspace runner" })).toBeNull();

    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Hide sidebar" })));

    expect(screen.queryByRole("link", { name: "Usage" })).toBeNull();
    expect(screen.queryByRole("link", { name: "Workflows" })).toBeNull();
  });

  test("opens diagnostics from the collapsed trigger while checks run", async () => {
    globalThis.localStorage.setItem(LEFT_SIDEBAR_STORAGE_KEY, "collapsed");
    await renderAppShellForTest({ isLoadingRuntimeDefinitions: true });

    const diagnosticsButton = screen.getByRole("button", {
      name: "Open diagnostics: Checking...",
    });
    await act(async () => fireEvent.click(diagnosticsButton));
    expect(screen.getByRole("heading", { name: "Diagnostics" })).toBeTruthy();
  });

  test("shows a critical diagnostic and does not open it again when the sidebar changes", async () => {
    globalThis.localStorage.setItem(LEFT_SIDEBAR_STORAGE_KEY, "collapsed");
    await renderAppShellForTest({ runtimeDefinitionsError: "Runtime definitions failed" });

    // Critical diagnostics auto-open the sheet, so Radix hides background controls.
    const diagnosticsButton = screen.getByRole("button", {
      hidden: true,
      name: "Open diagnostics: Critical issue",
    });
    expect(diagnosticsButton.getAttribute("title")).toBe("Open diagnostics: Critical issue");
    expect(diagnosticsButton.textContent?.trim()).toBe("");
    expect(screen.getByRole("heading", { name: "Diagnostics" })).toBeTruthy();

    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Close" })));
    await act(async () => jest.advanceTimersByTime(0));
    await waitFor(() => expect(screen.queryByRole("heading", { name: "Diagnostics" })).toBeNull());

    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Show sidebar" })));
    expect(screen.getByRole("button", { name: "Hide sidebar" })).toBeTruthy();
    expect(screen.queryByRole("heading", { name: "Diagnostics" })).toBeNull();

    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Hide sidebar" })));
    expect(screen.getByRole("button", { name: "Show sidebar" })).toBeTruthy();
    expect(screen.queryByRole("heading", { name: "Diagnostics" })).toBeNull();
  });

  test("opens the sidebar by default and restores each saved state", async () => {
    let view = await renderAppShellForTest();
    const mainContent = document.querySelector('[data-main-scroll-container="true"]');
    const shellRoot = mainContent?.closest(".app-shell");
    expect(shellRoot?.getAttribute("data-sidebar-state")).toBe("open");
    expect(screen.queryByRole("button", { name: "Show sidebar" })).toBeNull();
    expect(globalThis.localStorage.getItem(LEFT_SIDEBAR_STORAGE_KEY)).toBeNull();

    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Hide sidebar" })));
    expect(shellRoot?.getAttribute("data-sidebar-state")).toBe("collapsed");
    expect(globalThis.localStorage.getItem(LEFT_SIDEBAR_STORAGE_KEY)).toBe("collapsed");

    view.unmount();
    view = await renderAppShellForTest();
    expect(screen.getByRole("button", { name: "Show sidebar" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Hide sidebar" })).toBeNull();

    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Show sidebar" })));
    expect(globalThis.localStorage.getItem(LEFT_SIDEBAR_STORAGE_KEY)).toBe("opened");

    view.unmount();
    await renderAppShellForTest();
    expect(screen.getByRole("button", { name: "Hide sidebar" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Show sidebar" })).toBeNull();
  });

  test("defaults opened when the stored sidebar preference is invalid", async () => {
    globalThis.localStorage.setItem(LEFT_SIDEBAR_STORAGE_KEY, "{bad-json");

    await renderAppShellForTest();

    expect(screen.getByRole("button", { name: "Hide sidebar" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Show sidebar" })).toBeNull();
  });

  test("keeps the sidebar usable when its preference cannot be read or saved", async () => {
    const storage = new MemoryStorage();
    const readFailure = new Error("Sidebar preference read failed.");
    const writeFailure = new Error("Sidebar preference write failed.");
    const getItem = storage.getItem.bind(storage);
    const setItem = storage.setItem.bind(storage);
    spyOn(storage, "getItem").mockImplementation((key) => {
      if (key === LEFT_SIDEBAR_STORAGE_KEY) throw readFailure;
      return getItem(key);
    });
    const write = spyOn(storage, "setItem").mockImplementation((key, value) => {
      if (key === LEFT_SIDEBAR_STORAGE_KEY) throw writeFailure;
      setItem(key, value);
    });
    installLocalStorage(storage);
    const consoleError = spyOn(console, "error").mockImplementation(() => {});

    try {
      await renderAppShellForTest();
      expect(consoleError).toHaveBeenCalledWith(
        "[app-shell] Failed to read persisted sidebar state.",
        { error: readFailure },
      );

      await act(async () => fireEvent.click(screen.getByRole("button", { name: "Hide sidebar" })));

      expect(screen.getByRole("button", { name: "Show sidebar" })).toBeTruthy();
      expect(write).toHaveBeenCalledWith(LEFT_SIDEBAR_STORAGE_KEY, "collapsed");
      expect(consoleError).toHaveBeenCalledWith("[app-shell] Failed to persist sidebar state.", {
        preference: "collapsed",
        error: writeFailure,
      });
    } finally {
      consoleError.mockRestore();
    }
  });
});

describe("AppShell session navigation", () => {
  const secondWorkspace = {
    ...activeWorkspace,
    workspaceId: "workspace-2",
    workspaceName: "Fairnest",
    checkouts: testWorkspaceRecordCheckouts("/fairnest"),
    isActive: false,
  } satisfies WorkspaceRecord;
  const chat = (id: string, workingDirectory: string) => ({
    id,
    runnerId: TEST_RUNNER_ID,
    runtimeKind: "codex" as const,
    externalSessionId: `native-${id}`,
    executionTarget: { kind: "local_repo_root" as const, workingDirectory },
    roleSnapshot: null,
    selectedModel: null,
    generatedTitle: `Chat ${id}`,
    manualTitle: null,
    targetBranch: null,
    createdAt: 1_000,
    updatedAt: 1_000,
    archivedAt: null,
  });

  beforeEach(() => {
    installLocalStorage(new MemoryStorage());
    configureHostFakes({
      tasksList: async () => [],
      agentSessionsListForTasks: async () => [],
      workspaceGetGitProviderContext: async () => null,
      workspaceSessionListActive: async (workspaceId) =>
        workspaceId === activeWorkspace.workspaceId
          ? [chat("mine", "/repo")]
          : [chat("theirs", "/fairnest")],
    });
  });

  afterEach(() => {
    cleanup();
    configureHostFakes({});
  });

  test("opens a session of another workspace by its address before the workspace opens", async () => {
    function SessionAddress() {
      return <output aria-label="Session address">{useLocation().search}</output>;
    }
    await renderAppShellForTest({
      extraWorkspaces: [secondWorkspace],
      sessionContent: <SessionAddress />,
    });
    fireEvent.click(screen.getByRole("radio", { name: "Show sessions of all workspaces" }));

    fireEvent.click(await screen.findByRole("button", { name: /Chat theirs/ }));

    // The Sessions page opens the workspace that the address names and shows its kept view.
    expect((await screen.findByLabelText("Session address")).textContent).toBe(
      `?workspace=${secondWorkspace.workspaceId}&kind=workspace&session=theirs`,
    );
  });

  test("keeps Kanban, Workflows, New task, and Settings without page links for sessions or a branch selector", async () => {
    await renderAppShellForTest();

    await screen.findByRole("button", { name: /Chat mine/ });
    expect(screen.getByRole("link", { name: "Kanban" })).toBeTruthy();
    expect(screen.getByRole("link", { name: "Workflows" })).toBeTruthy();
    expect(screen.queryByRole("link", { name: "Chats" })).toBeNull();
    expect(screen.queryByText("Branch")).toBeNull();
    expect(screen.getByRole("button", { name: "New task in OpenDucktor" })).toBeTruthy();
    expect(screen.getByRole("button", { name: /Settings/ })).toBeTruthy();
  });

  test("keeps unlisted workspaces and their recovery in the collapsed all-workspaces list", async () => {
    globalThis.localStorage.setItem(LEFT_SIDEBAR_STORAGE_KEY, "collapsed");
    await renderAppShellForTest({
      closedWorkspaces: [{ ...secondWorkspace, workspaceName: "Archive" }],
      incompleteRemovals: [
        {
          workspace: { ...secondWorkspace, workspaceId: "workspace-3", workspaceName: "Old" },
          record: { removeTaskWorktrees: false, phase: "attachments" },
        },
      ],
    });

    // The rail adds the shortcuts of its sessions when they load. A boolean, so a failed check
    // does not print the page.
    await waitFor(() =>
      expect(screen.queryByRole("status", { name: "Loading sessions" }) === null).toBe(true),
    );
    expect(screen.queryByRole("button", { name: "2 workspaces are not listed" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Show sessions of all workspaces" }));
    fireEvent.click(await screen.findByRole("button", { name: "2 workspaces are not listed" }));

    const details = await screen.findByRole("dialog");
    expect(details.textContent).toContain("Not listed because they are closed: Archive.");
    expect(details.textContent).toContain("Old is not listed because its removal is incomplete.");
    fireEvent.click(within(details).getByRole("button", { name: "Reopen a workspace" }));
    expect(await screen.findByRole("heading", { name: "Closed workspaces" })).toBeTruthy();
  });

  test(
    "keeps the session list scope through collapse, remount, and expansion",
    async () => {
      const name = "Show sessions of all workspaces";
      const options = { extraWorkspaces: [secondWorkspace] };
      const opened = await renderAppShellForTest(options);
      await screen.findByRole("button", { name: /Chat mine/ });
      expect(screen.queryAllByRole("button", { name: /Chat theirs/ }).length).toBe(0);

      fireEvent.click(screen.getByRole("radio", { name, checked: false }));
      await screen.findByRole("button", { name: /Chat theirs/ });
      expect(globalThis.localStorage.getItem(SESSION_SCOPE_STORAGE_KEY)).toBe("all");

      await act(async () => fireEvent.click(screen.getByRole("button", { name: "Hide sidebar" })));
      expect(screen.getByRole("button", { name, pressed: true })).toBeTruthy();
      expect(screen.getByRole("button", { name: /Chat theirs/ })).toBeTruthy();
      expect(screen.getByRole("link", { name: "Kanban" })).toBeTruthy();
      fireEvent.click(screen.getByRole("button", { name: "More actions for OpenDucktor" }));
      const menu = screen.getByRole("dialog");
      expect(within(menu).getByRole("button", { name: "New task" })).toBeTruthy();
      fireEvent.keyDown(menu, { key: "Escape" });
      opened.unmount();

      const collapsed = await renderAppShellForTest(options);
      await screen.findByRole("button", { name: /Chat theirs/ });
      expect(screen.getByRole("button", { name: /Chat mine/ })).toBeTruthy();
      fireEvent.click(screen.getByRole("button", { name, pressed: true }));
      await waitFor(() =>
        expect(screen.queryAllByRole("button", { name: /Chat theirs/ }).length).toBe(0),
      );
      expect(globalThis.localStorage.getItem(SESSION_SCOPE_STORAGE_KEY)).toBe("current");
      expect(screen.getByRole("button", { name, pressed: false })).toBeTruthy();
      await act(async () => fireEvent.click(screen.getByRole("button", { name: "Show sidebar" })));
      expect(
        screen.getByRole("radio", { name: "Show sessions of OpenDucktor", checked: true }),
      ).toBeTruthy();
      collapsed.unmount();
    },
    // Two full AppShell mounts can take more than 1 s when other tests load the CPU.
    3000,
  );

  test("uses the current workspace when the saved scope is unknown", async () => {
    globalThis.localStorage.setItem(SESSION_SCOPE_STORAGE_KEY, "unknown");
    await renderAppShellForTest({ extraWorkspaces: [secondWorkspace] });

    await screen.findByRole("button", { name: /Chat mine/ });
    expect(screen.queryByRole("button", { name: /Chat theirs/ })).toBeNull();
    expect(
      screen
        .getByRole("radio", { name: "Show sessions of OpenDucktor" })
        .getAttribute("aria-checked"),
    ).toBe("true");
    expect(globalThis.localStorage.getItem(SESSION_SCOPE_STORAGE_KEY)).toBe("unknown");
  });

  test("reports scope storage failures and keeps the current session list", async () => {
    const storage = new MemoryStorage();
    const getItem = storage.getItem.bind(storage);
    const setItem = storage.setItem.bind(storage);
    spyOn(storage, "getItem").mockImplementation((key) => {
      if (key === SESSION_SCOPE_STORAGE_KEY) throw new Error("Scope read failed.");
      return getItem(key);
    });
    spyOn(storage, "setItem").mockImplementation((key, value) => {
      if (key === SESSION_SCOPE_STORAGE_KEY) throw new Error("Scope write failed.");
      setItem(key, value);
    });
    installLocalStorage(storage);
    const toastError = spyOn(toast, "error").mockReturnValue("storage-error");
    try {
      await renderAppShellForTest({ extraWorkspaces: [secondWorkspace] });
      await screen.findByRole("button", { name: /Chat mine/ });
      expect(toastError).toHaveBeenCalledWith("Could not restore the session list scope.", {
        description: "Allow local storage for this app, then reload. Scope read failed.",
      });

      fireEvent.click(screen.getByRole("radio", { name: "Show sessions of all workspaces" }));

      expect(toastError).toHaveBeenCalledWith("Could not save the session list scope.", {
        description: "Allow local storage for this app, then try again. Scope write failed.",
      });
      expect(screen.queryByRole("button", { name: /Chat theirs/ })).toBeNull();
      expect(
        screen
          .getByRole("radio", { name: "Show sessions of OpenDucktor" })
          .getAttribute("aria-checked"),
      ).toBe("true");
    } finally {
      toastError.mockRestore();
    }
  });

  test("opens a sidebar session on the Sessions page", async () => {
    await renderAppShellForTest();

    fireEvent.click(await screen.findByRole("button", { name: /Chat mine/ }));

    await waitFor(() =>
      expect(screen.getByTestId("current-address").textContent).toBe(
        "/sessions?workspace=workspace-1&kind=workspace&session=mine",
      ),
    );
  });

  test("shows cached transcript rows on the first render after page and workspace switches", async () => {
    const sessions = [activeWorkspace, secondWorkspace].map((workspace) =>
      buildSession({
        externalSessionId: "same-native-id",
        workingDirectory: workspace.checkouts[0]!.checkout!.repoPath,
        messages: createSessionMessagesState(
          "same-native-id",
          Array.from({ length: MAX_SYNC_MESSAGES + 1 }, (_, index) =>
            buildMessage(
              index % 2 === 0 ? "user" : "assistant",
              `${workspace.workspaceName} message ${index}`,
              { id: `message-${index}` },
            ),
          ),
          1,
        ),
      }),
    );
    const renders: { workspaceId: string; missing: boolean }[] = [];
    function Transcript() {
      const { activeWorkspace: workspace } = useActiveWorkspaceContext();
      const session =
        workspace?.workspaceId === secondWorkspace.workspaceId ? sessions[1]! : sessions[0]!;
      const model = useAgentChatTranscriptModel({ session, showThinkingMessages: true });
      renders.push({
        workspaceId: workspace!.workspaceId,
        missing: model.isTranscriptModelMissing,
      });
      const firstRow = model.transcriptState.rows[0];
      return (
        <>
          <Link to="/kanban">Return to Kanban</Link>
          <p>
            {firstRow?.kind === "message" ? firstRow.message.content : "Preparing conversation"}
          </p>
        </>
      );
    }
    await renderAppShellForTest({
      initialEntry: "/sessions?workspace=workspace-1&kind=workspace&session=mine",
      extraWorkspaces: [secondWorkspace],
      sessionContent: <Transcript />,
      prepareQueryClient: (client) => {
        client.setQueryData(repoConfigQueryOptions(secondWorkspace.workspaceId).queryKey, {
          ...activeRepoConfig,
          workspaceId: secondWorkspace.workspaceId,
          workspaceName: secondWorkspace.workspaceName,
          checkouts: [{ runnerId: TEST_RUNNER_ID, checkout: { repoPath: "/fairnest" } }],
        });
      },
    });
    await screen.findByText("OpenDucktor message 0");
    expect(renders[0]?.missing).toBe(true);
    await act(async () => fireEvent.click(screen.getByRole("link", { name: "Return to Kanban" })));
    const beforePageReturn = renders.length;
    fireEvent.click(await screen.findByRole("button", { name: /Chat mine/ }));
    const restoredMessage = await screen.findByText("OpenDucktor message 0");
    expect(restoredMessage.closest('[style*="display: none"]')).toBeNull();
    expect(renders.slice(beforePageReturn).every((entry) => !entry.missing)).toBe(true);

    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Fairnest" })));
    await screen.findByText("Fairnest message 0");
    const beforeWorkspaceReturn = renders.length;
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "OpenDucktor" })));
    await screen.findByText("OpenDucktor message 0");
    expect(renders[beforeWorkspaceReturn]).toEqual({
      workspaceId: activeWorkspace.workspaceId,
      missing: false,
    });
  });
});

const paletteShell = {
  isSidebarOpen: true,
  setSidebarOpen: () => {
    throw new Error("Mount AppShell for a command that changes its sidebar.");
  },
  openRepositoryModal: () => {
    throw new Error("Mount AppShell for a command that opens its repository modal.");
  },
} satisfies CommandPaletteShell;

function PaletteTestRoute(): ReactElement {
  return (
    <VisibleSessionTargetProvider>
      <SessionReadStateProvider visibility={documentVisibility}>
        <WorkspaceDialogsProvider>
          <SessionMenuProvider>
            <CommandPaletteProvider shell={paletteShell}>
              <Outlet />
            </CommandPaletteProvider>
          </SessionMenuProvider>
        </WorkspaceDialogsProvider>
      </SessionReadStateProvider>
    </VisibleSessionTargetProvider>
  );
}

describe("Command palette", () => {
  const fairnest = {
    ...activeWorkspace,
    workspaceId: "workspace-2",
    workspaceName: "Fairnest",
    checkouts: testWorkspaceRecordCheckouts("/fairnest"),
    isActive: false,
  } satisfies WorkspaceRecord;
  const ownTask = createTaskCardFixture({
    id: "odt-own",
    title: "Polish the command palette",
    status: "in_progress",
    issueType: "feature",
    labels: ["ux"],
    availableActions: ["build_start", "open_builder"],
  });
  const fairnestTask = createTaskCardFixture({
    id: "fair-1",
    title: "Fix checkout totals",
    status: "ready_for_dev",
    availableActions: ["build_start"],
  });
  const closedTask = createTaskCardFixture({
    id: "odt-closed",
    title: "Archive old builds",
    status: "closed",
    availableActions: [],
  });
  const builderSession = {
    runnerId: TEST_RUNNER_ID,
    externalSessionId: "build-1",
    role: "build",
    startedAt: "2026-03-01T00:00:00.000Z",
    runtimeKind: "opencode",
    workingDirectory: "/repo/worktree",
    selectedModel: null,
  } satisfies AgentSessionRecord;

  // The palette shortcut and key caps follow the platform of this device.
  const navigatorPlatforms = { darwin: "MacIntel", linux: "Linux x86_64" } as const;
  const setDevicePlatform = (platform: keyof typeof navigatorPlatforms): void => {
    Object.defineProperty(globalThis.navigator, "platform", {
      configurable: true,
      get: () => navigatorPlatforms[platform],
    });
  };
  const restoreDevicePlatform = (): void => {
    Reflect.deleteProperty(globalThis.navigator, "platform");
  };

  const seedPaletteQueries = (queryClient: QueryClient): void => {
    queryClient.setQueryData(repoTaskDataQueryOptions(workspaceRefFixture()).queryKey, {
      tasks: [ownTask, closedTask],
    });
    queryClient.setQueryData(agentSessionQueryKeys.list(workspaceRefFixture(), closedTask.id), [
      { ...builderSession, externalSessionId: "build-closed" },
    ]);
    queryClient.setQueryData(
      repoTaskDataQueryOptions(workspaceRefFixture("workspace-2")).queryKey,
      {
        tasks: [fairnestTask],
      },
    );
    queryClient.setQueryData(agentSessionQueryKeys.list(workspaceRefFixture(), ownTask.id), [
      builderSession,
    ]);
    queryClient.setQueryData(
      agentSessionQueryKeys.list(workspaceRefFixture("workspace-2"), fairnestTask.id),
      [],
    );
  };

  const renderPalette = (
    options: RenderAppShellForTestOptions = {},
    platform: "darwin" | "linux" = "darwin",
  ) => {
    setDevicePlatform(platform);
    return renderAppShellForTest({
      routeElement: <PaletteTestRoute />,
      extraWorkspaces: [fairnest],
      tasksByWorkspaceId: { "workspace-1": [ownTask, closedTask], "workspace-2": [fairnestTask] },
      prepareQueryClient: seedPaletteQueries,
      ...options,
    });
  };

  /**
   * Opens the sync chooser with checked Git providers. A chooser that must load them shows its
   * loader for `MINIMUM_LOADER_MS`, which these tests do not cover.
   */
  const renderSyncPalette = (
    context: RepositoryGitProviderContext | null,
    options: RenderAppShellForTestOptions = {},
  ) =>
    renderPalette({
      ...options,
      prepareQueryClient: (queryClient) => {
        seedPaletteQueries(queryClient);
        for (const scope of [workspaceRefFixture(), workspaceRefFixture("workspace-2")])
          queryClient.setQueryData(repositoryGitProviderContextQueryKeys.repo(scope), context);
      },
    });

  const pressShortcut = (modifier: "metaKey" | "ctrlKey" = "metaKey") =>
    fireEvent.keyDown(document.activeElement ?? document.body, { key: "k", [modifier]: true });
  const openPalette = async (modifier: "metaKey" | "ctrlKey" = "metaKey"): Promise<HTMLElement> => {
    await act(async () => {
      pressShortcut(modifier);
    });
    // The palette starts its queries when it opens. Flush their ready notifications in act.
    await act(async () => {
      jest.advanceTimersByTime(0);
    });
    return screen.getByRole("dialog", { name: "Command palette" });
  };
  const search = async (palette: HTMLElement, query: string): Promise<HTMLInputElement> => {
    const input = within(palette).getByRole<HTMLInputElement>("combobox");
    await act(async () => fireEvent.change(input, { target: { value: query } }));
    return input;
  };
  const selectedOption = (palette: HTMLElement): HTMLElement | null =>
    within(palette).queryByRole("option", { selected: true });
  /** The input names the mounted option that is highlighted, so screen readers announce it. */
  const expectActiveOptionLinked = async (palette: HTMLElement, text: string): Promise<void> => {
    const input = within(palette).getByRole("combobox");
    await waitFor(() => {
      const selected = selectedOption(palette);
      expect(selected?.textContent).toContain(text);
      const linkedId = input.getAttribute("aria-activedescendant");
      expect(linkedId).toBe(selected?.id ?? "");
      expect(document.getElementById(linkedId ?? "")).toBe(selected ?? null);
    });
  };

  const actionOption = (palette: HTMLElement, label: string): HTMLElement => {
    const option = within(palette)
      .getAllByRole("option")
      .find((entry) => entry.textContent?.startsWith(label));
    if (!option) throw new Error(`The palette shows no ${label} action.`);
    return option;
  };

  /** A host with a healthy task store and no Git provider setup, unless a test overrides it. */
  const configurePaletteHost = (overrides: Partial<HostClient> = {}): void => {
    configureHostFakes({
      tasksList: async () => [],
      agentSessionsListForTasks: async () => [],
      taskStoreCheck: async () => createTaskStoreCheckFixture(),
      workspaceGetGitProviderContext: async () => null,
      workspaceSessionListActive: async () => [],
      ...overrides,
    });
  };

  beforeEach(() => {
    installLocalStorage(new MemoryStorage());
    configurePaletteHost();
  });

  afterEach(() => {
    cleanup();
    restoreDevicePlatform();
    configureHostFakes({});
  });

  test("finds manual sync with each alias and skips the request when the scope choice is dismissed", async () => {
    const sync = mock(async () => ({ ok: true as const }));
    configurePaletteHost({ repoPullRequestSync: sync });
    await renderSyncPalette(null);
    const palette = await openPalette();
    for (const query of ["sync pull requests", "refresh pull requests", "sync PRs"]) {
      await search(palette, query);
      expect(selectedOption(palette)?.textContent).toContain("Sync pull requests");
    }
    const input = within(palette).getByRole("combobox");
    await act(async () => fireEvent.keyDown(input, { key: "Enter" }));
    const chooser = await screen.findByRole("dialog", { name: "Sync pull requests" });
    expect(
      await within(chooser).findByRole("button", { name: "Sync workspace OpenDucktor" }),
    ).toBeTruthy();
    expect(sync).not.toHaveBeenCalled();
    await act(async () => fireEvent.keyDown(chooser, { key: "Escape" }));
    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: "Sync pull requests" })).toBeNull(),
    );
    expect(sync).not.toHaveBeenCalled();
  });

  test("uses the palette filter for named sync without changing the active workspace", async () => {
    const sync = mock(async () => ({ ok: true as const }));
    configurePaletteHost({
      repoPullRequestSync: sync,
      workspaceGetGitProviderContext: async () => createGitProviderContextFixture(),
    });
    await renderSyncPalette(createGitProviderContextFixture(), { routeElement: <AppShell /> });
    const palette = await openPalette();
    fireEvent.keyDown(within(palette).getByRole("combobox"), { key: "ArrowDown", altKey: true });
    fireEvent.click(await screen.findByRole("option", { name: "Fairnest" }));
    await search(palette, "sync PRs");
    await act(async () => fireEvent.click(actionOption(palette, "Sync pull requests")));
    const chooser = await screen.findByRole("dialog", { name: "Sync pull requests" });
    expect(sync).not.toHaveBeenCalled();
    fireEvent.click(
      await within(chooser).findByRole("button", { name: "Sync workspace Fairnest" }),
    );
    await waitFor(() =>
      expect(sync).toHaveBeenCalledWith(expect.objectContaining({ workspaceId: "workspace-2" })),
    );
    expect(screen.getByRole("button", { name: "New task in OpenDucktor" })).toBeTruthy();
    expect(screen.getByTestId("current-route").textContent).toBe("/kanban");
  });

  test("syncs only open workspaces and disables a reopened palette action while pending", async () => {
    const first = Promise.withResolvers<{ ok: true }>();
    const calls: unknown[] = [];
    configurePaletteHost({
      workspaceGetGitProviderContext: async () => createGitProviderContextFixture(),
      repoPullRequestSync: async (scope) => {
        calls.push(scope.workspaceId);
        return scope.workspaceId === "workspace-1" ? first.promise : { ok: true };
      },
    });
    await renderSyncPalette(createGitProviderContextFixture(), {
      closedWorkspaces: [
        { ...fairnest, workspaceId: "closed", checkouts: testWorkspaceRecordCheckouts("/closed") },
      ],
      incompleteRemovals: [
        {
          workspace: {
            ...fairnest,
            workspaceId: "removing",
            checkouts: testWorkspaceRecordCheckouts("/removing"),
          },
          record: { phase: "worktrees", removeTaskWorktrees: true },
        },
      ],
    });
    try {
      const palette = await openPalette();
      await search(palette, "sync pull requests");
      await act(async () => fireEvent.click(actionOption(palette, "Sync pull requests")));
      const chooser = await screen.findByRole("dialog", { name: "Sync pull requests" });
      fireEvent.click(
        await within(chooser).findByRole("button", { name: "Sync all open workspaces" }),
      );
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      const reopened = await openPalette();
      await search(reopened, "sync pull requests");
      expect(actionOption(reopened, "Sync pull requests").getAttribute("aria-disabled")).toBe(
        "true",
      );
      expect(reopened.textContent).toContain("all open workspaces");
      expect(calls).toEqual(["workspace-1"]);
      await act(async () => first.resolve({ ok: true }));
      await waitFor(() => expect(calls).toEqual(["workspace-1", "workspace-2"]));
      await waitFor(() =>
        expect(actionOption(reopened, "Sync pull requests").getAttribute("aria-disabled")).toBe(
          "false",
        ),
      );
    } finally {
      first.resolve({ ok: true });
    }
  });

  test("disables manual sync with a reason when no workspace is open", async () => {
    await renderPalette({ closedOnly: true, extraWorkspaces: [] });
    const palette = await openPalette();
    await search(palette, "sync pull requests");
    const action = actionOption(palette, "Sync pull requests");
    expect(action.getAttribute("aria-disabled")).toBe("true");
    expect(action.textContent).toContain("Open a workspace");
  });

  test("checks the named workspace from the chooser and disables the action while it runs", async () => {
    const check = Promise.withResolvers<TaskMergeStatusSnapshot>();
    const calls: string[] = [];
    configurePaletteHost({
      taskMergeStatusGet: async (scope) => ({ ...scope, tasks: [], autoCloseFailures: [] }),
      taskMergeStatusCheck: async (scope) => {
        calls.push(scope.workspaceId);
        return check.promise;
      },
    });
    const toastLoading = spyOn(toast, "loading").mockReturnValue("merge-check");
    const toastSuccess = spyOn(toast, "success").mockReturnValue("merge-check");
    await renderPalette();
    try {
      const palette = await openPalette();
      await search(palette, "check merged");
      await act(async () => fireEvent.click(actionOption(palette, "Check merged tasks")));
      const chooser = await screen.findByRole("dialog", { name: "Check merged tasks" });
      expect(calls).toEqual([]);
      fireEvent.click(within(chooser).getByRole("button", { name: "Check workspace OpenDucktor" }));
      await waitFor(() => expect(calls).toEqual(["workspace-1"]));
      // The fetch can take seconds, so a loading toast shows until the check ends.
      expect(toastLoading).toHaveBeenCalledWith("Checking merged tasks: workspace OpenDucktor", {
        description: "OpenDucktor fetches the target branches, then checks each task branch.",
        duration: Infinity,
        dismissible: false,
      });
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      const reopened = await openPalette();
      await search(reopened, "check merged");
      expect(actionOption(reopened, "Check merged tasks").getAttribute("aria-disabled")).toBe(
        "true",
      );
      await act(async () =>
        check.resolve({
          workspaceId: "workspace-1",
          tasks: [],
          autoCloseFailures: [],
        }),
      );
      await waitFor(() =>
        expect(toastSuccess).toHaveBeenCalledWith(
          "Merge check completed: workspace OpenDucktor",
          expect.objectContaining({ id: "merge-check", closeButton: true, duration: 6000 }),
        ),
      );
    } finally {
      check.resolve({
        workspaceId: "workspace-1",
        tasks: [],
        autoCloseFailures: [],
      });
      toastLoading.mockRestore();
      toastSuccess.mockRestore();
    }
  });

  test("checks all open workspaces and keeps the toast when one check fails", async () => {
    const calls: string[] = [];
    configurePaletteHost({
      taskMergeStatusGet: async (scope) => ({ ...scope, tasks: [], autoCloseFailures: [] }),
      taskMergeStatusCheck: async (scope) => {
        calls.push(scope.workspaceId);
        if (scope.workspaceId === "workspace-2")
          throw new Error("Workspace removal is incomplete.");
        return { ...scope, tasks: [], autoCloseFailures: [] };
      },
    });
    const toastLoading = spyOn(toast, "loading").mockReturnValue("merge-check");
    const toastWarning = spyOn(toast, "warning").mockReturnValue("merge-check");
    await renderPalette();
    try {
      const palette = await openPalette();
      await search(palette, "check merged");
      await act(async () => fireEvent.click(actionOption(palette, "Check merged tasks")));
      const chooser = await screen.findByRole("dialog", { name: "Check merged tasks" });
      fireEvent.click(within(chooser).getByRole("button", { name: "Check all open workspaces" }));
      await waitFor(() =>
        expect(toastWarning).toHaveBeenCalledWith(
          "Merge check partially completed: all open workspaces",
          expect.objectContaining({ id: "merge-check", duration: Infinity }),
        ),
      );
      expect([...calls].sort()).toEqual(["workspace-1", "workspace-2"]);
    } finally {
      toastLoading.mockRestore();
      toastWarning.mockRestore();
    }
  });

  test.each([
    ["Usage", "/usage"],
    ["Workflows", "/workflows"],
    ["Agent assets", "/agent-assets"],
  ] as const)("goes to the %s page from the palette", async (page, route) => {
    await renderPalette();
    const palette = await openPalette();
    await search(palette, page);
    await act(async () => fireEvent.click(actionOption(palette, `Go to ${page}`)));
    await waitFor(() => expect(screen.getByTestId("current-route").textContent).toBe(route));
  });

  test("opens from the sidebar search button and returns focus to it on Escape", async () => {
    await renderPalette({ routeElement: <AppShell /> });
    const trigger = screen.getByRole("button", { name: "Search and run commands" });
    await act(async () => {
      trigger.focus();
      fireEvent.click(trigger);
    });
    const palette = screen.getByRole("dialog", { name: "Command palette" });
    await act(async () =>
      fireEvent.keyDown(within(palette).getByRole("combobox"), { key: "Escape" }),
    );
    // Radix returns focus in a timer after the dialog content unmounts.
    await act(async () => {
      jest.advanceTimersByTime(0);
    });

    expect(document.activeElement).toBe(trigger);
    expect(screen.queryByRole("dialog", { name: "Command palette" })).toBeNull();
  });

  test("keeps the keyboard highlight linked through search and task actions", async () => {
    await renderPalette();
    const palette = await openPalette();
    const input = within(palette).getByRole<HTMLInputElement>("combobox");

    expect(document.activeElement).toBe(input);
    expect(input.value).toBe("");
    expect(
      within(palette).getByRole("button", { name: "Workspace filter: All workspaces" }),
    ).toBeTruthy();
    await expectActiveOptionLinked(palette, "New task");
    await act(async () => fireEvent.keyDown(input, { key: "ArrowDown" }));
    await expectActiveOptionLinked(palette, "New session");
    await search(palette, "polish");
    await expectActiveOptionLinked(palette, "Polish the command palette");

    await act(async () => fireEvent.keyDown(input, { key: "Tab" }));
    await expectActiveOptionLinked(palette, "Open latest session");
    expect(
      within(palette)
        .getAllByRole("option")
        .map((option) => option.textContent),
    ).toEqual([
      "Open latest sessionBuilder",
      "Open Builder session",
      "Start Builder",
      "Close Task",
      "Edit Task",
      "Open Task Details",
      "Copy Task ID",
      "Reset Task",
      "Delete Task",
    ]);
    expect(input.value).toBe("");

    await act(async () => fireEvent.keyDown(input, { key: "Escape" }));
    expect(input.value).toBe("polish");
    await expectActiveOptionLinked(palette, "Polish the command palette");

    await act(async () => pressShortcut());
    expect(screen.queryByRole("dialog", { name: "Command palette" })).toBeNull();
  });

  test("scrolls to the result that a search highlights and keeps the scroll on a data update", async () => {
    let queryClient: QueryClient | null = null;
    // More rows than the bounded list shows, so a move down leaves the first row out of view.
    const tasks = Array.from({ length: 12 }, (_, index) =>
      createTaskCardFixture({
        id: `alpha-${index}`,
        title: `Alpha task ${index}`,
        updatedAt: new Date(Date.UTC(2026, 0, 1, 0, 0, 12 - index)).toISOString(),
      }),
    );
    await renderPalette({
      tasksByWorkspaceId: { "workspace-1": tasks },
      prepareQueryClient: (client) => {
        queryClient = client;
        client.setQueryData(repoTaskDataQueryOptions(workspaceRefFixture()).queryKey, {
          tasks,
        });
        client.setQueryData(repoTaskDataQueryOptions(workspaceRefFixture("workspace-2")).queryKey, {
          tasks: [],
        });
        for (const task of tasks) {
          client.setQueryData(agentSessionQueryKeys.list(workspaceRefFixture(), task.id), []);
        }
      },
    });
    const palette = await openPalette();
    const input = await search(palette, "alpha");
    await expectActiveOptionLinked(palette, "Alpha task 0");
    for (let step = 0; step < 8; step += 1) fireEvent.keyDown(input, { key: "ArrowDown" });
    await expectActiveOptionLinked(palette, "Alpha task 8");

    const scrolled: Element[] = [];
    const scrollIntoView = spyOn(Element.prototype, "scrollIntoView").mockImplementation(function (
      this: Element,
    ) {
      scrolled.push(this);
    });
    const scrolledIds = (): string[] => scrolled.map((element) => element.id);
    try {
      await search(palette, "alph");
      await expectActiveOptionLinked(palette, "Alpha task 0");
      expect(scrolledIds()).toContain(selectedOption(palette)?.id ?? "");

      // The user scrolls away with the wheel. The next search keeps the same best result.
      scrolled.length = 0;
      await search(palette, "alpha");
      await expectActiveOptionLinked(palette, "Alpha task 0");
      expect(scrolledIds()).toContain(selectedOption(palette)?.id ?? "");

      // A data update keeps the highlighted option, so it keeps the wheel scroll.
      scrolled.length = 0;
      await act(async () => {
        queryClient?.setQueryData(repoTaskDataQueryOptions(workspaceRefFixture()).queryKey, {
          tasks: tasks.filter((task) => task.id !== "alpha-10"),
        });
      });
      await waitFor(() => expect(within(palette).queryByText("Alpha task 10")).toBeNull());
      await expectActiveOptionLinked(palette, "Alpha task 0");
      expect(scrolled).toHaveLength(0);
    } finally {
      scrollIntoView.mockRestore();
    }
  });

  test("disables task creation with the reason when the task store check fails", async () => {
    configurePaletteHost({
      taskStoreCheck: async () => {
        throw new Error("task-store transport unavailable");
      },
    });
    const onCreateTask = mock(() => {});
    await renderPalette({ taskWorkflowActions: { onCreateTask } });
    const palette = await openPalette();

    const reason = "Could not check the task store. task-store transport unavailable";
    await waitFor(() => expect(actionOption(palette, "New task").textContent).toContain(reason));
    expect(actionOption(palette, "New task").getAttribute("aria-disabled")).toBe("true");
    expect(actionOption(palette, "Import tasks").getAttribute("aria-disabled")).toBe("true");
    await search(palette, "Write docs");
    expect(actionOption(palette, "New task “Write docs”").getAttribute("aria-disabled")).toBe(
      "true",
    );

    await act(async () => fireEvent.click(actionOption(palette, "New task “Write docs”")));
    expect(onCreateTask).not.toHaveBeenCalled();
  });

  test("disables import on a failed provider read and opens Settings only for missing setup", async () => {
    let providerUnavailable = true;
    let queryClient: QueryClient | null = null;
    configurePaletteHost({
      workspaceGetGitProviderContext: async () => {
        if (providerUnavailable) throw new Error("provider context unavailable");
        return null;
      },
    });
    await renderPalette({
      prepareQueryClient: (client) => {
        seedPaletteQueries(client);
        queryClient = client;
      },
    });
    const palette = await openPalette();

    await waitFor(() =>
      expect(actionOption(palette, "Import tasks").textContent).toContain(
        "Could not read the Git provider. provider context unavailable",
      ),
    );
    expect(actionOption(palette, "Import tasks").getAttribute("aria-disabled")).toBe("true");
    await act(async () => fireEvent.click(actionOption(palette, "Import tasks")));
    expect(screen.queryByRole("dialog", { name: "Settings" })).toBeNull();

    providerUnavailable = false;
    await act(async () => {
      await queryClient?.refetchQueries({
        queryKey: repositoryGitProviderContextQueryKeys.repo(workspaceRefFixture()),
      });
    });
    await waitFor(() =>
      expect(actionOption(palette, "Import tasks").getAttribute("aria-disabled")).toBe("false"),
    );
    await act(async () => fireEvent.click(actionOption(palette, "Import tasks")));
    expect(await screen.findByRole("dialog", { name: "Settings" })).toBeTruthy();
  });

  test("shows a failed session refresh of a workspace and keeps the other results", async () => {
    let queryClient: QueryClient | null = null;
    configurePaletteHost({
      // A refresh reads the session lists of the workspace in one batch.
      agentSessionsListForTasks: async () => {
        throw new Error("session refresh unavailable");
      },
    });
    await renderPalette({
      prepareQueryClient: (client) => {
        queryClient = client;
        client.setQueryData(repoTaskDataQueryOptions(workspaceRefFixture()).queryKey, {
          tasks: [ownTask, closedTask],
        });
        client.setQueryData(repoTaskDataQueryOptions(workspaceRefFixture("workspace-2")).queryKey, {
          tasks: [fairnestTask],
        });
        client.setQueryData(agentSessionQueryKeys.list(workspaceRefFixture(), ownTask.id), [
          builderSession,
        ]);
        client.setQueryData(agentSessionQueryKeys.list(workspaceRefFixture(), closedTask.id), []);
        client.setQueryData(
          agentSessionQueryKeys.list(workspaceRefFixture("workspace-2"), fairnestTask.id),
          [],
        );
      },
    });
    const palette = await openPalette();

    await act(async () => {
      await queryClient?.refetchQueries({
        queryKey: agentSessionQueryKeys.list(workspaceRefFixture(), ownTask.id),
        exact: true,
      });
    });

    // The palette shows the problem with the same text as the sidebar.
    expect(
      await within(palette).findByText(
        "OpenDucktor: Task sessions could not load. session refresh unavailable",
      ),
    ).toBeTruthy();
    await search(palette, "FIX totals");
    const result = selectedOption(palette);
    if (!result) throw new Error("Expected a selected task result");
    expect(result.textContent).toContain("Fix checkout totals");
    expect([...result.querySelectorAll("mark")].map((mark) => mark.textContent)).toEqual([
      "Fix",
      "totals",
    ]);
  });

  test.each([
    ["darwin", "metaKey"],
    ["linux", "ctrlKey"],
  ] as const)(
    "keeps the palette open when %s Mod+Enter has no next step for the task",
    async (platform, modifier) => {
      await renderPalette({}, platform);
      const palette = await openPalette(modifier);
      const address = screen.getByTestId("current-address").textContent;

      const input = await search(palette, "archive old");
      expect(selectedOption(palette)?.textContent).toContain("Archive old builds");
      expect(within(palette).getByText("Open details")).toBeTruthy();
      expect(within(palette).queryByText("↵", { selector: "kbd" })).toBeTruthy();
      expect(
        within(palette)
          .getAllByRole("button")
          .some((button) => button.textContent?.includes("Start")),
      ).toBe(false);

      await act(async () => fireEvent.keyDown(input, { key: "Enter", [modifier]: true }));
      await act(async () => {
        jest.advanceTimersByTime(0);
      });

      expect(screen.getByRole("dialog", { name: "Command palette" })).toBeTruthy();
      expect(screen.getByTestId("current-address").textContent).toBe(address);
    },
  );

  test("leaves the shortcut alone while another dialog is open", async () => {
    await renderPalette({ routeElement: <AppShell /> });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: /^Open diagnostics/ }));
    });
    expect(screen.getByRole("dialog", { name: "Diagnostics" })).toBeTruthy();

    pressShortcut();

    expect(screen.queryByRole("dialog", { name: "Command palette" })).toBeNull();
  });

  test("finds a task by its label and opens its latest session", async () => {
    await renderPalette();
    const palette = await openPalette();

    await search(palette, "ux");

    expect(selectedOption(palette)?.textContent).toContain("Polish the command palette");
    expect(within(palette).getByText("Open Builder session")).toBeTruthy();
    await act(async () =>
      fireEvent.keyDown(within(palette).getByRole("combobox"), { key: "Enter" }),
    );

    await waitFor(() =>
      expect(screen.getByTestId("current-address").textContent).toContain("session=build-1"),
    );
    expect(screen.queryByRole("dialog", { name: "Command palette" })).toBeNull();
  });

  test("makes the workspace of a task active, then opens the task details on the same page", async () => {
    const onOpenTaskDetails = mock((_taskId: string) => {});
    await renderPalette({ taskWorkflowActions: { onOpenTaskDetails } });
    const address = screen.getByTestId("current-address").textContent;
    const palette = await openPalette();

    await search(palette, "checkout");
    expect(selectedOption(palette)?.textContent).toContain("in Fairnest");
    expect(within(palette).getByText("Open details")).toBeTruthy();
    await act(async () =>
      fireEvent.keyDown(within(palette).getByRole("combobox"), { key: "Enter" }),
    );

    await act(async () => jest.advanceTimersByTime(0));
    await waitFor(() => expect(onOpenTaskDetails).toHaveBeenCalledWith("fair-1"));
    expect(screen.getByTestId("current-address").textContent).toBe(address);
    const reopened = await openPalette();
    expect(actionOption(reopened, "New task").textContent).toContain("in Fairnest");
  });

  test("copies the ID of a task in another workspace and keeps the active workspace", async () => {
    const writeText = mock(async (_value: string) => {});
    const restoreClipboard = replaceNavigatorClipboard(writeText);
    try {
      await renderPalette();
      const palette = await openPalette();
      const input = await search(palette, "checkout");
      await act(async () => fireEvent.keyDown(input, { key: "Tab" }));
      await search(palette, "copy");
      expect(selectedOption(palette)?.textContent).toBe("Copy Task ID");

      await act(async () => fireEvent.keyDown(input, { key: "Enter" }));

      // The copy runs inside the key event, so a browser sees the user gesture.
      expect(writeText).toHaveBeenCalledWith(fairnestTask.id);
      await waitFor(() =>
        expect(screen.queryByRole("dialog", { name: "Command palette" })).toBeNull(),
      );
      const reopened = await openPalette();
      expect(actionOption(reopened, "New task").textContent).toContain(
        `in ${activeWorkspace.workspaceName}`,
      );
    } finally {
      restoreClipboard();
    }
  });

  test("switches the task card view and marks the current view", async () => {
    const updateCardView = mock(async (taskCardView: "normal" | "compact") => taskCardView);
    configurePaletteHost({ workspaceUpdateKanbanTaskCardView: updateCardView });
    await renderPalette();
    const palette = await openPalette();

    await search(palette, "card view");
    expect(actionOption(palette, "Task cards: Normal").textContent).toContain(", current");
    expect(actionOption(palette, "Task cards: Compact").textContent).not.toContain(", current");

    await search(palette, "density");
    expect(selectedOption(palette)?.textContent).toBe("Task cards: Compact");
    await act(async () =>
      fireEvent.keyDown(within(palette).getByRole("combobox"), { key: "Enter" }),
    );

    await waitFor(() => expect(updateCardView).toHaveBeenCalledWith("compact"));
  });

  const chatSession: WorkspaceSession = {
    id: "chat-1",
    runnerId: TEST_RUNNER_ID,
    runtimeKind: "codex",
    externalSessionId: "native-chat-1",
    executionTarget: { kind: "local_repo_root", workingDirectory: "/repo" },
    roleSnapshot: null,
    selectedModel: null,
    generatedTitle: "Release notes",
    manualTitle: null,
    targetBranch: null,
    createdAt: 1,
    lastActivityAt: 1,
    updatedAt: 1,
    archivedAt: null,
  };
  /** Opens the palette with one chat in the active workspace and searches for it. */
  const searchChat = async (): Promise<{ palette: HTMLElement; input: HTMLInputElement }> => {
    configurePaletteHost({
      workspaceSessionListActive: async (workspaceId) =>
        workspaceId === activeWorkspace.workspaceId ? [chatSession] : [],
    });
    await renderPalette();
    const palette = await openPalette();
    const input = await search(palette, "release notes");
    await waitFor(() => expect(selectedOption(palette)?.textContent).toContain("Release notes"));
    return { palette, input };
  };

  test("opens the chat actions with Tab and copies the external session ID", async () => {
    const writeText = mock(async (_value: string) => {});
    const restoreClipboard = replaceNavigatorClipboard(writeText);
    try {
      const { palette, input } = await searchChat();
      expect(within(palette).queryByText("Rename")).toBeNull();

      await act(async () => fireEvent.keyDown(input, { key: "Tab" }));

      expect(within(palette).getByPlaceholderText("Search session actions…")).toBeTruthy();
      expect(
        within(palette)
          .getAllByRole("option")
          .map((option) => option.textContent),
      ).toEqual([
        "Open session",
        "Mark as unread",
        "Rename session",
        "Copy working directory",
        "Copy external session ID",
        "Copy session link",
        "Archive session",
      ]);
      await search(palette, "external");
      await act(async () => fireEvent.keyDown(input, { key: "Enter" }));

      expect(writeText).toHaveBeenCalledWith("native-chat-1");
      await waitFor(() =>
        expect(screen.queryByRole("dialog", { name: "Command palette" })).toBeNull(),
      );
    } finally {
      restoreClipboard();
    }
  });

  test("leaves chat rename unassigned and uses the existing rename and archive dialogs", async () => {
    const { input, palette: initialPalette } = await searchChat();
    await act(async () => fireEvent.keyDown(input, { key: "e", metaKey: true }));
    expect(screen.queryByRole("dialog", { name: "Rename session" })).toBeNull();
    await act(async () => fireEvent.keyDown(input, { key: "Tab" }));
    fireEvent.click(within(initialPalette).getByRole("option", { name: "Rename session" }));
    const rename = await screen.findByRole("dialog", { name: "Rename session" });
    fireEvent.keyDown(rename, { key: "Escape" });
    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: "Rename session" })).toBeNull(),
    );

    const palette = await openPalette();
    const reopened = await search(palette, "release notes");
    fireEvent.keyDown(reopened, { key: "Tab" });
    await search(palette, "archive");
    fireEvent.keyDown(reopened, { key: "Enter" });

    expect(await screen.findByRole("dialog", { name: "Archive session" })).toBeTruthy();
  });

  test("shows the session status at the start of the highlighted task row", async () => {
    await renderPalette();
    const palette = await openPalette();

    await search(palette, "polish");
    const row = selectedOption(palette);
    if (!row) throw new Error("The palette highlights no task row.");

    const dot = within(row).getByRole("img", {
      name: /^(Session read|Unread session|Session running)$/,
    });
    expect(row.firstElementChild).toBe(dot);
  });

  test("edits the highlighted task and leaves its workflow action unassigned", async () => {
    const onEdit = mock(() => {});
    const onOpenSession = mock(() => {});
    await renderPalette({ taskWorkflowActions: { onEdit, onOpenSession } });

    await search(await openPalette(), "polish");
    await act(async () =>
      fireEvent.keyDown(screen.getByRole("combobox"), { key: "e", metaKey: true }),
    );
    await waitFor(() => expect(onEdit).toHaveBeenCalledWith("odt-own"));

    await search(await openPalette(), "polish");
    expect(screen.queryByText("Open Builder")).toBeNull();
    await act(async () =>
      fireEvent.keyDown(screen.getByRole("combobox"), { key: "Enter", metaKey: true }),
    );
    expect(onOpenSession).not.toHaveBeenCalled();
    expect(screen.getByRole("dialog", { name: "Command palette" })).toBeTruthy();
  });

  test("creates a task from the query text", async () => {
    const onCreateTask = mock(() => {});
    await renderPalette({ taskWorkflowActions: { onCreateTask } });
    const palette = await openPalette();

    await search(palette, "Write release notes");
    const create = within(palette).getAllByRole("option").at(-1);
    if (!create) throw new Error("The palette shows no option to create a task.");
    expect(create.textContent).toContain("New task “Write release notes”");
    fireEvent.click(create);

    await waitFor(() =>
      expect(onCreateTask).toHaveBeenCalledWith({ initialTitle: "Write release notes" }),
    );
  });

  test("shows recent tasks after the actions and drops the ones that no longer exist", async () => {
    const recentItems: RecentItem[] = [
      { kind: "task", workspaceId: fairnest.workspaceId, taskId: fairnestTask.id, openedAt: 3 },
      { kind: "task", workspaceId: activeWorkspace.workspaceId, taskId: "deleted", openedAt: 2 },
      { kind: "task", workspaceId: activeWorkspace.workspaceId, taskId: ownTask.id, openedAt: 1 },
    ];
    const storage = createMemoryClientStorage();
    storage.setItem(RECENT_ITEMS_STORAGE_KEY, JSON.stringify(recentItems));
    await renderPalette({ storage });
    const palette = await openPalette();

    const recent = await within(palette).findByRole("group", { name: "Recent" });
    expect(
      within(recent)
        .getAllByRole("option")
        .map((option) => option.textContent?.includes("Fix checkout totals")),
    ).toEqual([true, false]);
  });

  test("filters by workspace from the keyboard and targets that workspace", async () => {
    await renderPalette();
    const palette = await openPalette();
    const input = within(palette).getByRole("combobox");

    fireEvent.keyDown(input, { key: "ArrowDown", altKey: true });
    fireEvent.click(await screen.findByRole("option", { name: "Fairnest" }));

    expect(
      await within(palette).findByRole("button", { name: "Workspace filter: Fairnest" }),
    ).toBeTruthy();
    expect(selectedOption(palette)?.textContent).toContain("New taskin Fairnest");
    await search(palette, "polish");
    expect(within(palette).queryByText("Polish the command palette")).toBeNull();
  });
});
