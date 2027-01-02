import { catalogModel } from "@openducktor/frontend-core/test-support/shared-test-fixtures";
import { ChildSurfaceContext } from "@/features/session-panels/session-child-tabs";
import { sideChatEntry } from "@/features/session-panels/session-panel-layout";
import { SessionChildView } from "@/features/session-panels/session-child-view";
import { sideChatRow } from "@openducktor/frontend-core/sessions/side-chat-model";
import { MemoryRouter } from "react-router";
import { toast } from "sonner";
import {
  type AgentModelCatalog,
  type AgentModelSelection,
  classifySystemSlashCommandInvocation,
  type LoadAgentSessionHistoryInput,
} from "@openducktor/core";
import { expect, mock, spyOn, test } from "bun:test";
import {
  TEST_RUNNER_ID,
  testRunnersList,
  testWorkspaceRecordCheckouts,
} from "@openducktor/frontend-core/test-support/runner-fixture";
import { runnerQueryKeys } from "@openducktor/frontend-core/queries/runners";
import {
  DEFAULT_CHAT_SETTINGS,
  CLAUDE_RUNTIME_DESCRIPTOR,
  CODEX_RUNTIME_DESCRIPTOR,
  OPENCODE_RUNTIME_DESCRIPTOR,
  type WorkspaceSession,
} from "@openducktor/contracts";
import { act, type ComponentProps, type ReactElement, type ReactNode, useState } from "react";
import { fireEvent, render, renderHook, waitFor, within } from "@testing-library/react";
import { useIsFetching } from "@tanstack/react-query";
import * as messageContent from "@/components/features/agents/agent-chat/agent-chat-message-card-content";
import {
  buildMessage,
  createToolMeta,
} from "@openducktor/frontend-core/test-support/agent-chat-transcript-fixtures";
import * as modelPickerModel from "@openducktor/frontend-core/sessions/model-selection/model-picker-model";
import { QueryProvider } from "@/test-utils/query-provider";
import type { HostClient } from "@openducktor/host-client";
import type { AttachmentStager } from "@openducktor/frontend-core/platform/device-file";
import { createBrowserAttachmentStager } from "@/lib/local-attachment-files";
import {
  createTestClientConnection,
  type TestClientConnectionOptions,
} from "@openducktor/frontend-core/test-support/test-client-connection";
import { createAgentMessageQueuesStore } from "@openducktor/frontend-core/sessions/agent-message-queues-store";
import { createAgentSessionsStore } from "@openducktor/frontend-core/sessions/agent-sessions-store";
import { toInlineCommentDraftStorageKey } from "@openducktor/frontend-core/drafts/inline-comment-draft-storage";
import { toInlineCommentDraftOwnerKey } from "@openducktor/frontend-core/drafts/inline-comment-draft-store";
import { browserAnnotationStoreOf } from "@/features/browser-annotations/browser-annotation-store";
import { buildCapture } from "@/features/browser-annotations/browser-annotation-test-support";
import {
  appendSessionMessage,
  createSessionMessagesState,
} from "@openducktor/frontend-core/sessions/agent-orchestrator/support/messages";
import { loadSessionHistoryIntoStore } from "@openducktor/frontend-core/sessions/agent-orchestrator/history/session-history-loader";
import { createSessionHistoryReadGeneration } from "@openducktor/frontend-core/sessions/agent-orchestrator/history/session-history-read-generation";
import {
  RuntimeDefinitionsContext,
  ActiveWorkspaceContext,
} from "@openducktor/frontend-core/app-state/app-state-contexts";
import {
  AgentMessageQueuesContext,
  AgentOperationsContext,
  AgentSessionHistoryLoadContext,
  AgentSessionReadModelStateContext,
  AgentSessionsContext,
  HostRuntimeStatusContext,
} from "@openducktor/frontend-core/sessions/session-contexts";
import {
  createSessionSend,
  createAgentMessageSendReceipt,
} from "@openducktor/frontend-core/test-support/agent-message-send-fixture";
import {
  type AgentSessionFixtureOverrides,
  createAgentSessionFixture,
  createHostRuntimeStatusContextValue,
  createHostRuntimeStatusFixture,
  createSettingsSnapshotFixture,
} from "@/test-utils/shared-test-fixtures";
import type {
  ActiveWorkspace,
  AgentOperationsContextValue,
  AgentSessionReadModelStateContextValue,
} from "@/types/state-slices";
import type { AgentSessionState } from "@openducktor/frontend-core/types/agent-orchestrator";
import { workspaceSessionRecord } from "@openducktor/frontend-core/test-support/workspace-session-fixtures";
import { createRuntimeDefinitionsContextValue } from "@openducktor/frontend-core/test-support/runtime-hook-harness";
import { WorkspaceSessionChat } from "./workspace-session-chat";
import { WorkspaceSessionChatPane } from "./workspace-session-chat-pane";
import type { HostRuntimeStatusContextValue } from "@openducktor/frontend-core/types/session-slices";
import { SessionViewContext } from "@openducktor/frontend-core/sessions/navigation/session-view-context";
import {
  buildApprovalRequest,
  buildQuestionRequest,
} from "@openducktor/frontend-core/test-support/agent-chat-transcript-fixtures";
import { createWorkspaceSessionChatDraftPersistence } from "@openducktor/frontend-core/sessions/composer/workspace-session-chat-draft";
import {
  createComposerAttachment,
  createSkillReferenceSegment,
  createTextSegment,
} from "@openducktor/frontend-core/drafts/agent-chat-composer-draft";
import { typeIntoComposer } from "@/components/features/agents/agent-chat/composer-editor/composer-editor.test-support";
import { createAgentOperationsFixture } from "@openducktor/frontend-core/test-support/agent-operations-fixture";
import { useWorkspaceSessionChatActions } from "./use-workspace-session-chat-actions";
import { useAgentMessageSendPolicy } from "@openducktor/frontend-core/sessions/send/use-agent-message-send-policy";
import { useAgentChatSendForTarget } from "@openducktor/frontend-core/test-support/agent-chat-send-fixture";
import { useWorkspaceSessionModelPicker } from "./use-workspace-session-model-picker";
import { createStartupLiveSourceFake } from "@openducktor/frontend-core/test-support/startup-live-source-fake";
import {
  adoptStartupPreparedHandoff,
  observeStartupPreparation,
} from "@openducktor/frontend-core/sessions/startup/startup-prepared-handoff";
import { settingsSnapshotQueryOptions } from "@openducktor/frontend-core/queries/workspace";
import { toAgentSessionIdentity } from "@openducktor/frontend-core/lib/agent-session-identity";
import { runtimeCatalogQueryKeys } from "@openducktor/frontend-core/queries/runtime-catalog";
import { agentSessionTodosQueryKeys } from "@openducktor/frontend-core/queries/agent-session-todos";
import { setupTestingLibraryFakeTimers } from "@openducktor/frontend-core/test-support/testing-library-fake-timers";

setupTestingLibraryFakeTimers();

function preparedChatClient(entry: WorkspaceSession, session: AgentSessionState) {
  return {
    workspaceGetSettingsSnapshot: async () => createSettingsSnapshotFixture(),
    workspaceSessionStart: async () => ({
      session: { ...entry, externalSessionId: session.externalSessionId },
      runtimeSession: {
        externalSessionId: session.externalSessionId,
        runnerId: TEST_RUNNER_ID,
        runtimeKind: session.runtimeKind,
        workingDirectory: session.workingDirectory,
        startedAt: session.startedAt,
        status: session.status,
      },
    }),
  };
}

function QueryStatus() {
  const pending = useIsFetching();
  return (
    <output aria-label="Pending queries" hidden>
      {pending}
    </output>
  );
}

/** The chat with the props that no test changes. */
function TestChat({
  isActive = true,
  ...props
}: Pick<ComponentProps<typeof WorkspaceSessionChat>, "workspace" | "record"> & {
  isActive?: boolean;
}): ReactElement {
  return (
    <WorkspaceSessionChat
      {...props}
      isActive={isActive}
      chatSettings={DEFAULT_CHAT_SETTINGS}
      reusablePrompts={[]}
      onToolRefresh={() => {}}
      isMounted={() => true}
    />
  );
}

/** A saved chat in the folder of the test workspace, without a title. */
const chatRecord = (id: string, overrides: Partial<WorkspaceSession> = {}): WorkspaceSession =>
  workspaceSessionRecord(id, {
    runtimeKind: "opencode",
    executionTarget: { kind: "local_repo_root", workingDirectory: "/repo" },
    generatedTitle: null,
    ...overrides,
  });

