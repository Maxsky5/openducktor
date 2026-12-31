import { catalogModel } from "@openducktor/frontend-core/test-support/shared-test-fixtures";
import type { AgentOperationsContextValue } from "@openducktor/frontend-core/types/session-slices";
import { useWorkspaceSessionDraftCore } from "@openducktor/frontend-core/workspace-sessions/create/use-workspace-session-draft-core";
import type { WorkspaceSessionDraft } from "@openducktor/frontend-core/drafts/new-workspace-session-draft-store";
import { expect, mock, test } from "bun:test";
import {
  TEST_RUNNER_ID,
  testWorkspaceRecordCheckouts,
} from "@openducktor/frontend-core/test-support/runner-fixture";
import {
  type AgentSessionControlSummary,
  CODEX_RUNTIME_DESCRIPTOR,
  type GitBranch,
  REMOTE_SESSION_DRAFT_TOOLS_CAPABILITY,
  type WorkspaceSession,
  type WorkspaceSessionLaunchRequest,
  type WorkspaceSessionLaunchResult,
} from "@openducktor/contracts";
import {
  ActiveWorkspaceContext,
  RuntimeDefinitionsContext,
  TaskSnapshotContext,
  TasksStateContext,
} from "@openducktor/frontend-core/app-state/app-state-contexts";
import type { StartupProgressListener } from "@openducktor/frontend-core/connection/host-connection";
import { draftToSerializedText } from "@openducktor/frontend-core/drafts/agent-chat-composer-message-parts";
import { sessionCommentOwnerKey } from "@openducktor/frontend-core/drafts/inline-comment-draft-store";
import { settingsSnapshotQueryOptions } from "@openducktor/frontend-core/queries/workspace";
import { workspaceSessionQueryKeys } from "@openducktor/frontend-core/queries/workspace-sessions";
import { createAgentMessageQueuesStore } from "@openducktor/frontend-core/sessions/agent-message-queues-store";
import { createAgentSessionsStore } from "@openducktor/frontend-core/sessions/agent-sessions-store";
import {
  AgentMessageQueuesContext,
  AgentOperationsContext,
  AgentSessionHistoryLoadContext,
  AgentSessionReadModelStateContext,
  AgentSessionsContext,
  HostRuntimeStatusContext,
} from "@openducktor/frontend-core/sessions/session-contexts";
import { VisibleSessionTargetProvider } from "@openducktor/frontend-core/sessions/navigation/visible-session-target";
import { createStartupLiveSourceFake } from "@openducktor/frontend-core/test-support/startup-live-source-fake";
import {
  createTestClientConnection,
  createTestHostConnection,
} from "@openducktor/frontend-core/test-support/test-client-connection";
import type { HostClient } from "@openducktor/host-client";
import { act, fireEvent, render, waitFor } from "@testing-library/react";
import { notifyManager } from "@tanstack/react-query";
import { type ReactElement, StrictMode, useLayoutEffect, useState } from "react";
import { MemoryRouter, useLocation, useNavigate } from "react-router";
import { SettingsModalProvider } from "@/components/features/settings/settings-modal";
import { ThemeProvider } from "@/components/layout/theme-provider";
import { SessionMenuProvider } from "@/components/layout/sidebar/session-menu-provider";
import { WorkspacePreviewTransitionGuardProvider } from "@/components/layout/workspace-preview-transition-guard";
import { BrowserRuntimeProvider } from "@/features/browser/browser-runtime";
import { createRuntimeDefinitionsContextValue } from "@/pages/agents/agent-studio-test-utils";
import { SessionsPage } from "@/pages/sessions/sessions-page";
import {
  WorkspaceBranchStateContext,
  WorkspacePresenceContext,
  WorkspaceStateContext,
} from "@/state/app-state-contexts";
import { QueryProvider } from "@/test-utils/query-provider";
import type { ActiveWorkspace } from "@/types/state-slices";
import {
  createHostRuntimeStatusContextValue,
  createRepoSettingsConfigFixture,
  createRuntimeCatalogFixture,
  createSettingsSnapshotFixture,
  createTasksStateFixture,
  createWorkspacePresenceFixture,
  createWorkspaceRecordFixture,
  createWorkspaceStateFixture,
} from "@/test-utils/shared-test-fixtures";
import { workspaceSessionRecord } from "@openducktor/frontend-core/test-support/workspace-session-fixtures";

