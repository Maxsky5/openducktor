import { ThemeProvider } from "@/components/layout/theme-provider";
import { taskWorktreeQueryOptions } from "@openducktor/frontend-core/queries/build-runtime";
import { describe, expect, jest, test, mock } from "bun:test";
import {
  type AgentSessionHistoryMessage,
  CLAUDE_RUNTIME_DESCRIPTOR,
  CODEX_RUNTIME_DESCRIPTOR,
  OPENCODE_RUNTIME_DESCRIPTOR,
} from "@openducktor/contracts";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { createRef, type PropsWithChildren, type ReactElement } from "react";
import { agentSessionIdentityKey } from "@openducktor/frontend-core/lib/agent-session-identity";
import { ClientConnectionProvider } from "@openducktor/frontend-core/connection/client-connection-react";
import { createTestClientConnection } from "@openducktor/frontend-core/test-support/test-client-connection";
import { setupTestingLibraryFakeTimers } from "@openducktor/frontend-core/test-support/testing-library-fake-timers";
import { QueryProvider } from "@/test-utils/query-provider";
import {
  createHostRuntimeStatusContextValue,
  createRuntimeDefinitionsContextValue,
} from "@/pages/agents/agent-studio-test-utils";
import { toAgentStudioTranscriptTarget } from "@/pages/agents/agent-studio-transcript";
import { createAgentSessionsStore } from "@openducktor/frontend-core/sessions/agent-sessions-store";
import { RuntimeDefinitionsContext } from "@openducktor/frontend-core/app-state/app-state-contexts";
import {
  AgentOperationsContext,
  AgentSessionHistoryLoadContext,
  AgentSessionReadModelStateContext,
  AgentSessionsContext,
  HostRuntimeStatusContext,
} from "@openducktor/frontend-core/sessions/session-contexts";
import {
  appendSessionMessage,
  createSessionMessagesState,
} from "@openducktor/frontend-core/sessions/agent-orchestrator/support/messages";
import { settingsSnapshotQueryOptions } from "@openducktor/frontend-core/queries/workspace";
import {
  createAgentSessionFixture,
  createChatSettingsFixture,
  createHostRuntimeStatusFixture,
  createRuntimeCatalogFixture,
  createSettingsSnapshotFixture,
} from "@/test-utils/shared-test-fixtures";
import type { AgentOperationsContextValue } from "@/types/state-slices";
import type { AgentChatThreadModel } from "./agent-chat.types";
import { SubagentMessage } from "./subagent-message";
import { AgentChatMessageCard } from "./agent-chat-message-card";
import { AgentChatThread } from "./agent-chat-thread";
import { AgentChatSettingsProvider } from "./agent-chat-settings-context";
import { presentRegularToolCall } from "./agent-chat-test-fixtures";
import {
  buildMessage,
  buildQuestionRequest,
  buildApprovalRequest,
  buildSession,
} from "@openducktor/frontend-core/test-support/agent-chat-transcript-fixtures";
import { NativeTranscriptTab } from "@/features/session-panels/session-child-view";
import { OpenSubagentContext, type NativeRow } from "@/features/session-panels/session-child-rows";
import type { AgentSessionTranscriptTarget } from "@openducktor/frontend-core/sessions/transcript/agent-session-transcript-target";
import { TEST_RUNNER_ID } from "@openducktor/frontend-core/test-support/runner-fixture";

setupTestingLibraryFakeTimers();
const transcriptTarget: AgentSessionTranscriptTarget = {
  runnerId: TEST_RUNNER_ID,
  externalSessionId: "session-child-1",
  runtimeKind: "opencode",
  workingDirectory: "/repo-a",
};