test.each(["local_repo_root", "local_worktree"] as const)(
  "keeps the pending items for a typed /goal, then sends them, from a prepared %s chat",
  async (kind) => {
    const workspace = {
      workspaceId: `comment-chat-${kind}`,
      workspaceName: "Test",
      checkouts: testWorkspaceRecordCheckouts("/repo"),
    };
    const executionTarget: WorkspaceSession["executionTarget"] =
      kind === "local_repo_root"
        ? { kind, workingDirectory: "/repo" }
        : {
            kind,
            workingDirectory: "/repo/worktrees/comments",
            branchName: "comments",
            worktreeState: "present",
          };
    const entry = chatRecord("comments", { runtimeProfileId: "work", executionTarget });
    const session = createAgentSessionFixture({
      runtimeKind: entry.runtimeKind,
      externalSessionId: "native-comments",
      workingDirectory: executionTarget.workingDirectory,
      sessionAssociation: { kind: "repository", workspaceId: "A" },
      historyLoadState: "loaded",
      status: "idle",
    });
    const store = createAgentSessionsStore(workspace.workspaceId);
    store.replaceSession(session);
    const sends: Parameters<AgentOperationsContextValue["sendAgentMessage"]>[] = [];
    const ownerKey = toInlineCommentDraftStorageKey({
      workspaceId: workspace.workspaceId,
      workspaceSessionId: entry.id,
    });
    const annotationOwner = {
      kind: "workspace_session" as const,
      workspaceId: workspace.workspaceId,
      sessionId: entry.id,
    };
    const annotationKey = toInlineCommentDraftOwnerKey(annotationOwner);
    if (!annotationKey) throw new Error("Expected an annotation owner key");
    const [element] = buildCapture().elements;
    if (!element) throw new Error("Expected an element fixture");
    const { Harness, connection } = createWorkspaceChatHarness({
      workspace,
      entry,
      session,
      store,
      client: preparedChatClient(entry, session),
      sendAgentMessage: async (identity, parts) => {
        sends.push([identity, parts]);
        return createAgentMessageSendReceipt(identity);
      },
      // Only the profile of the session has goals.
      runtimeStatus: createHostRuntimeStatusContextValue({
        statusByKind: { opencode: createHostRuntimeStatusFixture({ version: "2.0.24" }) },
        profilesById: {
          work: {
            id: "work",
            runtimeKind: "opencode",
            name: "Work",
            removed: false,
            revision: 1,
            status: createHostRuntimeStatusFixture({ version: "2.2.1" }),
          },
        },
      }),
    });
    browserAnnotationStoreOf(connection)
      .getState()
      .addAnnotation(annotationKey, {
        capture: buildCapture({
          elements: [
            {
              ...element,
              source: {
                path: `${executionTarget.workingDirectory}/src/header.tsx`,
                line: 3,
                column: null,
              },
            },
          ],
        }),
        comment: "Annotate the header",
        includeScreenshot: false,
      });
    const inlineComments = connection.drafts.inlineComments;
    for (const diffScope of ["uncommitted", "target"] as const) {
      inlineComments.getState().addDraft(ownerKey, {
        filePath: "draft.ts",
        diffScope,
        side: "new",
        startLine: 1,
        endLine: 1,
        text: `Review ${diffScope}`,
        codeContext: [{ lineNumber: 1, text: "const draft = true;", isSelected: true }],
        language: "ts",
      });
    }
    const view = await act(async () => render(<Harness />));
    try {
      const send = view.getByRole("button", { name: "Send message" });
      expect(send.hasAttribute("disabled")).toBe(false);
      typeIntoComposer(view.container, "/goal finish the tests");
      await act(async () => {
        fireEvent.click(send);
      });
      expect(classifySystemSlashCommandInvocation(sends.shift()?.[1] ?? [])).toEqual({
        kind: "goal",
        command: { kind: "set", objective: "finish the tests" },
      });
      expect(inlineComments.getState().getDraftCount(ownerKey)).toBe(2);
      expect(
        browserAnnotationStoreOf(connection).getState().getPendingAnnotations(annotationKey),
      ).toHaveLength(1);

      await act(async () => {
        fireEvent.click(send);
      });
      expect(sends).toHaveLength(1);
      const [sentPart] = sends[0]?.[1] ?? [];
      const sentText = sentPart?.kind === "text" ? sentPart.text : "";
      expect(sentText).toContain("<browser_annotations>");
      expect(sentText).toContain('1. "Annotate the header"');
      expect(sentText).toContain("source: src/header.tsx:3");
      expect(sends[0]?.[1]).toEqual([
        { kind: "text", text: expect.stringContaining("Review uncommitted") },
      ]);
      expect(sends[0]?.[1][0]).toMatchObject({ text: expect.stringContaining("Review target") });
      expect(inlineComments.getState().getDraftCount(ownerKey)).toBe(0);
      expect(
        browserAnnotationStoreOf(connection).getState().getPendingAnnotations(annotationKey),
      ).toEqual([]);
    } finally {
      view.unmount();
    }
  },
  5000,
);

type WorkspaceChatFault = "retry" | "record-failure" | "observation-failure";

const createWorkspaceChatHarness = ({
  workspace,
  entry,
  session,
  store,
  fault,
  client,
  stageAttachment,
  runtimeStatus = createHostRuntimeStatusContextValue(),
  sendAgentMessage = async () => {
    throw new Error("Unexpected message send");
  },
}: {
  workspace: ActiveWorkspace;
  entry: WorkspaceSession;
  session: AgentSessionState;
  store: ReturnType<typeof createAgentSessionsStore>;
  fault?: WorkspaceChatFault | undefined;
  client?: Partial<HostClient>;
  stageAttachment?: AttachmentStager | undefined;
  runtimeStatus?: HostRuntimeStatusContextValue;
  sendAgentMessage?: AgentOperationsContextValue["sendAgentMessage"];
}) => {
  const connectionOptions: TestClientConnectionOptions = {
    client: {
      ...preparedChatClient(entry, session),
      ...client,
    },
  };
  if (stageAttachment) connectionOptions.stageAttachment = stageAttachment;
  const connection = createTestClientConnection(connectionOptions);
  const operations = createAgentOperationsFixture({
    readSessionTodos: async () => [],
    loadAgentSessionHistory: async () => session,
    loadAgentSessionContext: async () => {},
    sendAgentMessage,
  });
  const definitions = createRuntimeDefinitionsContextValue({
    runtimeDefinitions: [OPENCODE_RUNTIME_DESCRIPTOR],
    availableRuntimeDefinitions: [OPENCODE_RUNTIME_DESCRIPTOR],
    loadRepoRuntimeCatalog: async () => ({
      models: {
        status: "available",
        catalog: { models: [], defaultModelsByProvider: {} },
      },
    }),
  });
  const counters = { baselineLoads: 0, revalidations: 0 };
  const messageQueues = createAgentMessageQueuesStore();
  let completeObservation = (): void => {};
  let failObservation = (): void => {};
  let observationRetries = 0;

  function Harness({ children }: { children?: ReactNode }): ReactElement {
    const [phase, setPhase] = useState<"fault" | "loading" | "ready">(fault ? "fault" : "ready");
    completeObservation = () => setPhase("ready");
    failObservation = () => setPhase("fault");
    const readModel: AgentSessionReadModelStateContextValue = {
      workspaceSessionRecordsError:
        fault === "record-failure" && phase !== "ready" ? "Chat records failed" : null,
      sessionReadModelLoadState:
        fault === "observation-failure" && phase === "fault"
          ? {
              kind: "failed",
              workspaceId: workspace.workspaceId,
              source: "live-stream",
              message: "Observation failed",
            }
          : {
              kind: phase === "loading" ? "loading" : "ready",
              workspaceId: workspace.workspaceId,
            },
      getSessionFault: () =>
        phase === "fault" && fault === "retry"
          ? { source: "workspace-target", message: "Runtime directory mismatch" }
          : null,
      reloadSessionReadModel: () => {
        observationRetries += 1;
        setPhase("loading");
      },
    };
    return (
      <QueryProvider connection={connection}>
        <MemoryRouter>
          <QueryStatus />
          <RuntimeDefinitionsContext value={definitions}>
            <HostRuntimeStatusContext value={runtimeStatus}>
              <AgentOperationsContext value={operations}>
                <AgentSessionHistoryLoadContext
                  value={{
                    loadAgentSessionHistory: async () => {
                      if (store.getSessionSnapshot(session)?.historyLoadState === "stale")
                        counters.revalidations += 1;
                      else counters.baselineLoads += 1;
                      return session;
                    },
                  }}
                >
                  <AgentSessionReadModelStateContext value={readModel}>
                    <AgentSessionsContext value={store}>
                      <AgentMessageQueuesContext value={messageQueues}>
                        {children ?? <TestChat workspace={workspace} record={entry} />}
                      </AgentMessageQueuesContext>
                    </AgentSessionsContext>
                  </AgentSessionReadModelStateContext>
                </AgentSessionHistoryLoadContext>
              </AgentOperationsContext>
            </HostRuntimeStatusContext>
          </RuntimeDefinitionsContext>
        </MemoryRouter>
      </QueryProvider>
    );
  }

  return {
    Harness,
    connection,
    operations,
    definitions,
    counters,
    observationRetries: () => observationRetries,
    completeObservation: () => completeObservation(),
    failObservation: () => failObservation(),
  };
};