const REPO_PATH = "/repo";

const WORKSPACE = createWorkspaceRecordFixture({
  workspaceId: "ws-1",
  workspaceName: "Demo Repo",
  checkouts: testWorkspaceRecordCheckouts(REPO_PATH),
});

const BRANCHES: GitBranch[] = [
  { name: "main", isCurrent: true, isRemote: false },
  { name: "origin/main", isCurrent: false, isRemote: true },
];

const MODEL_CATALOG = createRuntimeCatalogFixture({
  models: {
    runtime: CODEX_RUNTIME_DESCRIPTOR,
    models: [catalogModel("openai", "OpenAI", "gpt-5", "GPT-5", { variants: ["high"] })],
    defaultModelsByProvider: { openai: "gpt-5" },
    profiles: [],
  },
});

const makeSessionRecord = (
  id: string,
  overrides: Partial<WorkspaceSession> = {},
): WorkspaceSession =>
  workspaceSessionRecord(id, {
    externalSessionId: null,
    executionTarget: { kind: "local_repo_root", workingDirectory: REPO_PATH },
    selectedModel: { runtimeKind: "codex", providerId: "openai", modelId: "gpt-5" },
    generatedTitle: null,
    targetBranch: { remote: "origin", branch: "main" },
    ...overrides,
  });

const makeRuntimeSession = (externalSessionId: string): AgentSessionControlSummary => ({
  runnerId: TEST_RUNNER_ID,
  externalSessionId,
  runtimeKind: "codex",
  workingDirectory: REPO_PATH,
  startedAt: "2026-10-27T00:00:00.000Z",
  status: "idle",
});

function LocationProbe({
  onSearch,
  onNavigateReady,
}: {
  onSearch: (search: string) => void;
  onNavigateReady?: (navigate: ReturnType<typeof useNavigate>) => void;
}) {
  const location = useLocation();
  const navigate = useNavigate();
  useLayoutEffect(() => {
    onSearch(location.search);
    onNavigateReady?.(navigate);
  }, [location.search, navigate, onNavigateReady, onSearch]);
  return null;
}

type LaunchContext = {
  parts: WorkspaceSessionLaunchRequest["parts"];
  startupAttemptId: string;
  operationId: string;
  draftId: string;
  sessionId: string | undefined;
};