const createThreadModel = (overrides: Partial<AgentChatThreadModel> = {}): AgentChatThreadModel => {
  const session = buildSession();

  return {
    modelCatalog: null,
    transcript: {
      kind: "session",
      session,
      target: session,
      workspaceId: "workspace-a",
      displayedSessionKey: agentSessionIdentityKey(session),
      shouldResetWindow: false,
      notice: null,
    },
    isSessionWorking: false,
    runtimePresentation: {
      runtimeKind: "opencode",
      presentToolCall: presentRegularToolCall,
      supportedApprovalReplyOutcomes: ["approve_once", "approve_session", "reject"],
      supportsRunningCommandOutput: false,
    },
    isInteractionEnabled: true,
    emptyState: null,
    isStarting: false,
    isSending: false,
    pendingApprovalRequests: [],
    pendingQuestionRequests: [],
    todos: [],
    canSubmitQuestionAnswers: true,
    isSubmittingQuestionByRequestId: {},
    onSubmitQuestionAnswers: async () => {},
    canReplyToApprovals: true,
    isSubmittingApprovalByRequestId: {},
    approvalReplyErrorByRequestId: {},
    onReplyApproval: async () => {},
    sessionAuxiliaryError: null,
    todoPanelCollapsed: false,
    onToggleTodoPanel: () => {},
    messagesContainerRef: createRef<HTMLDivElement>(),
    scrollToBottomOnSendRef: { current: null },
    ...overrides,
  };
};

const RECOVERED_HISTORY: AgentSessionHistoryMessage = {
  messageId: "recovered-message",
  role: "user",
  timestamp: "2026-08-11T20:00:00.000Z",
  text: "Recovered history",
  displayParts: [],
  state: "read",
  parts: [],
};

/** The session providers of a transcript tab, with a history read of the runtime. */
const createTranscriptProviders = (
  readSessionHistory: AgentOperationsContextValue["readSessionHistory"],
  sessionStore = createAgentSessionsStore("/repo-a"),
) => {
  const connection = createTestClientConnection();
  const queryClient = connection.queryClient;
  queryClient.setQueryData(
    settingsSnapshotQueryOptions().queryKey,
    createSettingsSnapshotFixture(),
  );
  const runtimeDefinitionsContext = createRuntimeDefinitionsContextValue({
    runtimeDefinitions: [OPENCODE_RUNTIME_DESCRIPTOR],
    availableRuntimeDefinitions: [OPENCODE_RUNTIME_DESCRIPTOR],
  });
  const hostRuntimeStatusContext = createHostRuntimeStatusContextValue({
    statusByKind: {
      opencode: createHostRuntimeStatusFixture({ kind: "opencode" }),
    },
  });
  const operations: AgentOperationsContextValue = {
    describeGeneratedImages: async () => {
      throw new Error("Unexpected image metadata read");
    },
    beginGeneratedImageBatch: async () => {
      throw new Error("Unexpected beginGeneratedImageBatch");
    },
    releaseGeneratedImageBatch: async () => {
      throw new Error("Unexpected releaseGeneratedImageBatch");
    },
    readGeneratedImage: async () => {
      throw new Error("Unexpected generated image read");
    },
    readSessionTodos: async () => [],
    readSessionToolPart: async () => {
      throw new Error("Unexpected tool part read");
    },
    readSessionHistory,
    readSessionSubagentHistory: async () => [],
    readSessionHistoryPage: async () => {
      throw new Error("Unexpected history page read");
    },
    loadAgentSessionHistory: async () => null,
    loadEarlierAgentSessionHistory: async () => null,
    loadAgentSessionContext: async () => undefined,
    sendAgentMessage: async () => null,
    manageAgentMessageQueue: async () => {},
    stopAgentSession: async () => undefined,
    continueInterruptedTurn: async () => undefined,
    cancelUsageLimitAutoResume: async () => {},
    updateAgentSessionModel: async () => undefined,
    replyAgentApproval: async () => undefined,
    answerAgentQuestion: async () => undefined,
    allowDeniedAction: async () => undefined,
  };
  return ({ children }: PropsWithChildren): ReactElement => (
    <ClientConnectionProvider connection={connection}>
      <RuntimeDefinitionsContext.Provider value={runtimeDefinitionsContext}>
        <HostRuntimeStatusContext.Provider value={hostRuntimeStatusContext}>
          <AgentSessionsContext.Provider value={sessionStore}>
            <AgentOperationsContext.Provider value={operations}>
              <AgentSessionHistoryLoadContext
                value={{ loadAgentSessionHistory: operations.loadAgentSessionHistory }}
              >
                <AgentSessionReadModelStateContext
                  value={{
                    sessionReadModelLoadState: { kind: "ready", workspaceId: "workspace-a" },
                    reloadSessionReadModel: () => {},
                    getSessionFault: () => null,
                    workspaceSessionRecordsError: null,
                  }}
                >
                  {children}
                </AgentSessionReadModelStateContext>
              </AgentSessionHistoryLoadContext>
            </AgentOperationsContext.Provider>
          </AgentSessionsContext.Provider>
        </HostRuntimeStatusContext.Provider>
      </RuntimeDefinitionsContext.Provider>
    </ClientConnectionProvider>
  );
};