const createPresentationScenario = (
  runtimeKind: WorkspaceSession["runtimeKind"] = "opencode",
  messages: AgentSessionState["messages"]["items"] = [],
  {
    fault,
    client = {},
    session: sessionOverrides = {},
    stageAttachment,
  }: {
    fault?: WorkspaceChatFault | undefined;
    client?: Partial<HostClient>;
    session?: AgentSessionFixtureOverrides;
    stageAttachment?: AttachmentStager | undefined;
  } = {},
) => {
  const workspace = {
    workspaceId: "A",
    workspaceName: "Test",
    checkouts: testWorkspaceRecordCheckouts("/repo"),
  };
  const entry = chatRecord("presentation-session", { runtimeKind });
  const session = createAgentSessionFixture({
    runtimeKind,
    externalSessionId: entry.externalSessionId!,
    workingDirectory: "/repo",
    sessionAssociation: { kind: "repository", workspaceId: "A" },
    historyLoadState: "loaded",
    livePresence: "present",
    status: "idle",
    messages: [...messages],
    pendingApprovals: [],
    pendingQuestions: [],
    ...sessionOverrides,
  });
  const store = createAgentSessionsStore(workspace.workspaceId);
  store.replaceSession(session);
  return {
    workspace,
    entry,
    session,
    store,
    ...createWorkspaceChatHarness({
      workspace,
      entry,
      session,
      store,
      fault,
      client,
      stageAttachment,
    }),
  };
};

test("defers tool refresh and new local images until an archiving chat becomes active again", async () => {
  const reads: string[] = [];
  const refresh = mock(() => {});
  const { Harness, workspace, entry, session, store, connection } = createPresentationScenario(
    "opencode",
    [],
    {
      client: {
        localImageRead: async ({ path }) => {
          reads.push(path);
          return { mediaType: "image/png", bytesBase64: "AAAA" };
        },
      },
    },
  );
  connection.queryClient.setQueryData(runnerQueryKeys.list, testRunnersList());
  const chat = (isActive: boolean) => (
    <Harness>
      <WorkspaceSessionChat
        workspace={workspace}
        record={entry}
        isActive={isActive}
        chatSettings={DEFAULT_CHAT_SETTINGS}
        reusablePrompts={[]}
        onToolRefresh={refresh}
        isMounted={() => true}
      />
    </Harness>
  );
  const view = render(chat(true));
  try {
    view.rerender(chat(false));
    const messages = createSessionMessagesState(session.externalSessionId, [
      buildMessage("tool", "", {
        id: "edit",
        meta: createToolMeta({ tool: "apply_patch", toolType: "file_edit" }),
      }),
      buildMessage("tool", "", {
        id: "read",
        meta: createToolMeta({
          callId: "read",
          partId: "read",
          tool: "read",
          toolType: "read",
          input: { file_path: "/repo/tool.png" },
        }),
      }),
      buildMessage("assistant", "![Screenshot](/repo/new.png)"),
    ]);
    await act(async () => store.replaceSession({ ...session, messages }));
    expect(reads).toEqual([]);
    expect(refresh).not.toHaveBeenCalled();
    view.rerender(chat(true));
    await waitFor(() => expect(reads.toSorted()).toEqual(["/repo/new.png", "/repo/tool.png"]));
    expect(refresh).toHaveBeenCalledTimes(1);
  } finally {
    view.unmount();
  }
});

test("keeps Stop available after an unconfirmed termination", async () => {
  const { Harness, session, store, operations } = createPresentationScenario("claude");
  const runningSession = { ...session, status: "running" as const, foregroundTurnActive: false };
  const unavailableReason = "Claude termination is unconfirmed. Retry Stop.";
  store.replaceSession(runningSession);
  const stopAgentSession = mock(async () => {
    store.replaceSession({ ...runningSession, statusUnavailableReason: unavailableReason });
    throw new Error(unavailableReason);
  });
  operations.stopAgentSession = stopAgentSession;
  const view = render(<Harness />);
  try {
    const stop = view.getByRole("button", { name: "Stop session" });
    await act(async () => fireEvent.click(stop));
    expect(view.getByRole("alert").textContent).toBe(unavailableReason);
    expect(view.getByLabelText("Message composer").getAttribute("contenteditable")).toBe("false");
    const retryStop = view.getByRole("button", { name: "Stop session" });
    expect(retryStop.hasAttribute("disabled")).toBe(false);
    await act(async () => fireEvent.click(retryStop));
    expect(stopAgentSession).toHaveBeenCalledTimes(2);
  } finally {
    view.unmount();
  }
  // The full chat render waits for catalog, history, and runtime reads.
}, 5000);

test("loads scoped Claude history before preparation completes and keeps Send locked", async () => {
  const { Harness, connection, workspace, entry, session, store, definitions, operations } =
    createPresentationScenario("claude");
  definitions.runtimeDefinitions = [CLAUDE_RUNTIME_DESCRIPTOR];
  definitions.availableRuntimeDefinitions = [CLAUDE_RUNTIME_DESCRIPTOR];
  const model = { providerId: "claude", modelId: "claude-haiku-5-5", variant: "low" };
  entry.selectedModel = { ...model, runtimeKind: "claude" };
  // A chat that took a message. The test below covers a chat without one.
  entry.updatedAt = entry.createdAt + 1;
  const coldSession = {
    ...session,
    historyLoadState: "not_requested" as const,
    selectedModel: model,
    livePresence: "unobserved" as const,
  };
  store.replaceSession(coldSession);
  const loadCatalog = mock<typeof definitions.loadRepoRuntimeCatalog>(async () => ({
    models: {
      status: "available",
      catalog: {
        models: [
          catalogModel("claude", "Claude", "claude-haiku-5-5", "Haiku 5.5", { variants: ["low"] }),
        ],
        defaultModelsByProvider: {},
      },
    },
  }));
  definitions.loadRepoRuntimeCatalog = loadCatalog;
  const preparation = Promise.withResolvers<void>();
  const start = mock(async () => {
    await preparation.promise;
    return preparedChatClient(entry, coldSession).workspaceSessionStart();
  });
  connection.host.client.workspaceSessionStart = start;
  const readHistory = mock(async (_input: LoadAgentSessionHistoryInput) => [
    {
      messageId: "stored-reply",
      role: "assistant" as const,
      timestamp: "2026-10-21T18:21:27.097Z",
      text: "Stored Claude reply",
      parts: [],
    },
  ]);
  const context = spyOn(operations, "loadAgentSessionContext");
  const historyReadGeneration = createSessionHistoryReadGeneration();
  const chat = (visible: boolean, archiving = false) => (
    <Harness>
      <AgentSessionHistoryLoadContext
        value={{
          loadAgentSessionHistory: (identity) =>
            loadSessionHistoryIntoStore({
              workspaceId: workspace.workspaceId,
              identity,
              adapter: {
                loadSessionHistory: readHistory,
                loadSessionHistoryPage: async () => {
                  throw new Error("Unexpected history page read");
                },
              },
              readSessionSnapshot: store.getSessionSnapshot,
              updateSession: store.updateSession,
              historyReadGeneration,
              isStaleRepoOperation: () => false,
            }),
        }}
      >
        <SessionViewContext value={{ id: entry.id, isActive: visible }}>
          <TestChat isActive={visible && !archiving} workspace={workspace} record={entry} />
        </SessionViewContext>
      </AgentSessionHistoryLoadContext>
    </Harness>
  );
  const view = render(chat(false));
  try {
    await waitFor(() => expect(view.getByLabelText("Pending queries").textContent).toBe("0"));
    expect(start).not.toHaveBeenCalled();
    expect(readHistory).not.toHaveBeenCalled();
    view.rerender(chat(true, true));
    await act(async () => {});
    expect(loadCatalog).not.toHaveBeenCalled();
    expect(start).not.toHaveBeenCalled();
    expect(context).not.toHaveBeenCalled();
    view.rerender(chat(true));
    await waitFor(() => expect(start).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(loadCatalog).toHaveBeenCalled());
    await waitFor(() => expect(readHistory).toHaveBeenCalledTimes(1));
    expect(readHistory.mock.calls[0]?.[0]).toMatchObject({
      runnerId: TEST_RUNNER_ID,
      workspaceId: workspace.workspaceId,
      runtimeKind: "claude",
      workingDirectory: coldSession.workingDirectory,
      externalSessionId: coldSession.externalSessionId,
      sessionScope: { kind: "repository", workspaceId: "A" },
      runtimePolicy: { kind: "claude" },
    });
    await view.findByText("Stored Claude reply");
    typeIntoComposer(view.container, "Draft while preparation waits");
    const send = view.getByRole("button", { name: "Send message" });
    expect(send.hasAttribute("disabled")).toBe(true);
    expect(context).not.toHaveBeenCalled();
    await act(async () => preparation.resolve());
    await waitFor(() => expect(send.hasAttribute("disabled")).toBe(false));
    expect(view.getByText("Stored Claude reply")).toBeTruthy();
    expect(readHistory).toHaveBeenCalledTimes(1);
  } finally {
    await act(async () => preparation.resolve());
    view.unmount();
    context.mockRestore();
  }
});