function renderHandoffApp({
  initialRecords = [],
  initialEntry,
  hasCapability,
  page = <SessionsPage />,
  updateAgentSessionModel = async () => {},
}: {
  initialRecords?: WorkspaceSession[];
  page?: ReactElement;
  updateAgentSessionModel?: AgentOperationsContextValue["updateAgentSessionModel"];
  initialEntry?: (connection: ReturnType<typeof createTestClientConnection>) => string;
  hasCapability?: (capability: string) => boolean;
} = {}) {
  let progressListener: StartupProgressListener | null = null;
  let resolveLaunch!: (value: WorkspaceSessionLaunchResult) => void;
  let launchContext: LaunchContext | null = null;
  let nav!: ReturnType<typeof useNavigate>;

  const hostClient: Partial<HostClient> = {
    workspaceGetSettingsSnapshot: async () => createSettingsSnapshotFixture(),
    workspaceGetRepoConfig: async () => ({
      ...createRepoSettingsConfigFixture(WORKSPACE.workspaceId, REPO_PATH),
      blockedSharedSettings: null,
      workspaceName: WORKSPACE.workspaceName,
      defaultModel: { runtimeKind: "codex", providerId: "openai", modelId: "gpt-5" },
      defaultTargetBranch: { remote: "origin", branch: "main" },
      branchPrefix: "odt",
      agentStudioState: { openTaskIds: [] },
    }),
    customAgentRoleList: async () => [],
    gitGetBranches: async () => BRANCHES,
    workspaceSessionWorktreesList: async () => ({ worktrees: [] }),
    workspaceSessionListActive: async () => initialRecords,
    agentRuntimeLoadCatalog: async () => MODEL_CATALOG,
    workspaceSessionLaunch: async (request) => {
      if (request.startup) {
        launchContext = {
          parts: request.parts,
          ...request.startup,
          draftId: request.draftId,
          sessionId: request.sessionId,
        };
      }
      return new Promise<WorkspaceSessionLaunchResult>((resolve) => {
        resolveLaunch = resolve;
      });
    },
  };
  const connection = createTestClientConnection({
    host: createTestHostConnection({
      client: hostClient,
      ...(hasCapability && { hasCapability }),
      subscribeStartupProgress: async (listener) => {
        progressListener = listener;
        return () => {};
      },
    }),
  });
  connection.queryClient.setQueryData(
    workspaceSessionQueryKeys.list(WORKSPACE.workspaceId, false),
    initialRecords,
  );
  const live = createStartupLiveSourceFake(connection.queryClient);
  const sessions = createAgentSessionsStore(WORKSPACE.workspaceId);
  const queues = createAgentMessageQueuesStore();
  const entry =
    initialEntry?.(connection) ??
    `/sessions?workspace=${WORKSPACE.workspaceId}&kind=workspace&draft=${connection.drafts.newWorkspaceSessions.createDraft(WORKSPACE.workspaceId).id}`;
  const searches: string[] = [];

  function App() {
    const [activeWorkspace, setActiveWorkspace] = useState<ActiveWorkspace | null>(WORKSPACE);
    const tasksState = createTasksStateFixture();
    return (
      <StrictMode>
        <MemoryRouter initialEntries={[entry]}>
          <QueryProvider connection={connection}>
            <VisibleSessionTargetProvider>
              <ActiveWorkspaceContext value={{ activeWorkspace, setActiveWorkspace }}>
                <WorkspacePresenceContext
                  value={createWorkspacePresenceFixture({
                    hasWorkspaces: true,
                  })}
                >
                  <WorkspaceStateContext
                    value={createWorkspaceStateFixture({
                      activeWorkspace: WORKSPACE,
                      workspaces: [WORKSPACE],
                    })}
                  >
                    <TaskSnapshotContext value={{ tasks: [], isLoadingTasks: false }}>
                      <TasksStateContext value={tasksState}>
                        <WorkspaceBranchStateContext
                          // SAFETY: test double stubs only the branch context fields read by SessionsPage.
                          value={
                            {
                              branches: BRANCHES,
                              activeBranch: BRANCHES[0] ?? null,
                              isSwitchingBranch: false,
                              isLoadingBranches: false,
                              branchesError: null,
                              switchBranch: async () => {},
                            } as never
                          }
                        >
                          <RuntimeDefinitionsContext
                            value={createRuntimeDefinitionsContextValue({
                              runtimeDefinitions: [CODEX_RUNTIME_DESCRIPTOR],
                              availableRuntimeDefinitions: [CODEX_RUNTIME_DESCRIPTOR],
                              loadRepoRuntimeCatalog: async () => MODEL_CATALOG,
                            })}
                          >
                            <HostRuntimeStatusContext value={createHostRuntimeStatusContextValue()}>
                              <AgentSessionsContext value={sessions}>
                                <AgentMessageQueuesContext value={queues}>
                                  <AgentSessionHistoryLoadContext
                                    value={{ loadAgentSessionHistory: async () => null }}
                                  >
                                    <AgentSessionReadModelStateContext
                                      value={{
                                        sessionReadModelLoadState: {
                                          kind: "ready",
                                          workspaceId: WORKSPACE.workspaceId,
                                        },
                                        workspaceSessionRecordsError: null,
                                        getSessionFault: () => null,
                                        reloadSessionReadModel: () => {},
                                      }}
                                    >
                                      <AgentOperationsContext
                                        // SAFETY: test double only stubs methods referenced by chat surface.
                                        value={
                                          {
                                            sendAgentMessage: async () => null,
                                            stopAgentSession: async () => {},
                                            replyAgentApproval: async () => {},
                                            answerAgentQuestion: async () => {},
                                            readSessionTodos: async () => [],
                                            loadAgentSessionHistory: async () => {},
                                            loadAgentSessionContext: async () => {},
                                            updateAgentSessionModel,
                                            continueInterruptedTurn: async () => {},
                                            cancelUsageLimitAutoResume: async () => {},
                                          } as never
                                        }
                                      >
                                        <ThemeProvider>
                                          <SettingsModalProvider>
                                            <BrowserRuntimeProvider>
                                              <WorkspacePreviewTransitionGuardProvider>
                                                <LocationProbe
                                                  onSearch={(search) => searches.push(search)}
                                                  onNavigateReady={(fn) => {
                                                    nav = fn;
                                                  }}
                                                />
                                                <SessionMenuProvider>{page}</SessionMenuProvider>
                                              </WorkspacePreviewTransitionGuardProvider>
                                            </BrowserRuntimeProvider>
                                          </SettingsModalProvider>
                                        </ThemeProvider>
                                      </AgentOperationsContext>
                                    </AgentSessionReadModelStateContext>
                                  </AgentSessionHistoryLoadContext>
                                </AgentMessageQueuesContext>
                              </AgentSessionsContext>
                            </HostRuntimeStatusContext>
                          </RuntimeDefinitionsContext>
                        </WorkspaceBranchStateContext>
                      </TasksStateContext>
                    </TaskSnapshotContext>
                  </WorkspaceStateContext>
                </WorkspacePresenceContext>
              </ActiveWorkspaceContext>
            </VisibleSessionTargetProvider>
          </QueryProvider>
        </MemoryRouter>
      </StrictMode>
    );
  }

  const view = render(<App />);

  const getLaunchContext = (): LaunchContext => {
    if (!launchContext) throw new Error("Expected launchContext to be recorded");
    return launchContext;
  };

  const emitSavedProgress = async ({
    unboundRecord,
    boundRecord,
    runtimeSession,
  }: {
    unboundRecord: WorkspaceSession;
    boundRecord: WorkspaceSession;
    runtimeSession: AgentSessionControlSummary;
  }) => {
    const context = getLaunchContext();
    const preparedSnapshot = live.prepared({
      context: {
        startupAttemptId: context.startupAttemptId,
        operationId: context.operationId,
      },
      workspaceId: WORKSPACE.workspaceId,
      scope: {
        kind: "workspace",
        sessionId: boundRecord.id,
        draftId: context.draftId,
      },
      ownership: {
        state: "saved",
        target: { kind: "workspace", record: boundRecord, runtimeSession },
      },
    });
    await act(async () => {
      progressListener?.({
        channel: "openducktor://session-startup-progress",
        payload: {
          context: {
            startupAttemptId: context.startupAttemptId,
            operationId: context.operationId,
          },
          hostInstanceId: preparedSnapshot.hostInstanceId,
          revision: 1,
          workspaceId: WORKSPACE.workspaceId,
          scope: {
            kind: "workspace",
            sessionId: unboundRecord.id,
            draftId: context.draftId,
          },
          phase: "running",
          ownership: {
            state: "saved",
            target: { kind: "workspace", record: unboundRecord },
          },
          steps: [
            { id: "checkout", label: "Use current checkout", state: "completed", details: [] },
            { id: "prepare", label: "Start session", state: "running", details: [] },
            {
              id: "instruction",
              label: "Send first message",
              state: "pending",
              details: [],
            },
          ],
        },
      });
    });
    return preparedSnapshot;
  };

  const completeLaunch = async ({
    boundRecord,
    runtimeSession,
    preparedSnapshot,
    submissionId,
  }: {
    boundRecord: WorkspaceSession;
    runtimeSession: AgentSessionControlSummary;
    preparedSnapshot: ReturnType<typeof live.prepared>;
    submissionId: string;
  }) => {
    await act(async () => {
      resolveLaunch({
        workspaceId: WORKSPACE.workspaceId,
        status: "completed",
        sessionId: boundRecord.id,
        record: boundRecord,
        session: runtimeSession,
        startupProgress: {
          ...preparedSnapshot,
          revision: 2,
          instruction: { state: "accepted", submissionId },
          steps: [
            { id: "checkout", label: "Use current checkout", state: "completed", details: [] },
            { id: "prepare", label: "Start session", state: "completed", details: [] },
            {
              id: "instruction",
              label: "Send first message",
              state: "completed",
              details: [],
            },
          ],
        },
      });
    });
  };

  return {
    view,
    connection,
    searches,
    navigate: (to: string) => nav(to),
    /** Lets the settings read reach the tree inside act, so its theme update cannot land after a later wait. */
    settleSettingsRead: async () => {
      await act(async () => {
        await connection.queryClient.ensureQueryData(settingsSnapshotQueryOptions());
        await new Promise<void>((resolve) => notifyManager.schedule(resolve));
      });
    },
    waitForLaunch: async () => {
      await waitFor(() => expect(launchContext).not.toBeNull());
      return getLaunchContext();
    },
    emitSavedProgress,
    completeLaunch,
    dispose: async () => {
      view.unmount();
      live.dispose();
      await connection.dispose();
    },
  };
}