describe("Subagent model preview", () => {
  const parentSession = {
    ...transcriptTarget,
    externalSessionId: "parent",
    sessionScope: { kind: "repository", workspaceId: "workspace-a" },
  } as const;
  const selection = { providerId: "test", modelId: "child-model", variant: "high" };
  const card = (
    <OpenSubagentContext value={mock()}>
      <SubagentMessage
        meta={{
          kind: "subagent",
          partId: "part",
          correlationKey: "part",
          status: "completed",
          externalSessionId: transcriptTarget.externalSessionId,
        }}
        parentSession={parentSession}
        modelCatalog={{
          models: [
            {
              ...selection,
              id: "child-model",
              providerName: "Test",
              modelName: "Child model",
              variants: ["high"],
            },
          ],
          defaultModelsByProvider: {},
        }}
        pendingCount={0}
        timeLabel="10:36 PM"
      />
    </OpenSubagentContext>
  );

  test("reads only the child on hover and shows its catalog name and effort", async () => {
    const readHistory = mock(async (): Promise<AgentSessionHistoryMessage[]> => [
      { ...RECOVERED_HISTORY, model: { providerId: "test", modelId: "first" } },
      {
        messageId: "reply",
        timestamp: RECOVERED_HISTORY.timestamp,
        role: "assistant",
        text: "Done",
        parts: [],
        model: selection,
      },
    ]);
    render(card, { wrapper: createTranscriptProviders(readHistory) });
    const action = screen.getByRole("button", { name: "View subagent session" });
    fireEvent.pointerOver(action, { pointerType: "mouse" });
    act(() => {
      jest.advanceTimersByTime(499);
    });
    expect(readHistory).not.toHaveBeenCalled();
    expect(await screen.findByText("Child model")).toBeTruthy();
    expect(readHistory).toHaveBeenCalledWith(
      expect.objectContaining({ ...transcriptTarget, sessionScope: parentSession.sessionScope }),
    );
    expect(screen.getByText("high")).toBeTruthy();
    expect(screen.getByRole("img", { name: "OpenCode" })).toBeTruthy();
  });

  test("uses a loaded child's reply without a second history read", async () => {
    const store = createAgentSessionsStore("/repo-a");
    store.replaceSession(
      createAgentSessionFixture({
        ...transcriptTarget,
        sessionAssociation: parentSession.sessionScope,
        selectedModel: null,
        historyLoadState: "loaded",
        messages: createSessionMessagesState(transcriptTarget.externalSessionId, [
          buildMessage("assistant", "Done", { meta: { kind: "assistant", ...selection } }),
        ]),
      }),
    );
    const readHistory = mock(async () => []);
    render(card, { wrapper: createTranscriptProviders(readHistory, store) });
    fireEvent.pointerOver(screen.getByRole("button"), { pointerType: "mouse" });
    expect(await screen.findByText("Child model")).toBeTruthy();
    expect(readHistory).not.toHaveBeenCalled();
  });

  test("exposes a failed model read in the row", async () => {
    render(card, {
      wrapper: createTranscriptProviders(async () => {
        throw new Error("Cannot read child history");
      }),
    });
    fireEvent.pointerOver(screen.getByRole("button"), { pointerType: "mouse" });
    expect((await screen.findByText("Could not load model")).title).toBe(
      "Cannot read child history",
    );
  });
});