test("a chat without a message reads its history, context, and todos only after its start", async () => {
  const { Harness, connection, workspace, entry, session, store, definitions, operations } =
    createPresentationScenario("claude");
  definitions.runtimeDefinitions = [CLAUDE_RUNTIME_DESCRIPTOR];
  definitions.availableRuntimeDefinitions = [CLAUDE_RUNTIME_DESCRIPTOR];
  const coldSession = {
    ...session,
    historyLoadState: "not_requested" as const,
    contextUsage: null,
    livePresence: "unobserved" as const,
  };
  store.replaceSession(coldSession);
  const started = Promise.withResolvers<void>();
  const start = mock(async () => {
    await started.promise;
    return preparedChatClient(entry, coldSession).workspaceSessionStart();
  });
  connection.host.client.workspaceSessionStart = start;
  const loadAgentSessionHistory = mock(async () => null);
  const reads = [
    loadAgentSessionHistory,
    spyOn(operations, "loadAgentSessionContext"),
    spyOn(operations, "readSessionTodos"),
  ];
  const view = render(
    <Harness>
      <AgentSessionHistoryLoadContext value={{ loadAgentSessionHistory }}>
        <SessionViewContext value={{ id: entry.id, isActive: true }}>
          <TestChat isActive workspace={workspace} record={entry} />
        </SessionViewContext>
      </AgentSessionHistoryLoadContext>
    </Harness>,
  );
  try {
    await waitFor(() => expect(start).toHaveBeenCalledTimes(1));
    for (const read of reads) expect(read).not.toHaveBeenCalled();
    await act(async () => started.resolve());
    await waitFor(() => {
      for (const read of reads) expect(read).toHaveBeenCalled();
    });
  } finally {
    await act(async () => started.resolve());
    view.unmount();
  }
});

test.each([OPENCODE_RUNTIME_DESCRIPTOR, CLAUDE_RUNTIME_DESCRIPTOR, CODEX_RUNTIME_DESCRIPTOR])(
  "keeps the $kind composer and session settings stable while a selected session prepares",
  async (descriptor) => {
    const { Harness, connection, workspace, entry, session, store, definitions } =
      createPresentationScenario(descriptor.kind);
    definitions.runtimeDefinitions = [descriptor];
    definitions.availableRuntimeDefinitions = [descriptor];
    const selections: NonNullable<WorkspaceSession["selectedModel"]>[] = [
      { runtimeKind: descriptor.kind, providerId: "provider", modelId: "first", variant: "low" },
      {
        runtimeKind: descriptor.kind,
        providerId: "provider",
        modelId: "second",
        variant: "high",
        speed: "fast",
      },
    ];
    entry.selectedModel = selections[0]!;
    session.contextUsage = { totalTokens: 10_000, contextWindow: 100_000 };
    store.replaceSession(session);
    const second = {
      ...entry,
      id: "second-session",
      externalSessionId: "second-native",
      selectedModel: selections[1]!,
    };
    store.replaceSession({
      ...session,
      externalSessionId: second.externalSessionId,
      messages: createSessionMessagesState(second.externalSessionId),
      selectedModel: selections[1]!,
      contextUsage: { totalTokens: 20_000, contextWindow: 100_000 },
    });
    definitions.loadRepoRuntimeCatalog = async () => ({
      models: {
        status: "available",
        catalog: {
          models: ["first", "second"].map((modelId) =>
            catalogModel("provider", "Provider", modelId, modelId, {
              variants: ["low", "high"],
              speedLevels: [{ id: "fast", label: "Fast" }],
            }),
          ),
          defaultModelsByProvider: {},
        },
      },
    });
    const start = mock<ReturnType<typeof preparedChatClient>["workspaceSessionStart"]>(
      () => new Promise(() => {}),
    );
    connection.host.client.workspaceSessionStart = start;
    const chat = (record: WorkspaceSession) => (
      <Harness>
        <TestChat workspace={workspace} record={record} />
      </Harness>
    );
    const view = render(chat(entry));
    try {
      const triggerNameFor = (modelId: string, effort: string, speed: string): string =>
        descriptor.kind === "opencode"
          ? `Select model, ${descriptor.label}, ${modelId}, Effort ${effort}`
          : `Select model, ${descriptor.label}, ${modelId}, Effort ${effort}, Speed ${speed}`;
      await view.findByRole("button", { name: triggerNameFor("first", "low", "Standard") });
      await waitFor(() => expect(view.getByLabelText("Pending queries").textContent).toBe("0"));
      const editor = view.getByRole("combobox", { name: "Message composer" });
      const card = editor.closest(".rounded-xl");
      const cardClass = card?.className;
      for (const [record, effort, speed, context] of [
        [second, "high", "Fast", "20.0% used, 20K tokens"],
        [entry, "low", "Standard", "10.0% used, 10K tokens"],
      ] as const) {
        view.rerender(chat(record));
        expect(view.getByRole("combobox", { name: "Message composer" })).toBe(editor);
        expect(editor.getAttribute("aria-disabled")).toBe("false");
        expect(editor.getAttribute("contenteditable")).toBe("true");
        expect(card?.className).toBe(cardClass);
        expect(view.queryByText("Preparing the session...") === null).toBe(true);
        const trigger = view.getByRole("button", {
          name: triggerNameFor(record.selectedModel!.modelId, effort, speed),
        });
        expect(trigger.getAttribute("aria-disabled")).toBe("false");
        expect(
          view
            .getByRole("button", { name: `Session context: ${context}` })
            .hasAttribute("disabled"),
        ).toBe(false);
        typeIntoComposer(view.container, `Draft for ${record.id}`);
        expect(view.getByRole("button", { name: "Send message" }).hasAttribute("disabled")).toBe(
          true,
        );
      }
      expect(start).toHaveBeenCalledTimes(3);
    } finally {
      view.unmount();
    }
  },
);