test("StrictMode SSE saved handoff transitions in place to the saved session without creating a replacement draft or backgrounding startup", async () => {
  const unboundRecord = makeSessionRecord("saved-session-1", { generatedTitle: "Hello world" });
  const boundRecord: WorkspaceSession = { ...unboundRecord, externalSessionId: "native-1" };
  const runtimeSession = makeRuntimeSession("native-1");
  const app = renderHandoffApp();
  try {
    await app.settleSettingsRead();
    const editor = app.view.container.querySelector("[data-composer-editor]");
    if (!(editor instanceof HTMLElement)) throw new Error("Expected composer editor");
    await waitFor(() => expect(editor.getAttribute("contenteditable")).toBe("true"));
    await act(async () => {
      editor.textContent = "Hello world";
      fireEvent.input(editor);
    });
    const sendButton = await app.view.findByRole("button", { name: "Send message" });
    await waitFor(() => expect(sendButton.hasAttribute("disabled")).toBe(false));
    await act(async () => {
      fireEvent.click(sendButton);
    });
    const launchContext = await app.waitForLaunch();

    // Emit SSE saved ownership while runtime start is still running.
    const preparedSnapshot = await app.emitSavedProgress({
      unboundRecord,
      boundRecord,
      runtimeSession,
    });

    await waitFor(() => {
      expect(app.searches.at(-1)).toContain(`session=${unboundRecord.id}`);
    });
    expect(app.searches.at(-1)).not.toContain("draft=");
    expect(app.connection.drafts.newWorkspaceSessions.getSnapshot()).toHaveLength(0);
    expect(
      app.connection.startupAttempts.getAttempt(launchContext.startupAttemptId)?.presentation,
    ).toBe("inline");
    // The user can write the next message while the session starts. Only Send waits.
    const handoffEditor = app.view.container.querySelector("[data-composer-editor]");
    if (!(handoffEditor instanceof HTMLElement)) throw new Error("Expected composer editor");
    expect(handoffEditor.getAttribute("contenteditable")).toBe("true");
    expect(handoffEditor.textContent).not.toContain("Hello world");
    expect(app.view.getByText("Hello world", { selector: "p" })).toBeDefined();
    await act(async () => {
      handoffEditor.textContent = "And then";
      fireEvent.input(handoffEditor);
    });
    expect(app.view.getByRole("button", { name: "Send message" }).hasAttribute("disabled")).toBe(
      true,
    );

    // Finish launch and verify Session ready summary row remains inline (not released by StrictMode).
    await app.completeLaunch({
      boundRecord,
      runtimeSession,
      preparedSnapshot,
      submissionId: "sub-1",
    });

    await waitFor(() => {
      const attempt = app.connection.startupAttempts.getAttempt(launchContext.startupAttemptId);
      expect(attempt?.status.phase).toBe("ready");
      expect(attempt?.presentation).toBe("inline");
    });
    expect(app.view.getByText("Session ready")).toBeDefined();
    expect(app.view.container.querySelector("[data-composer-editor]")?.textContent).toBe(
      "And then",
    );
  } finally {
    await app.dispose();
  }
}, 5_000);