describe("NativeTranscriptTab", () => {
  for (const runtimeKind of ["codex", "opencode"] as const) {
    test(`updates an already-open ${runtimeKind} subagent transcript`, async () => {
      const sessionStore = createAgentSessionsStore("/repo-a");
      const target = {
        ...transcriptTarget,
        runtimeKind,
        sessionScope: {
          kind: "workflow",
          workspaceId: "workspace-1",
          taskId: "task-1",
          role: "build",
        } as const,
      };
      const childSession = createAgentSessionFixture({
        externalSessionId: "session-child-1",
        runtimeKind,
        sessionAssociation: { kind: "unbound" },
        status: "running",
        pendingApprovals: [buildApprovalRequest()],
        pendingQuestions: [buildQuestionRequest()],
        workingDirectory: "/repo-a",
        historyLoadState: "loaded",
        messages: createSessionMessagesState("session-child-1", [
          buildMessage("assistant", "Current child message. [Preview child file](src/file.bin)", {
            id: "child-message-1",
          }),
          buildMessage("system", "Nested", {
            id: "nested",
            meta: {
              kind: "subagent",
              partId: "nested",
              correlationKey: "nested",
              status: "running",
              description: "Inspect nested code",
              agent: "review",
              externalSessionId: "nested",
            },
          }),
        ]),
      });
      sessionStore.replaceSession(childSession);
      const connection = createTestClientConnection({
        client: {
          gitCanonicalizePath: async (_runnerId, path) => path,
          filesystemReadTextFile: async (file) => ({
            kind: "unsupported",
            ...file,
            reason: "binary",
            message: "Binary child file",
            size: 3,
            mtimeMs: 1,
          }),
        },
      });
      const queryClient = connection.queryClient;
      queryClient.setQueryData(
        settingsSnapshotQueryOptions().queryKey,
        createSettingsSnapshotFixture(),
      );
      const runtimeDefinitionsContext = createRuntimeDefinitionsContextValue({
        runtimeDefinitions: [OPENCODE_RUNTIME_DESCRIPTOR, CODEX_RUNTIME_DESCRIPTOR],
        availableRuntimeDefinitions: [OPENCODE_RUNTIME_DESCRIPTOR, CODEX_RUNTIME_DESCRIPTOR],
      });
      const hostRuntimeStatusContext = createHostRuntimeStatusContextValue({
        statusByKind: {
          codex: createHostRuntimeStatusFixture({ kind: "codex" }),
          opencode: createHostRuntimeStatusFixture({ kind: "opencode" }),
        },
      });
      const operations: AgentOperationsContextValue = {
        describeGeneratedImages: async () => {
          throw new Error("Unexpected image metadata read");
        },
        beginGeneratedImageBatch: async () => {
          throw new Error("Unexpected beginGeneratedImageBatch");
        },
        releaseGeneratedImageBatch: async () => {
          throw new Error("Unexpected releaseGeneratedImageBatch");
        },
        readGeneratedImage: async () => {
          throw new Error("Unexpected generated image read");
        },
        readSessionTodos: async () => [],
        readSessionHistory: async () => [],
        readSessionSubagentHistory: async () => [],
        readSessionHistoryPage: async () => {
          throw new Error("Unexpected history page read");
        },
        readSessionToolPart: async () => {
          throw new Error("Unexpected tool part read");
        },
        loadAgentSessionHistory: async () => null,
        loadEarlierAgentSessionHistory: async () => null,
        loadAgentSessionContext: async () => undefined,
        sendAgentMessage: async () => null,
        manageAgentMessageQueue: async () => {},
        stopAgentSession: async () => undefined,
        continueInterruptedTurn: async () => undefined,
        cancelUsageLimitAutoResume: async () => {},
        updateAgentSessionModel: async () => undefined,
        replyAgentApproval: mock(async () => undefined),
        answerAgentQuestion: mock(async () => undefined),
        allowDeniedAction: async () => undefined,
      };
      const wrapper = ({ children }: PropsWithChildren): ReactElement => (
        <ClientConnectionProvider connection={connection}>
          <RuntimeDefinitionsContext.Provider value={runtimeDefinitionsContext}>
            <HostRuntimeStatusContext.Provider value={hostRuntimeStatusContext}>
              <AgentSessionsContext.Provider value={sessionStore}>
                <AgentOperationsContext.Provider value={operations}>
                  <AgentSessionHistoryLoadContext
                    value={{ loadAgentSessionHistory: operations.loadAgentSessionHistory }}
                  >
                    <AgentSessionReadModelStateContext
                      value={{
                        sessionReadModelLoadState: { kind: "ready", workspaceId: "workspace-a" },
                        reloadSessionReadModel: () => {},
                        getSessionFault: () => null,
                        workspaceSessionRecordsError: null,
                      }}
                    >
                      {children}
                    </AgentSessionReadModelStateContext>
                  </AgentSessionHistoryLoadContext>
                </AgentOperationsContext.Provider>
              </AgentSessionsContext.Provider>
            </HostRuntimeStatusContext.Provider>
          </RuntimeDefinitionsContext.Provider>
        </ClientConnectionProvider>
      );
      queryClient.setQueryData(
        taskWorktreeQueryOptions({
          workspaceId: "workspace-1",
          taskId: "task-1",
        }).queryKey,
        () => ({ workingDirectory: "/repo-a/task-worktree" }),
      );
      const openFile = mock(() => {});
      const openNested = mock(() => {});
      const rendered = render(
        <ThemeProvider>
          <OpenSubagentContext value={openNested}>
            <NativeTranscriptTab
              workspaceId="workspace-a"
              workspaceRepoPath="/repo-a"
              target={target}
              onSelectFile={openFile}
            />
          </OpenSubagentContext>
        </ThemeProvider>,
        { wrapper },
      );

      try {
        expect(await screen.findByText(/Current child message/)).toBeTruthy();

        await act(async () => {
          sessionStore.updateSession(target, (current) => ({
            ...current,
            messages: appendSessionMessage(
              current,
              buildMessage("assistant", "New child message while open", {
                id: "child-message-2",
              }),
            ),
          }));
        });

        await waitFor(() => {
          expect(screen.getByText("New child message while open")).toBeTruthy();
        });
        fireEvent.click(screen.getByRole("button", { name: "View subagent session" }));
        expect(openNested).toHaveBeenCalledWith(
          expect.objectContaining({
            owner: expect.objectContaining({ externalSessionId: "session-child-1" }),
            target: expect.objectContaining({
              externalSessionId: "nested",
              sessionScope: target.sessionScope,
            }),
          }),
        );
        fireEvent.click(screen.getByRole("button", { name: "Approve once" }));
        const childIdentity = { ...transcriptTarget, runtimeKind };
        expect(operations.replyAgentApproval).toHaveBeenCalledWith(
          childIdentity,
          expect.objectContaining({ requestId: "permission-1" }),
          "approve_once",
          undefined,
        );
        fireEvent.click(screen.getByText("Frontend"));
        fireEvent.click(screen.getByText("Confirm Answers"));
        expect(operations.answerAgentQuestion).toHaveBeenCalledWith(
          childIdentity,
          expect.objectContaining({ requestId: "request-1" }),
          [["Frontend"]],
          target.sessionScope,
        );
        const link = screen.getByRole("link", { name: "Preview child file" });
        await act(async () => {
          link.focus();
          fireEvent.click(link);
        });
        await waitFor(() =>
          expect(openFile).toHaveBeenCalledWith(
            expect.objectContaining({ relativePath: "src/file.bin" }),
            expect.anything(),
          ),
        );
      } finally {
        rendered.unmount();
        queryClient.clear();
      }
    });
  }

  test("retries failed runtime transcript history from the error notice", async () => {
    let historyAttempts = 0;
    const wrapper = createTranscriptProviders(async () => {
      historyAttempts += 1;
      if (historyAttempts === 1) {
        throw new Error("History unavailable");
      }
      return [RECOVERED_HISTORY];
    });
    const rendered = render(
      <NativeTranscriptTab
        workspaceId="workspace-a"
        workspaceRepoPath="/repo-a"
        target={transcriptTarget}
        onSelectFile={() => {}}
      />,
      { wrapper },
    );

    try {
      expect(await screen.findByText("Failed to load session")).toBeTruthy();
      fireEvent.click(await screen.findByRole("button", { name: "Retry" }));

      expect(await screen.findByText("Recovered history")).toBeTruthy();
      expect(historyAttempts).toBe(2);
    } finally {
      rendered.unmount();
    }
  });

  test("retries a failed skill catalog from the transcript notice", async () => {
    const sessionStore = createAgentSessionsStore("/repo-a");
    const connection = createTestClientConnection();
    const queryClient = connection.queryClient;
    queryClient.setQueryData(
      settingsSnapshotQueryOptions().queryKey,
      createSettingsSnapshotFixture(),
    );
    let catalogAttempts = 0;
    let catalogAvailable = false;
    const runtimeDefinitionsContext = createRuntimeDefinitionsContextValue({
      runtimeDefinitions: [CLAUDE_RUNTIME_DESCRIPTOR],
      availableRuntimeDefinitions: [CLAUDE_RUNTIME_DESCRIPTOR],
      loadRepoRuntimeCatalog: async () => {
        catalogAttempts += 1;
        if (!catalogAvailable) {
          throw new Error("Catalog offline");
        }
        return createRuntimeCatalogFixture({ skills: { skills: [] } });
      },
    });
    const hostRuntimeStatusContext = createHostRuntimeStatusContextValue({
      statusByKind: {
        claude: createHostRuntimeStatusFixture({ kind: "claude" }),
      },
    });
    const operations: AgentOperationsContextValue = {
      describeGeneratedImages: async () => {
        throw new Error("Unexpected image metadata read");
      },
      beginGeneratedImageBatch: async () => {
        throw new Error("Unexpected beginGeneratedImageBatch");
      },
      releaseGeneratedImageBatch: async () => {
        throw new Error("Unexpected releaseGeneratedImageBatch");
      },
      readGeneratedImage: async () => {
        throw new Error("Unexpected generated image read");
      },
      readSessionTodos: async () => [],
      readSessionHistory: async () => [],
      readSessionSubagentHistory: async () => [],
      readSessionHistoryPage: async () => {
        throw new Error("Unexpected history page read");
      },
      readSessionToolPart: async () => {
        throw new Error("Unexpected tool part read");
      },
      loadAgentSessionHistory: async () => null,
      loadEarlierAgentSessionHistory: async () => null,
      loadAgentSessionContext: async () => undefined,
      sendAgentMessage: async () => null,
      manageAgentMessageQueue: async () => {},
      stopAgentSession: async () => undefined,
      continueInterruptedTurn: async () => undefined,
      cancelUsageLimitAutoResume: async () => {},
      updateAgentSessionModel: async () => undefined,
      replyAgentApproval: async () => undefined,
      answerAgentQuestion: async () => undefined,
      allowDeniedAction: async () => undefined,
    };
    const wrapper = ({ children }: PropsWithChildren): ReactElement => (
      <ClientConnectionProvider connection={connection}>
        <RuntimeDefinitionsContext.Provider value={runtimeDefinitionsContext}>
          <HostRuntimeStatusContext.Provider value={hostRuntimeStatusContext}>
            <AgentSessionsContext.Provider value={sessionStore}>
              <AgentOperationsContext.Provider value={operations}>
                <AgentSessionHistoryLoadContext
                  value={{ loadAgentSessionHistory: operations.loadAgentSessionHistory }}
                >
                  <AgentSessionReadModelStateContext
                    value={{
                      sessionReadModelLoadState: { kind: "ready", workspaceId: "workspace-a" },
                      reloadSessionReadModel: () => {},
                      getSessionFault: () => null,
                      workspaceSessionRecordsError: null,
                    }}
                  >
                    {children}
                  </AgentSessionReadModelStateContext>
                </AgentSessionHistoryLoadContext>
              </AgentOperationsContext.Provider>
            </AgentSessionsContext.Provider>
          </HostRuntimeStatusContext.Provider>
        </RuntimeDefinitionsContext.Provider>
      </ClientConnectionProvider>
    );
    const rendered = render(
      <NativeTranscriptTab
        workspaceId="workspace-a"
        workspaceRepoPath="/repo-a"
        target={{ ...transcriptTarget, runtimeKind: "claude" }}
        onSelectFile={() => {}}
      />,
      { wrapper },
    );

    try {
      expect(await screen.findByText("Skills may be incomplete")).toBeTruthy();
      catalogAvailable = true;
      fireEvent.click(await screen.findByRole("button", { name: "Retry" }));
      await act(async () => {
        jest.advanceTimersByTime(0);
      });

      expect(screen.queryByText("Skills may be incomplete")).toBeNull();
      expect(catalogAttempts).toBeGreaterThanOrEqual(2);
    } finally {
      rendered.unmount();
    }
  });

  const TranscriptRequestCaptureProvider = ({
    children,
    onOpen,
  }: PropsWithChildren<{
    onOpen: (request: NativeRow) => void;
  }>): ReactElement => <OpenSubagentContext value={onOpen}>{children}</OpenSubagentContext>;
  test("opens a linked subagent transcript from the visible subagent card", async () => {
    let request: NativeRow | null = null;
    const wrapper = ({ children }: PropsWithChildren): ReactElement => (
      <QueryProvider>
        <TranscriptRequestCaptureProvider
          onOpen={(nextRequest) => {
            request = nextRequest;
          }}
        >
          {children}
        </TranscriptRequestCaptureProvider>
      </QueryProvider>
    );

    const rendered = render(
      <AgentChatMessageCard
        message={buildMessage("system", "Subagent (build): read file", {
          id: "subagent-running-1",
          timestamp: "2026-02-22T10:49:37.000Z",
          meta: {
            kind: "subagent",
            partId: "part-subagent-running-1",
            correlationKey: "part:assistant-task-tool-running:subtask-b",
            status: "running",
            agent: "explorer",
            description: "Read the file at ~/maxsky5.omp.json",
            externalSessionId: "session-child-1",
            startedAtMs: 1_000,
          },
        })}
        sessionIdentity={{
          runnerId: TEST_RUNNER_ID,
          externalSessionId: "parent",
          runtimeKind: "opencode",
          workingDirectory: "/repo-a",
        }}
        runtimePresentation={{
          runtimeKind: "opencode",
          presentToolCall: presentRegularToolCall,
          supportedApprovalReplyOutcomes: null,
          supportsRunningCommandOutput: false,
        }}
        subagentPendingApprovalCount={1}
        subagentPendingQuestionCount={1}
      />,
      { wrapper },
    );

    expect(screen.getByText("Waiting for input")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "View subagent session" }));

    expect(request).toMatchObject({
      target: {
        externalSessionId: "session-child-1",
        runtimeKind: "opencode",
        workingDirectory: "/repo-a",
      },
      title: "Read the file at ~/maxsky5.omp.json",
    });
    rendered.unmount();
  });

  test("opens a linked subagent transcript from a Planner thread with its runtime kind", async () => {
    let request: NativeRow | null = null;
    const plannerSession = buildSession({
      sessionAssociation: {
        kind: "workflow",
        workspaceId: "workspace-1",
        taskId: "task-1",
        role: "planner",
      },
      runtimeKind: "opencode",
      workingDirectory: "/repo-a",
      messages: [
        buildMessage("system", "Subagent (explorer): read file", {
          id: "subagent-planner-running-1",
          timestamp: "2026-02-22T10:49:37.000Z",
          meta: {
            kind: "subagent",
            partId: "part-subagent-planner-running-1",
            correlationKey: "part:assistant-task-tool-running:subtask-planner",
            status: "running",
            agent: "explorer",
            description: "Read omp.json file",
            externalSessionId: "session-child-planner-1",
            startedAtMs: 1_000,
          },
        }),
      ],
    });
    const plannerTranscriptTarget = toAgentStudioTranscriptTarget({
      identity: plannerSession,
      workspaceId: "workspace-1",
      taskId: "task-1",
      role: "planner",
    });

    const wrapper = ({ children }: PropsWithChildren): ReactElement => (
      <QueryProvider>
        <TranscriptRequestCaptureProvider
          onOpen={(nextRequest) => {
            request = nextRequest;
          }}
        >
          <AgentChatSettingsProvider value={createChatSettingsFixture()}>
            {children}
          </AgentChatSettingsProvider>
        </TranscriptRequestCaptureProvider>
      </QueryProvider>
    );

    const rendered = render(
      <AgentChatThread
        model={createThreadModel({
          transcript: {
            kind: "session",
            session: plannerSession,
            target: plannerTranscriptTarget,
            workspaceId: "workspace-a",
            displayedSessionKey: agentSessionIdentityKey(plannerSession),
            shouldResetWindow: false,
            notice: null,
          },
        })}
      />,
      { wrapper },
    );

    fireEvent.click(screen.getByRole("button", { name: "View subagent session" }));

    expect(request).toMatchObject({
      target: {
        externalSessionId: "session-child-planner-1",
        runtimeKind: "opencode",
        workingDirectory: "/repo-a",
        sessionScope: {
          kind: "workflow",
          workspaceId: "workspace-1",
          taskId: "task-1",
          role: "planner",
        },
      },
      title: "Read omp.json file",
    });
    rendered.unmount();
  });
});