test.each(["model", "effort", "profile"] as const)(
  "keeps the workspace draft editor, Send, Resume, and settings active while saving %s",
  async (control) => {
    const descriptor =
      control === "profile" ? OPENCODE_RUNTIME_DESCRIPTOR : CLAUDE_RUNTIME_DESCRIPTOR;
    const modelIds: readonly [string, string] =
      descriptor.kind === "claude" ? ["sonnet", "opus"] : ["gpt-5", "gpt-6"];
    const [initialModel, nextModel] = modelIds;
    const providerId = descriptor.kind === "claude" ? "anthropic" : "openai";
    const initialTriggerName =
      control === "profile"
        ? `Select model, ${descriptor.label}, build, ${initialModel}, Effort low`
        : `Select model, ${descriptor.label}, ${initialModel}, Effort low`;
    const { Harness, workspace, entry, session, store, operations, definitions } =
      createPresentationScenario(descriptor.kind, [
        buildMessage("user", "Continue the interrupted turn", { id: "interrupted-user" }),
      ]);
    definitions.runtimeDefinitions = [descriptor];
    definitions.availableRuntimeDefinitions = [descriptor];
    entry.selectedModel = {
      runtimeKind: descriptor.kind,
      providerId,
      modelId: initialModel,
      variant: "low",
    };
    if (control === "profile") entry.selectedModel.profileId = "build";
    definitions.loadRepoRuntimeCatalog = async () => ({
      models: {
        status: "available",
        catalog: {
          models: modelIds.map((modelId) =>
            catalogModel(
              providerId,
              descriptor.kind === "claude" ? "Anthropic" : "OpenAI",
              modelId,
              modelId,
              { variants: ["low", "high"] },
            ),
          ),
          profiles:
            control === "profile"
              ? [
                  { name: "build", mode: "primary" },
                  { name: "review", mode: "primary" },
                ]
              : [],
          defaultModelsByProvider: {},
        },
      },
    });
    const save = Promise.withResolvers<void>();
    let updateRecord = (_record: WorkspaceSession): void => {};
    const updateModel = mock<AgentOperationsContextValue["updateAgentSessionModel"]>(
      async (_identity, selection) => {
        // The session store shows the change at once, as the orchestrator does.
        store.updateSession(session, (current) => ({ ...current, selectedModel: selection }));
        await save.promise;
        updateRecord({
          ...entry,
          selectedModel: selection ? { ...selection, runtimeKind: entry.runtimeKind } : null,
        });
      },
    );
    operations.updateAgentSessionModel = updateModel;
    const resumeTurn = mock<AgentOperationsContextValue["continueInterruptedTurn"]>(async () => {});
    operations.continueInterruptedTurn = resumeTurn;
    function Chat() {
      const [record, setRecord] = useState(entry);
      updateRecord = setRecord;
      return <TestChat workspace={workspace} record={record} />;
    }
    const view = await act(async () =>
      render(
        <Harness>
          <Chat />
        </Harness>,
      ),
    );
    try {
      await waitFor(() => expect(view.getByLabelText("Pending queries").textContent).toBe("0"));
      await view.findByRole("button", { name: "Send message" });
      const editor = view.getByRole("combobox", { name: "Message composer" });
      // Every runtime of this test supports Resume, OpenCode included.
      const resume = view.getByRole("button", { name: "Resume" });
      expect(resume.hasAttribute("disabled")).toBe(false);
      typeIntoComposer(view.container, "Unsent draft");
      const card = editor.closest(".rounded-xl");
      expect(card).not.toBeNull();
      const cardClass = card?.className;
      await act(async () =>
        fireEvent.click(view.getByRole("button", { name: initialTriggerName })),
      );
      if (control === "model") {
        const option = await view.findByRole("button", { name: `Select ${nextModel} model` });
        await act(async () => fireEvent.click(option));
      } else if (control === "effort") {
        const slider = await view.findByRole("slider", { name: "Effort" });
        await act(async () => fireEvent.keyDown(slider, { key: "ArrowRight" }));
      } else {
        const profileSection = await view.findByRole("region", { name: "Agent" });
        await act(async () =>
          fireEvent.click(within(profileSection).getByRole("button", { name: "Agent" })),
        );
        const reviewOption = await view.findByRole("option", { name: "review" });
        await act(async () => fireEvent.click(reviewOption));
      }
      expect(updateModel).toHaveBeenCalledTimes(1);
      expect(updateModel.mock.calls[0]?.[0]).toMatchObject({
        runtimeKind: session.runtimeKind,
        externalSessionId: session.externalSessionId,
        workingDirectory: session.workingDirectory,
      });
      // The change saves in the background, so the open popover stays open and nothing in the composer locks.
      expect(view.getByPlaceholderText("Search models...")).toBeTruthy();
      expect(editor.getAttribute("contenteditable")).toBe("true");
      expect(editor.getAttribute("aria-disabled")).toBe("false");
      expect(card?.className).toBe(cardClass);
      expect(view.getByRole("button", { name: "Send message" }).hasAttribute("disabled")).toBe(
        false,
      );
      expect(resume.isConnected).toBe(true);
      expect(resume.hasAttribute("disabled")).toBe(false);
      expect(
        view.queryByText("Wait for the current send or session change before resuming."),
      ).toBeNull();
      // Close the popover while saving: closed trigger shows the new selection immediately and stays enabled.
      await act(async () =>
        fireEvent.keyDown(view.getByPlaceholderText("Search models..."), { key: "Escape" }),
      );
      const nextTriggerBase = {
        model: `Select model, ${descriptor.label}, ${nextModel}, Effort low`,
        effort: `Select model, ${descriptor.label}, ${initialModel}, Effort high`,
        profile: `Select model, ${descriptor.label}, review, ${initialModel}, Effort low`,
      }[control];
      expect(
        view.getByRole("button", { name: nextTriggerBase }).getAttribute("aria-disabled"),
      ).toBe("false");
      typeIntoComposer(view.container, "Unsent draft edited while saving");
      await act(async () => save.resolve());
      expect(editor.isConnected).toBe(true);
      expect(editor.textContent).toContain("Unsent draft edited while saving");
      expect(card?.className).toBe(cardClass);
      expect(resume.isConnected).toBe(true);
      expect(resume.hasAttribute("disabled")).toBe(false);
      expect(view.getByRole("button", { name: "Send message" }).hasAttribute("disabled")).toBe(
        false,
      );
      expect(view.getByRole("button", { name: nextTriggerBase })).toBeTruthy();
      await act(async () => fireEvent.click(resume));
      expect(resumeTurn).toHaveBeenCalledTimes(1);
      expect(resumeTurn).toHaveBeenCalledWith({
        runnerId: TEST_RUNNER_ID,
        runtimeKind: session.runtimeKind,
        externalSessionId: session.externalSessionId,
        workingDirectory: session.workingDirectory,
      });
    } finally {
      save.resolve();
      view.unmount();
    }
  },
);

// The full chat render waits for catalog, history, and runtime reads.
test("workspace child attention follows live input for its exact session", async () => {
  const { Harness, store, session } = createPresentationScenario("opencode", [
    buildMessage("assistant", "Inspect the code", {
      id: "subagent-message",
      meta: {
        kind: "subagent",
        partId: "child-part",
        correlationKey: "child-part",
        externalSessionId: "native-child",
        agent: "Explorer",
        status: "running",
      },
    }),
  ]);
  const child = createAgentSessionFixture({
    runtimeKind: "opencode",
    externalSessionId: "native-child",
    workingDirectory: "/repo",
    sessionAssociation: { kind: "repository", workspaceId: "A" },
    liveParentExternalSessionId: "native-parent",
    status: "running",
    pendingApprovals: [],
    pendingQuestions: [],
  });
  store.replaceSession(child);
  const view = await act(async () => render(<Harness />));
  try {
    await view.findByText("Running");
    await act(async () => {
      store.replaceSession({ ...child, pendingApprovals: [buildApprovalRequest()] });
    });
    expect(view.getByText("Waiting for input")).toBeTruthy();
    await act(async () => {
      store.replaceSession({ ...child, pendingQuestions: [buildQuestionRequest()] });
    });
    expect(view.getByText("Waiting for input")).toBeTruthy();
    await act(async () => {
      store.replaceSession(child);
      store.replaceSession({
        ...child,
        runtimeKind: "claude",
        pendingApprovals: [buildApprovalRequest()],
      });
      store.replaceSession({
        ...child,
        workingDirectory: "/other",
        pendingQuestions: [buildQuestionRequest()],
      });
    });
    expect(view.getByText("Running")).toBeTruthy();
    expect(view.queryByText("Waiting for input")).toBeNull();
    await act(async () => {
      store.replaceSession({
        ...session,
        pendingQuestions: [
          buildQuestionRequest({
            source: {
              kind: "subagent",
              parentExternalSessionId: "native-parent",
              childExternalSessionId: "native-child",
            },
          }),
        ],
      });
    });
    expect(view.getByText("Waiting for input")).toBeTruthy();
  } finally {
    view.unmount();
  }
}, 5000);

// The full chat render waits for catalog, history, and runtime reads.
test("workspace Claude history renders skill chips and the runtime todo accent", async () => {
  const skill = { id: "review", name: "review", path: "review", title: "Review code" };
  const { Harness, definitions, operations } = createPresentationScenario("claude", [
    buildMessage("user", "/review", { id: "plain", meta: { kind: "user", state: "read" } }),
    buildMessage("user", "/review", {
      id: "structured",
      meta: {
        kind: "user",
        state: "read",
        parts: [
          {
            kind: "skill_mention",
            skill,
            sourceText: { value: "/review", start: 0, end: 7 },
          },
        ],
      },
    }),
  ]);
  definitions.runtimeDefinitions = [CLAUDE_RUNTIME_DESCRIPTOR];
  definitions.availableRuntimeDefinitions = [CLAUDE_RUNTIME_DESCRIPTOR];
  definitions.loadRepoRuntimeCatalog = async () => ({
    models: { status: "available", catalog: { models: [], defaultModelsByProvider: {} } },
    skills: { status: "available", catalog: { skills: [skill] } },
  });
  operations.readSessionTodos = async () => [
    { id: "todo-1", content: "Review the code", status: "pending", priority: "medium" },
  ];
  const view = render(<Harness />);
  try {
    await view.findByLabelText("Agent todo list");
    await waitFor(() => expect(view.getAllByTitle("Review code").length).toBe(2));
    const accent = view.getByLabelText("Agent todo list").firstElementChild;
    if (!(accent instanceof HTMLElement)) throw new Error("Expected the todo accent element");
    expect(accent.style.borderLeftColor).toBe("var(--odt-runtime-accent-claude)");
  } finally {
    view.unmount();
  }
}, 5000);