test("StrictMode opening a new draft from an existing session and submitting hands off without replacement draft or toast", async () => {
  const existingRecord = makeSessionRecord("existing-session-1", {
    externalSessionId: "native-existing",
    generatedTitle: "Existing session",
    createdAt: 500,
    updatedAt: 500,
  });
  const unboundRecord = makeSessionRecord("saved-session-2");
  const boundRecord: WorkspaceSession = {
    ...unboundRecord,
    externalSessionId: "native-2",
    generatedTitle: "From existing",
  };
  const runtimeSession = makeRuntimeSession("native-2");

  const app = renderHandoffApp({
    initialRecords: [existingRecord],
    initialEntry: () =>
      `/sessions?workspace=${WORKSPACE.workspaceId}&kind=workspace&session=${existingRecord.id}`,
  });
  let sawUnavailableFlash = false;
  let sawUntitledFlash = false;
  const flashObserver = new MutationObserver(() => {
    const text = app.view.container.textContent ?? "";
    if (text.includes("This session is unavailable")) sawUnavailableFlash = true;
    if (text.includes("Untitled session")) sawUntitledFlash = true;
  });
  flashObserver.observe(app.view.container, {
    childList: true,
    subtree: true,
    characterData: true,
  });
  try {
    await app.settleSettingsRead();
    await waitFor(() => expect(app.view.getByText("Existing session")).toBeDefined());
    const draft = app.connection.drafts.newWorkspaceSessions.createDraft(WORKSPACE.workspaceId);
    await act(async () => {
      void app.navigate(
        `/sessions?workspace=${WORKSPACE.workspaceId}&kind=workspace&draft=${draft.id}`,
      );
    });
    const editor = await waitFor(() => {
      const nodes = [...app.view.container.querySelectorAll("[data-composer-editor]")];
      const node = nodes.find(
        (candidate): candidate is HTMLElement =>
          candidate instanceof HTMLElement && candidate.closest("[inert]") === null,
      );
      if (!node) throw new Error("Missing active draft editor");
      expect(node.getAttribute("contenteditable")).toBe("true");
      return node;
    });
    const draftSearches = app.searches.filter((search) => search.includes("draft="));
    expect(draftSearches.length).toBeGreaterThan(0);
    expect(draftSearches.every((search) => search.includes(`draft=${draft.id}`))).toBe(true);
    await act(async () => {
      editor.textContent = "From existing";
      fireEvent.input(editor);
    });
    const sendButton = await waitFor(() => {
      const buttons = app.view.getAllByRole("button", { name: "Send message" });
      const activeButton = buttons.find((button) => button.closest("[inert]") === null);
      if (!activeButton) throw new Error("Missing active send button");
      expect(activeButton.hasAttribute("disabled")).toBe(false);
      return activeButton;
    });
    await act(async () => {
      fireEvent.click(sendButton);
    });
    const launchContext = await app.waitForLaunch();

    const preparedSnapshot = await app.emitSavedProgress({
      unboundRecord,
      boundRecord,
      runtimeSession,
    });

    await waitFor(() => {
      expect(app.searches.at(-1)).toContain(`session=${unboundRecord.id}`);
    });
    expect(app.searches.at(-1)).not.toContain("draft=");
    expect(app.connection.drafts.newWorkspaceSessions.getSnapshot()).toHaveLength(0);
    expect(
      app.connection.startupAttempts.getAttempt(launchContext.startupAttemptId)?.presentation,
    ).toBe("inline");
    const handoffToggle = app.view.getByRole("button", { name: /^Starting session\./ });
    expect(handoffToggle.getAttribute("aria-expanded")).toBe("false");
    expect(handoffToggle.closest(".inline-startup-enter")).toBeNull();
    expect(sawUnavailableFlash).toBe(false);
    expect(sawUntitledFlash).toBe(false);

    await app.completeLaunch({
      boundRecord,
      runtimeSession,
      preparedSnapshot,
      submissionId: "sub-2",
    });

    await waitFor(() => {
      const attempt = app.connection.startupAttempts.getAttempt(launchContext.startupAttemptId);
      expect(attempt?.status.phase).toBe("ready");
      expect(attempt?.presentation).toBe("inline");
    });
    expect(app.view.getByText("Session ready")).toBeDefined();
    expect(sawUnavailableFlash).toBe(false);
    expect(sawUntitledFlash).toBe(false);
  } finally {
    flashObserver.disconnect();
    await app.dispose();
  }
}, 5_000);

test("the right panel and the composer focus of a draft stay when its session starts", async () => {
  const app = renderHandoffApp();
  try {
    await app.settleSettingsRead();
    const show = await app.view.findByRole("button", { name: "Show right panel" });
    await act(async () => {
      fireEvent.click(show);
    });
    const diffsTab = await app.view.findByRole("tab", { name: "Diffs" });
    const editor = app.view.container.querySelector("[data-composer-editor]");
    if (!(editor instanceof HTMLElement)) throw new Error("Expected composer editor");
    await waitFor(() => expect(editor.getAttribute("contenteditable")).toBe("true"));
    await act(async () => {
      editor.focus();
      editor.textContent = "Hello world";
      fireEvent.input(editor);
    });
    const sendButton = await app.view.findByRole("button", { name: "Send message" });
    await waitFor(() => expect(sendButton.hasAttribute("disabled")).toBe(false));
    await act(async () => {
      fireEvent.click(sendButton);
    });

    const { draftId, sessionId } = await app.waitForLaunch();
    expect(sessionId).toBe(draftId);
    const unboundRecord = makeSessionRecord(draftId, { generatedTitle: "Hello world" });
    const boundRecord: WorkspaceSession = { ...unboundRecord, externalSessionId: "native-1" };
    const runtimeSession = makeRuntimeSession("native-1");
    const preparedSnapshot = await app.emitSavedProgress({
      unboundRecord,
      boundRecord,
      runtimeSession,
    });
    await waitFor(() => expect(app.searches.at(-1)).toContain(`session=${draftId}`));
    expect(document.activeElement?.getAttribute("aria-label")).toBe("Message composer");
    expect(app.view.getByRole("tab", { name: "Diffs" })).toBe(diffsTab);
    // The session is not ready yet. Its other actions hide, and the panel buttons stay.
    const hidden = (name: string) =>
      app.view.getByRole("button", { name }).closest(".session-header-deferred") !== null;
    expect(hidden("Archive session")).toBe(true);
    expect(hidden("Hide right panel")).toBe(false);

    await app.completeLaunch({
      boundRecord,
      runtimeSession,
      preparedSnapshot,
      submissionId: "sub-1",
    });
    await app.view.findByText("Session ready");
    expect(app.view.getByRole("tab", { name: "Diffs" })).toBe(diffsTab);
  } finally {
    await app.dispose();
  }
}, 5_000);