test("workspace Recheck disables repeat input and shows pending feedback", async () => {
  const { Harness, workspace, entry, store, session } = createPresentationScenario();
  store.replaceSession({ ...session, historyLoadState: "not_requested" });
  let finishRefresh = () => {};
  let refreshCount = 0;
  function BlockedChat() {
    const [isRefreshing, setRefreshing] = useState(false);
    const status = createHostRuntimeStatusContextValue({
      readError: "Runtime check failed",
      isRefreshing,
      refresh: async () => {
        refreshCount += 1;
        setRefreshing(true);
        await new Promise<void>((resolve) => {
          finishRefresh = resolve;
        });
        setRefreshing(false);
      },
    });
    return (
      <HostRuntimeStatusContext value={status}>
        <TestChat workspace={workspace} record={entry} />
      </HostRuntimeStatusContext>
    );
  }
  const view = render(
    <Harness>
      <BlockedChat />
    </Harness>,
  );
  try {
    const recheck = await view.findByRole("button", { name: "Recheck" });
    if (!(recheck instanceof HTMLButtonElement)) throw new Error("Expected the Recheck button");
    await act(async () => {
      fireEvent.click(recheck);
    });
    expect(recheck.disabled).toBe(true);
    expect(recheck.querySelector(".animate-spin")).not.toBeNull();
    await act(async () => {
      fireEvent.click(recheck);
    });
    expect(refreshCount).toBe(1);
    await act(async () => {
      finishRefresh();
    });
    expect(recheck.disabled).toBe(false);
    expect(recheck.querySelector(".animate-spin")).toBeNull();
  } finally {
    finishRefresh();
    view.unmount();
  }
  // The full chat render waits for the deferred runtime check and catalog reads.
}, 5000);

test("a missing workspace session retries observation, keeps failure visible, and restores its own transcript", async () => {
  const workspace = {
    workspaceId: "A",
    workspaceName: "Test",
    checkouts: testWorkspaceRecordCheckouts("/repo"),
  };
  const entry = chatRecord("missing-session");
  const session = createAgentSessionFixture({
    runtimeKind: "opencode",
    externalSessionId: entry.externalSessionId!,
    workingDirectory: "/repo",
    sessionAssociation: { kind: "repository", workspaceId: "A" },
    historyLoadState: "loaded",
    status: "idle",
    messages: [buildMessage("user", "Intended conversation", { id: "intended" })],
  });
  const unrelated = createAgentSessionFixture({
    externalSessionId: "unrelated-native",
    workingDirectory: "/repo",
    historyLoadState: "loaded",
    messages: [buildMessage("user", "Unrelated conversation", { id: "unrelated" })],
  });
  const store = createAgentSessionsStore(workspace.workspaceId);
  store.replaceSession(unrelated);
  const h = createWorkspaceChatHarness({
    workspace,
    entry,
    session,
    store,
    fault: "observation-failure",
  });
  const history = spyOn(h.operations, "loadAgentSessionHistory");
  const view = render(<h.Harness />);
  try {
    await view.findByText("Observation failed");
    fireEvent.click(view.getByRole("button", { name: "Retry" }));
    expect(h.observationRetries()).toBe(1);
    expect(history).not.toHaveBeenCalled();
    await act(async () => h.failObservation());
    expect(view.getByText("Observation failed")).toBeTruthy();
    fireEvent.click(view.getByRole("button", { name: "Retry" }));
    expect(h.observationRetries()).toBe(2);
    await act(async () => {
      store.replaceSession(session);
      h.completeObservation();
    });
    await view.findByText("Intended conversation");
    expect(view.queryByText("Unrelated conversation")).toBeNull();
    expect(store.getSessionSnapshot(unrelated)).toBe(unrelated);
  } finally {
    view.unmount();
    history.mockRestore();
  }
});

test("returning to a retained chat expands requests without clearing drafts, while a preview keeps collapse choices", async () => {
  const { Harness, workspace, entry } = createPresentationScenario("opencode", [], {
    session: {
      pendingQuestions: [
        buildQuestionRequest({
          questions: [{ header: "Draft", question: "Enter an answer", options: [] }],
        }),
      ],
      pendingApprovals: [buildApprovalRequest()],
    },
  });
  const other = { ...entry, id: "session-2", externalSessionId: null };
  const onToolRefresh = () => {};
  const onSelectFile = () => {};
  const content = (record: WorkspaceSession, preview = false) => (
    <Harness>
      <div style={{ visibility: preview ? "hidden" : undefined }} inert={preview}>
        {[entry, other].map((pane) => (
          <SessionViewContext
            key={pane.id}
            value={{ id: pane.id, isActive: pane.id === record.id }}
          >
            <WorkspaceSessionChatPane
              workspace={workspace}
              record={pane}
              isActive={pane.id === record.id}
              workingDirectory="/repo"
              branchKey="main"
              onToolRefresh={onToolRefresh}
              onSelectFile={onSelectFile}
            />
          </SessionViewContext>
        ))}
      </div>
    </Harness>
  );
  const view = await act(async () => render(content(entry)));
  try {
    const textarea = await view.findByPlaceholderText("Write your answer...");
    if (!(textarea instanceof HTMLTextAreaElement)) throw new Error("Expected an answer textarea");
    await act(async () => {
      fireEvent.change(textarea, { target: { value: "Preserved visit draft" } });
      fireEvent.click(view.getByRole("button", { name: "Collapse question request" }));
      fireEvent.click(view.getByRole("button", { name: "Collapse permission request" }));
    });
    await act(async () => {
      view.rerender(content(entry, true));
    });
    await act(async () => {
      view.rerender(content(entry));
    });
    expect(view.getByRole("button", { name: "Expand question request" })).toBeTruthy();
    expect(view.getByRole("button", { name: "Expand permission request" })).toBeTruthy();

    await act(async () => {
      view.rerender(content(other));
    });
    await act(async () => {
      view.rerender(content(entry));
    });
    await waitFor(() =>
      expect(view.getByRole("button", { name: "Collapse question request" })).toBeTruthy(),
    );
    expect(view.getByRole("button", { name: "Collapse permission request" })).toBeTruthy();
    expect(view.getByPlaceholderText("Write your answer...")).toBe(textarea);
    expect(textarea.value).toBe("Preserved visit draft");
    expect(view.getByText("1/1 answered")).toBeTruthy();
  } finally {
    view.unmount();
  }
  // The full chat render includes settings queries and retained Activity transitions.
}, 5000);

test.each(["retry", "streaming", "record-failure"] as const)(
  "workspace chat %s preserves readiness and completed turns",
  async (scenario) => {
    const messages = [
      buildMessage("user", "First question", { id: "user-1" }),
      buildMessage("assistant", "Completed answer", { id: "assistant-1" }),
      buildMessage("user", "Second question", { id: "user-2" }),
      buildMessage("assistant", "Current answer", { id: "assistant-2" }),
    ];
    const { Harness, connection, workspace, entry, session, store, completeObservation } =
      createPresentationScenario("opencode", messages, {
        fault: scenario === "streaming" ? undefined : scenario,
        session: {
          livePresence: "unobserved",
          status: scenario === "streaming" ? "running" : "idle",
        },
      });
    const renderCounts = new Map<string, number>();
    const OriginalMessageBody = messageContent.MessageBody;
    const body = spyOn(messageContent, "MessageBody").mockImplementation((props) => {
      renderCounts.set(props.message.id, (renderCounts.get(props.message.id) ?? 0) + 1);
      return <OriginalMessageBody {...props} />;
    });
    const buildPickerItems = spyOn(modelPickerModel, "buildModelPickerItems");
    const draftPersistence = createWorkspaceSessionChatDraftPersistence(
      connection.drafts.chat,
      workspace.workspaceId,
      entry.id,
    );
    const view = await act(async () => render(<Harness />));
    try {
      if (scenario === "streaming") {
        await view.findByText("Completed answer", {}, { timeout: 2000 });
        await view.findByText("Current answer", {}, { timeout: 2000 });
        await waitFor(() => expect(view.getByLabelText("Pending queries").textContent).toBe("0"), {
          timeout: 2000,
        });
        const completedRenders = renderCounts.get("assistant-1");
        const currentRenders = renderCounts.get("assistant-2") ?? 0;
        expect(buildPickerItems).toHaveBeenCalledTimes(0);
        expect(completedRenders).toBeGreaterThan(0);
        await act(async () => {
          store.replaceSession({
            ...session,
            messages: createSessionMessagesState(
              session.externalSessionId,
              [
                ...session.messages.items.slice(0, 3),
                { ...session.messages.items[3]!, content: "Current answer with another token" },
              ],
              session.messages.version + 1,
            ),
          });
        });
        await view.findByText("Current answer with another token", {}, { timeout: 2000 });
        expect(renderCounts.get("assistant-2")).toBeGreaterThan(currentRenders);
        expect(renderCounts.get("assistant-1")).toBe(completedRenders);
        expect(buildPickerItems).toHaveBeenCalledTimes(0);
        const composer = view.getByLabelText("Message composer");
        await act(async () => {
          store.replaceSession({
            ...session,
            pendingQuestions: [
              { requestId: "background-question", blocking: false, questions: [] },
            ],
          });
        });
        expect(composer.getAttribute("contenteditable")).toBe("true");
        await act(async () => {
          store.replaceSession({
            ...session,
            pendingQuestions: [{ requestId: "blocking-question", questions: [] }],
          });
        });
        expect(composer.getAttribute("contenteditable")).toBe("false");
        expect(view.getByRole("button", { name: "Stop session" })).toBeTruthy();
        return;
      }
      const composer = view.getByLabelText("Message composer");
      expect(composer.getAttribute("contenteditable")).toBe("false");
      if (scenario === "record-failure") {
        await view.findByText("Chat records failed");
        expect(view.getByText("Completed answer")).toBeTruthy();
      } else {
        await act(async () => {
          fireEvent.click(view.getByRole("button", { name: "Retry" }));
        });
        expect(composer.getAttribute("contenteditable")).toBe("false");
        expect(view.queryByText("Workspace Session target mismatch")).toBeNull();
      }
      await act(async () => {
        completeObservation();
      });
      await waitFor(() => expect(composer.getAttribute("contenteditable")).toBe("true"), {
        timeout: 800,
      });
    } finally {
      view.unmount();
      await draftPersistence.flush();
      draftPersistence.clear();
      body.mockRestore();
      buildPickerItems.mockRestore();
    }
  },
  5000,
);