test("the start shows the text of the user, and the message also carries the diff comment", async () => {
  const app = renderHandoffApp();
  try {
    await app.settleSettingsRead();
    const [draft] = app.connection.drafts.newWorkspaceSessions.getSnapshot();
    if (!draft) throw new Error("Expected a draft.");
    act(() => {
      app.connection.drafts.inlineComments
        .getState()
        .addDraft(sessionCommentOwnerKey({ workspaceId: draft.workspaceId, sessionId: draft.id }), {
          filePath: "README.md",
          diffScope: "uncommitted",
          startLine: 1,
          endLine: 1,
          side: "new",
          text: "Say why.",
          codeContext: [],
        });
    });
    const editor = app.view.container.querySelector("[data-composer-editor]");
    if (!(editor instanceof HTMLElement)) throw new Error("Expected composer editor");
    await waitFor(() => expect(editor.getAttribute("contenteditable")).toBe("true"));
    await act(async () => {
      editor.textContent = "Hello world";
      fireEvent.input(editor);
    });
    const sendButton = await app.view.findByRole("button", { name: "Send message" });
    await waitFor(() => expect(sendButton.hasAttribute("disabled")).toBe(false));
    await act(async () => {
      fireEvent.click(sendButton);
    });
    const { startupAttemptId, parts } = await app.waitForLaunch();
    expect(JSON.stringify(parts)).toContain("Instruction: Say why.");
    const attempt = app.connection.startupAttempts.getAttempt(startupAttemptId);
    expect(attempt?.label).toBe("Hello world");
    expect(attempt?.submittedComposer && draftToSerializedText(attempt.submittedComposer)).toBe(
      "Hello world",
    );
  } finally {
    await app.dispose();
  }
}, 5_000);

test("a host that cannot run draft tools shows no panel buttons and gets no reserved ID", async () => {
  const app = renderHandoffApp({
    hasCapability: (capability) => capability !== REMOTE_SESSION_DRAFT_TOOLS_CAPABILITY,
  });
  try {
    await app.settleSettingsRead();
    const editor = app.view.container.querySelector("[data-composer-editor]");
    if (!(editor instanceof HTMLElement)) throw new Error("Expected composer editor");
    await waitFor(() => expect(editor.getAttribute("contenteditable")).toBe("true"));
    expect(app.view.queryByRole("button", { name: "Show right panel" })).toBeNull();
    expect(app.view.queryByRole("button", { name: "Show bottom panel" })).toBeNull();
    await act(async () => {
      editor.textContent = "Hello world";
      fireEvent.input(editor);
    });
    const sendButton = await app.view.findByRole("button", { name: "Send message" });
    await waitFor(() => expect(sendButton.hasAttribute("disabled")).toBe(false));
    await act(async () => {
      fireEvent.click(sendButton);
    });
    expect((await app.waitForLaunch()).sessionId).toBeUndefined();
  } finally {
    await app.dispose();
  }
}, 5_000);

test("the session gets a model that the user chooses while its screen waits to open", async () => {
  const unboundRecord = makeSessionRecord("saved-session-model");
  const boundRecord: WorkspaceSession = { ...unboundRecord, externalSessionId: "native-model" };
  const runtimeSession = makeRuntimeSession("native-model");
  const opened = Promise.withResolvers<void>();
  const updateAgentSessionModel = mock(async () => {});
  const target = {
    workspaceId: WORKSPACE.workspaceId,
    runnerId: TEST_RUNNER_ID,
    repoPath: REPO_PATH,
  };
  let draft!: WorkspaceSessionDraft;
  let core!: ReturnType<typeof useWorkspaceSessionDraftCore>;
  function DraftPage() {
    core = useWorkspaceSessionDraftCore({ target, draft });
    return null;
  }
  const app = renderHandoffApp({
    page: <DraftPage />,
    updateAgentSessionModel,
    initialEntry: ({ drafts }) => {
      const { id } = drafts.newWorkspaceSessions.createDraft(WORKSPACE.workspaceId);
      drafts.newWorkspaceSessions.updateComposer(id, {
        segments: [{ id: "text", kind: "text", text: "Hello world" }],
        attachments: [],
      });
      draft = drafts.newWorkspaceSessions.getDraft(id)!;
      return "/sessions";
    },
  });
  try {
    await app.settleSettingsRead();
    await waitFor(() => expect(core.validation.canSubmit).toBe(true));
    let submitted!: Promise<unknown>;
    act(() => {
      submitted = core.actions.submit({
        submittedComposer: draft.composer,
        onBoundRecord: () => opened.promise,
      });
    });
    await app.waitForLaunch();
    const preparedSnapshot = await app.emitSavedProgress({
      unboundRecord,
      boundRecord,
      runtimeSession,
    });
    await app.completeLaunch({
      boundRecord,
      runtimeSession,
      preparedSnapshot,
      submissionId: "sub-model",
    });

    const nextModel = {
      runtimeKind: "codex" as const,
      providerId: "openai",
      modelId: "gpt-5-mini",
    };
    act(() => {
      app.connection.chatStarts.chooseModel(draft.id, nextModel);
    });
    await act(async () => {
      opened.resolve();
      await submitted;
    });
    expect(updateAgentSessionModel).toHaveBeenCalledWith(
      expect.objectContaining({ externalSessionId: "native-model" }),
      nextModel,
    );
  } finally {
    opened.resolve();
    await app.dispose();
  }
});