test("workspace chat reuses its loaded transcript when the view remounts", async () => {
  const { Harness, counters } = createPresentationScenario(
    "opencode",
    [buildMessage("assistant", "Retained answer", { id: "assistant-1" })],
    { session: { livePresence: "unobserved" } },
  );

  const view = await act(async () => render(<Harness />));
  try {
    await view.findByText("Retained answer", {}, { timeout: 2000 });
    expect(counters.revalidations).toBe(0);
    expect(counters.baselineLoads).toBe(0);

    await act(async () => {
      view.rerender(<Harness key="return" />);
    });

    await view.findByText("Retained answer", {}, { timeout: 2000 });
    expect(counters.baselineLoads).toBe(0);
    expect(counters.revalidations).toBe(0);
  } finally {
    view.unmount();
  }
}, 5000);

test("workspace chat keeps its messages on screen while it reads a stale history again", async () => {
  const { Harness, session, store } = createPresentationScenario("opencode", [
    buildMessage("assistant", "Shown answer", { id: "assistant-1" }),
  ]);
  const setHistory = (update: Partial<AgentSessionState>) =>
    act(async () => {
      store.updateSession(session, (current) => ({ ...current, ...update }));
    });

  const view = await act(async () => render(<Harness />));
  try {
    const shown = await view.findByText("Shown answer", {}, { timeout: 2000 });
    for (const historyLoadState of ["stale", "refreshing"] as const) {
      await setHistory({ historyLoadState });
      expect(view.getByText("Shown answer")).toBe(shown);
    }
    await setHistory({
      historyLoadState: "loaded",
      messages: appendSessionMessage(
        session,
        buildMessage("assistant", "Missed answer", { id: "assistant-2" }),
      ),
    });
    await view.findByText("Missed answer", {}, { timeout: 2000 });
    expect(view.getByText("Shown answer")).toBe(shown);
  } finally {
    view.unmount();
  }
}, 5000);

test("workspace chat offers Resume only after it read a stale history again", async () => {
  const { Harness, session, store } = createPresentationScenario(
    "opencode",
    [buildMessage("user", "Inspect the task", { id: "user-1" })],
    { session: { status: "running" } },
  );
  const resume = () => view.queryByRole("button", { name: "Resume" });
  const setSession = (update: Partial<AgentSessionState>) =>
    act(async () => {
      store.updateSession(session, (current) => ({ ...current, ...update }));
    });

  const view = await act(async () => render(<Harness />));
  try {
    await view.findByText("Inspect the task", {}, { timeout: 2000 });
    for (const historyLoadState of ["stale", "refreshing"] as const) {
      await setSession({ status: "idle", historyLoadState });
      expect(view.queryByText("Inspect the task")).not.toBeNull();
      expect(resume()).toBeNull();
    }
    await setSession({ historyLoadState: "loaded" });
    expect(resume()).not.toBeNull();
  } finally {
    view.unmount();
  }
}, 5000);

test("workspace chat opens a stale transcript only with its current messages", async () => {
  const { Harness, session, store } = createPresentationScenario(
    "opencode",
    [buildMessage("assistant", "Old answer", { id: "assistant-1" })],
    { session: { historyLoadState: "stale" } },
  );

  const view = await act(async () => render(<Harness />));
  try {
    expect(view.queryByText("Old answer")).toBeNull();
    await act(async () => {
      store.updateSession(session, (current) => ({ ...current, historyLoadState: "loaded" }));
    });
    await view.findByText("Old answer", {}, { timeout: 2000 });
  } finally {
    view.unmount();
  }
}, 5000);

const savedModel: AgentModelSelection = {
  runtimeKind: "opencode",
  providerId: "openai",
  modelId: "gpt-5",
  variant: "high",
  profileId: "build",
  speed: "priority",
};
const preparationCatalog = (): AgentModelCatalog => ({
  runtime: OPENCODE_RUNTIME_DESCRIPTOR,
  models: [
    catalogModel("openai", "OpenAI", "gpt-5", "GPT 5", {
      variants: ["low", "high"],
      speedLevels: [{ id: "priority", label: "Fast" }],
    }),
  ],
  defaultModelsByProvider: { openai: "gpt-5" },
  profiles: [
    { name: "build", mode: "primary" },
    { name: "review", mode: "primary" },
  ],
});

function createPreparationScenario(
  selection: AgentModelSelection = savedModel,
  stageAttachment?: AttachmentStager,
) {
  const h = createPresentationScenario("opencode", [], { stageAttachment });
  h.entry.selectedModel = { ...selection, runtimeKind: "opencode" };
  h.session.selectedModel = { ...selection };
  h.store.replaceSession(h.session);
  h.definitions.loadRepoRuntimeCatalog = async () => ({
    models: { status: "available", catalog: preparationCatalog() },
  });
  return h;
}

const reviewSkill = {
  id: "/skills/review/SKILL.md",
  name: "review",
  path: "/skills/review/SKILL.md",
};

test.each([CLAUDE_RUNTIME_DESCRIPTOR, CODEX_RUNTIME_DESCRIPTOR])(
  "sends a skill-only workspace draft while the $kind model catalog is loading",
  async (descriptor) => {
    const h = createPresentationScenario(descriptor.kind);
    h.definitions.runtimeDefinitions = [descriptor];
    h.definitions.availableRuntimeDefinitions = [descriptor];
    const catalog =
      Promise.withResolvers<Awaited<ReturnType<typeof h.definitions.loadRepoRuntimeCatalog>>>();
    const loadCatalog = mock(() => catalog.promise);
    h.definitions.loadRepoRuntimeCatalog = loadCatalog;
    const send = mock<AgentOperationsContextValue["sendAgentMessage"]>(async () => null);
    h.operations.sendAgentMessage = send;
    const persistence = createWorkspaceSessionChatDraftPersistence(
      h.connection.drafts.chat,
      h.workspace.workspaceId,
      h.entry.id,
    );
    persistence.set({ segments: [createSkillReferenceSegment(reviewSkill)] });
    const view = await act(async () => render(<h.Harness />));
    try {
      await waitFor(() => expect(loadCatalog).toHaveBeenCalled());
      const button = await waitFor(() => {
        const sendButton = view.getByRole("button", { name: "Send message" });
        expect(sendButton.hasAttribute("disabled")).toBe(false);
        return sendButton;
      });
      await act(async () => fireEvent.click(button));
      expect(send).toHaveBeenCalledTimes(1);
      expect(send.mock.calls[0]?.[0]).toEqual(toAgentSessionIdentity(h.session));
      expect(send.mock.calls[0]?.[1]).toEqual([{ kind: "skill_mention", skill: reviewSkill }]);
    } finally {
      view.unmount();
      catalog.resolve({ models: { status: "available", catalog: preparationCatalog() } });
    }
  },
  // The full chat render prepares a session and loads its draft.
  5000,
);

test.each([CLAUDE_RUNTIME_DESCRIPTOR, CODEX_RUNTIME_DESCRIPTOR])(
  "sends a skill-only draft on the first visit to a prepared $kind workspace session",
  async (descriptor) => {
    const h = createPresentationScenario(descriptor.kind);
    h.definitions.runtimeDefinitions = [descriptor];
    h.definitions.availableRuntimeDefinitions = [descriptor];
    const { queryClient } = h.connection;
    const identity = toAgentSessionIdentity(h.session);
    const runtime = {
      ...identity,
      startedAt: h.session.startedAt,
      status: h.session.status,
    };
    const ref = { workspaceId: h.workspace.workspaceId, ...identity };
    queryClient.setQueryData(
      settingsSnapshotQueryOptions().queryKey,
      createSettingsSnapshotFixture(),
    );
    queryClient.setQueryData(runtimeCatalogQueryKeys.catalog(ref), {
      models: { status: "available", catalog: preparationCatalog() },
    });
    queryClient.setQueryData(
      agentSessionTodosQueryKeys.todos({
        ...ref,
        sessionScope: { kind: "repository", workspaceId: h.workspace.workspaceId },
      }),
      [],
    );
    const source = createStartupLiveSourceFake(queryClient);
    const send = mock<AgentOperationsContextValue["sendAgentMessage"]>(async () => null);
    h.operations.sendAgentMessage = send;
    const start = mock(h.connection.host.client.workspaceSessionStart);
    h.connection.host.client.workspaceSessionStart = start;
    createWorkspaceSessionChatDraftPersistence(
      h.connection.drafts.chat,
      h.workspace.workspaceId,
      h.entry.id,
    ).set({ segments: [createSkillReferenceSegment(reviewSkill)] });
    try {
      const context = { startupAttemptId: "attempt", operationId: "operation" };
      await observeStartupPreparation(
        queryClient,
        { runnerId: ref.runnerId, workspaceId: ref.workspaceId },
        context.startupAttemptId,
      );
      await adoptStartupPreparedHandoff(
        queryClient,
        source.prepared({
          context,
          workspaceId: h.workspace.workspaceId,
          scope: { kind: "workspace", sessionId: h.entry.id },
          ownership: {
            state: "saved",
            target: { kind: "workspace", record: h.entry, runtimeSession: runtime },
          },
        }),
      );
      const view = render(
        <h.Harness>
          <WorkspaceSessionChatPane
            workspace={h.workspace}
            record={h.entry}
            isActive
            workingDirectory={ref.workingDirectory}
            branchKey="main"
            onToolRefresh={() => {}}
            onSelectFile={() => {}}
          />
        </h.Harness>,
      );
      try {
        await waitFor(() => expect(view.getByLabelText("Pending queries").textContent).toBe("0"));
        const button = view.getByRole("button", { name: "Send message" });
        expect(button.hasAttribute("disabled")).toBe(false);
        await act(async () => fireEvent.click(button));
        expect(start).not.toHaveBeenCalled();
        expect(send).toHaveBeenCalledTimes(1);
        expect(send.mock.calls[0]?.[0]).toEqual(identity);
        expect(send.mock.calls[0]?.[1]).toEqual([{ kind: "skill_mention", skill: reviewSkill }]);
      } finally {
        view.unmount();
      }
    } finally {
      source.dispose();
    }
  },
  // The full pane loads the persisted draft and mounts its chat.
  5000,
);

test("workspace checks a new blocking question before submitting a staged attachment", async () => {
  const staging = Promise.withResolvers<{ path: string; mime: string }>();
  const stagingStarted = Promise.withResolvers<void>();
  const stage = mock(() => {
    stagingStarted.resolve();
    return staging.promise;
  });
  const h = createPreparationScenario(
    { ...savedModel, variant: "removed" },
    createBrowserAttachmentStager({ workspaceStageLocalAttachment: stage }),
  );
  const update = mock(async () => {});
  const send = mock(async () => null);
  h.operations.updateAgentSessionModel = update;
  h.operations.sendAgentMessage = createSessionSend(send, h.store.getSessionSnapshot);
  const catalog = preparationCatalog();
  catalog.models[0]!.attachmentSupport = { image: false, audio: false, video: false, pdf: true };
  const view = renderHook(
    () => {
      const actions = useWorkspaceSessionChatActions(h.workspace, h.entry, () => true);
      const _picker = useWorkspaceSessionModelPicker(h.workspace.workspaceId, {
        identity: h.session,
        runtimeRef: {
          runnerId: h.session.runnerId,
          workspaceId: h.workspace.workspaceId,
          runtimeKind: h.session.runtimeKind,
          workingDirectory: h.session.workingDirectory,
        },
        updateDraft: actions.updateDraftModel,
        selection: h.session.selectedModel,
        catalog,
        isLoading: false,
        error: null,
        retry: async () => {},
        update: actions.updateSessionModel,
      });
      const assertCanSubmit = useAgentMessageSendPolicy();
      return useAgentChatSendForTarget(
        actions.sendTarget({
          canSend: true,
          assertCanSubmit,
        }),
        {
          identity: h.session,
          selectedModelDescriptor: catalog.models[0],
          draftRules: { reusablePrompts: [], supportsAttachments: true, sessionMentionScope: null },
        },
      );
    },
    { wrapper: h.Harness },
  );
  let pending!: Promise<unknown>;
  try {
    await act(async () => {});
    act(() => {
      pending = view.result.current.onSend(
        {
          segments: [createTextSegment("Review the PDF")],
          attachments: [
            createComposerAttachment(
              {
                name: "brief.pdf",
                kind: "pdf",
                mime: "application/pdf",
                file: new File(["pdf"], "brief.pdf", { type: "application/pdf" }),
              },
              "brief",
            ),
          ],
        },
        "default",
      );
    });
    // Happy DOM reads the file on the real clock, which the fake clock of `waitFor` never reaches.
    await act(() => stagingStarted.promise);
    expect(stage).toHaveBeenCalledTimes(1);
    act(() => h.store.replaceSession({ ...h.session, pendingQuestions: [buildQuestionRequest()] }));
    await act(async () => {
      staging.resolve({ path: "/tmp/brief.pdf", mime: "application/pdf" });
      await pending;
    });
    expect(await pending).toBe(false);
    expect(update).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
  } finally {
    view.unmount();
  }
});

// These cases render retained panes with real catalog reads, preparation, and owner lifetime.

test("Mention in parent updates the draft without a toast or a send", async () => {
  const h = createPresentationScenario();
  const { workspace, entry, session, store, Harness, operations, connection } = h;
  const child = {
    ...entry,
    id: "side",
    externalSessionId: "child-native",
    generatedTitle: "Inspect code",
  };
  const childSession = {
    ...session,
    externalSessionId: child.externalSessionId,
    sideChatId: child.id,
    messages: createSessionMessagesState(child.externalSessionId, []),
  };
  store.replaceSession(childSession);
  const row = sideChatRow(
    {
      kind: "workspace_session",
      record: child,
      id: child.id,
      used: true,
      readOnly: false,
      parent: {
        kind: "workspace_session",
        workspaceId: workspace.workspaceId,
        sessionId: entry.id,
      },
    },
    undefined,
  );
  const chat = (record: WorkspaceSession) => <TestChat workspace={workspace} record={record} />;
  const send = mock<AgentOperationsContextValue["sendAgentMessage"]>(async () => null);
  operations.sendAgentMessage = send;
  const view = await act(async () =>
    render(
      <Harness>
        <ActiveWorkspaceContext
          value={{ activeWorkspace: workspace, setActiveWorkspace: () => {} }}
        >
          <div data-testid="parent">{chat(entry)}</div>
          <ChildSurfaceContext value={{ openFile: () => {}, renderChat: () => chat(child) }}>
            <div data-testid="child">
              <SessionChildView tab={{ ...sideChatEntry(child.id), row }} />
            </div>
          </ChildSurfaceContext>
        </ActiveWorkspaceContext>
      </Harness>,
    ),
  );
  try {
    const parentPane = view.getByTestId("parent");
    const childPane = view.getByTestId("child");
    typeIntoComposer(parentPane, "Keep this draft");
    typeIntoComposer(childPane, "Only the child");
    const toastCount = toast.getHistory().length;
    await act(async () =>
      fireEvent.click(within(childPane).getByRole("button", { name: "Mention in parent" })),
    );
    expect(toast.getHistory()).toHaveLength(toastCount);
    const parentDraft = createWorkspaceSessionChatDraftPersistence(
      connection.drafts.chat,
      workspace.workspaceId,
      entry.id,
    );
    expect(parentDraft.hydrate().segments).toMatchObject([
      { text: "Keep this draft" },
      { kind: "session_mention", session: { workspaceSessionId: "side" } },
      { text: "" },
    ]);
    expect(within(childPane).getByLabelText("Message composer").textContent).toContain(
      "Only the child",
    );
    expect(send).not.toHaveBeenCalled();
    await act(async () =>
      fireEvent.click(within(childPane).getByRole("button", { name: "Send message" })),
    );
    await waitFor(() => expect(send).toHaveBeenCalledTimes(1));
    expect(send.mock.calls[0]?.[0]).toEqual(toAgentSessionIdentity(childSession));
    expect(within(parentPane).getByLabelText("Message composer").textContent).toContain(
      "Keep this draft",
    );
  } finally {
    view.unmount();
    await connection.dispose();
  }
});
