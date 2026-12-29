import "../../test-support/dom-environment";
import { describe, expect, mock, test } from "bun:test";
import { REMOTE_COMPACT_HISTORY_PAGES_CAPABILITY } from "@openducktor/contracts";
import type {
  AgentRuntimeCatalog,
  AgentSessionHistoryMessage,
  AgentSessionHistoryPage,
  AgentSessionScope,
} from "@openducktor/core";
import type { PropsWithChildren } from "react";
import { ClientConnectionProvider } from "../../connection/client-connection-react";
import {
  createTestClientConnection,
  createTestHostConnection,
} from "../../test-support/test-client-connection";
import { IsolatedQueryWrapper } from "../../test-support/isolated-query-wrapper";
import { HostRuntimeStatusContext } from "../session-contexts";
import { createAgentOperationsFixture } from "../../test-support/agent-operations-fixture";
import { createHostRuntimeStatusContextValue } from "../../test-support/shared-test-fixtures";
import { createRuntimeDefinitionsContextValue } from "../../test-support/runtime-hook-harness";
import { RuntimeDefinitionsContext } from "../../app-state/app-state-contexts";
import {
  AgentOperationsContext,
  AgentSessionHistoryLoadContext,
  AgentSessionReadModelStateContext,
  AgentSessionsContext,
} from "../session-contexts";
import { createAgentSessionsStore } from "../agent-sessions-store";
import { useAgentOperationsContext } from "../session-contexts";
import { createSessionMessagesState } from "../agent-orchestrator/support/messages";
import { getSessionHistoryFreshnessTracker } from "../../queries/agent-session-history-freshness-tracker";
import { runtimeCatalogQueryKeys } from "../../queries/runtime-catalog";
import { settingsSnapshotQueryOptions } from "../../queries/workspace";
import { createLiveSnapshotEnvelope } from "../../test-support/agent-session-live-fixture";
import { createHookHarness } from "../../test-support/react-hook-harness";
import {
  type AgentSessionFixtureOverrides,
  createAgentSessionFixture,
  createRuntimeCatalogFixture,
  createSettingsSnapshotFixture,
} from "../../test-support/shared-test-fixtures";
import type { AgentSessionState } from "../../types/agent-orchestrator";
import type { AgentOperationsContextValue } from "../../types/session-slices";
import { useRuntimeTranscriptSessionHistory } from "./use-runtime-transcript-session-history";
import { useSubagentModel } from "./use-subagent-model";
import { TEST_RUNNER_ID, testRunnerWorkspace } from "../../test-support/runner-fixture";

const readyRuntimeStatus = createHostRuntimeStatusContextValue();

const session = (overrides: AgentSessionFixtureOverrides = {}): AgentSessionState =>
  createAgentSessionFixture(
    {
      runnerId: TEST_RUNNER_ID,
      externalSessionId: "thread-1",
      sessionAssociation: { kind: "unbound" },

      runtimeKind: "codex",
      workingDirectory: "/repo/worktree",
      status: "idle",
      runtimeStatusMessage: null,
      startedAt: "2026-07-16T08:00:00.000Z",
      historyLoadState: "not_requested",
      messages: createSessionMessagesState("thread-1"),
    },
    overrides,
  );

const operations = (
  loadAgentSessionHistory: AgentOperationsContextValue["loadAgentSessionHistory"],
  readSessionHistory: AgentOperationsContextValue["readSessionHistory"] = async () => [],
): AgentOperationsContextValue =>
  createAgentOperationsFixture({
    readSessionTodos: async () => [],
    readSessionHistory,
    loadAgentSessionHistory,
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
  });

const HistoryOwner = ({ children }: PropsWithChildren) => {
  const { loadAgentSessionHistory } = useAgentOperationsContext();
  return (
    <AgentSessionHistoryLoadContext.Provider value={{ loadAgentSessionHistory }}>
      <AgentSessionReadModelStateContext.Provider
        value={{
          sessionReadModelLoadState: { kind: "ready", workspaceId: "workspace-1" },
          reloadSessionReadModel: () => {},
          getSessionFault: () => null,
          workspaceSessionRecordsError: null,
        }}
      >
        {children}
      </AgentSessionReadModelStateContext.Provider>
    </AgentSessionHistoryLoadContext.Provider>
  );
};

const createHarness = (
  liveSession: AgentSessionState,
  readSessionHistory: AgentOperationsContextValue["readSessionHistory"],
  targetSessionScope?: AgentSessionScope,
  loadAgentSessionHistory: AgentOperationsContextValue["loadAgentSessionHistory"] = async () =>
    null,
) => {
  const wrapper = ({ children }: PropsWithChildren) => (
    <IsolatedQueryWrapper>
      <HostRuntimeStatusContext value={readyRuntimeStatus}>
        <RuntimeDefinitionsContext.Provider value={createRuntimeDefinitionsContextValue()}>
          <AgentOperationsContext.Provider
            value={operations(loadAgentSessionHistory, readSessionHistory)}
          >
            <HistoryOwner>{children}</HistoryOwner>
          </AgentOperationsContext.Provider>
        </RuntimeDefinitionsContext.Provider>
      </HostRuntimeStatusContext>
    </IsolatedQueryWrapper>
  );
  const target: Parameters<typeof useRuntimeTranscriptSessionHistory>[0]["target"] = {
    runnerId: TEST_RUNNER_ID,
    externalSessionId: liveSession.externalSessionId,
    runtimeKind: liveSession.runtimeKind,
    workingDirectory: liveSession.workingDirectory,
  };
  if (targetSessionScope) {
    target.sessionScope = targetSessionScope;
  }
  return createHookHarness(
    useRuntimeTranscriptSessionHistory,
    {
      isOpen: true,
      workspaceId: "workspace-1",
      target,
      runtimeReadinessState: "ready" as const,
      liveSession,
    },
    { wrapper },
  );
};

describe("useRuntimeTranscriptSessionHistory", () => {
  test("uses a workflow target for a matching unbound live session", async () => {
    const readSessionHistory = mock(async () => []);
    const harness = createHarness(
      session({ runtimeKind: "opencode", sessionAssociation: { kind: "unbound" } }),
      readSessionHistory,
      { kind: "workflow", workspaceId: "workspace-1", taskId: "task-1", role: "build" },
    );

    try {
      await harness.mount();
      await harness.waitFor(() => readSessionHistory.mock.calls.length === 1);

      expect(readSessionHistory).toHaveBeenCalledWith(
        expect.objectContaining({
          sessionScope: {
            kind: "workflow",
            workspaceId: "workspace-1",
            taskId: "task-1",
            role: "build",
          },
        }),
      );
    } finally {
      await harness.unmount();
    }
  });

  test("uses a repository target for a matching unbound live session", async () => {
    const readSessionHistory = mock(async () => []);
    const harness = createHarness(
      session({ runtimeKind: "opencode", sessionAssociation: { kind: "unbound" } }),
      readSessionHistory,
      { kind: "repository", workspaceId: "workspace-1" },
    );

    try {
      await harness.mount();
      await harness.waitFor(() => readSessionHistory.mock.calls.length === 1);

      expect(readSessionHistory).toHaveBeenCalledWith(
        expect.objectContaining({
          sessionScope: { kind: "repository", workspaceId: "workspace-1" },
        }),
      );
    } finally {
      await harness.unmount();
    }
  });

  test("uses the canonical owner for a registered workflow transcript", async () => {
    const readSessionHistory = mock(async () => []);
    const loadAgentSessionHistory = mock(async () => null);
    const workflowScope = {
      kind: "workflow",
      workspaceId: "workspace-1",
      taskId: "task-1",
      role: "build",
    } as const;
    const live = session({ runtimeKind: "opencode", sessionAssociation: workflowScope });
    const harness = createHarness(live, readSessionHistory, workflowScope, loadAgentSessionHistory);
    try {
      await harness.mount();
      expect(loadAgentSessionHistory).toHaveBeenCalledWith({
        runnerId: TEST_RUNNER_ID,
        externalSessionId: live.externalSessionId,
        runtimeKind: live.runtimeKind,
        workingDirectory: live.workingDirectory,
      });
      expect(readSessionHistory).not.toHaveBeenCalled();
      await harness.update({
        isOpen: true,
        workspaceId: "workspace-1",
        target: { ...live, sessionScope: workflowScope },
        runtimeReadinessState: "ready",
        liveSession: { ...live, historyLoadState: "loaded" },
      });
      expect(readSessionHistory).not.toHaveBeenCalled();
      expect(harness.getLatest().session?.messages).toBe(live.messages);
    } finally {
      await harness.unmount();
    }
  });

  test("rejects conflicting target and live workflow scopes", async () => {
    const readSessionHistory = mock(async () => []);
    const harness = createHarness(
      session({
        runtimeKind: "opencode",
        sessionAssociation: {
          kind: "workflow",
          workspaceId: "workspace-1",
          taskId: "task-1",
          role: "build",
        },
      }),
      readSessionHistory,
      {
        kind: "workflow",
        workspaceId: "workspace-1",
        taskId: "task-2",
        role: "qa",
      },
    );

    try {
      await harness.mount();
      await harness.waitFor((state) => state.transcriptState.kind === "failed");

      expect(readSessionHistory).not.toHaveBeenCalled();
      expect(harness.getLatest().transcriptState).toEqual({
        kind: "failed",
        message:
          "Cannot load transcript history for session 'thread-1' because its registered workflow scope for task 'task-1' and role 'build' does not match the requested workflow scope for task 'task-2' and role 'qa'.",
      });
    } finally {
      await harness.unmount();
    }
  });

  test("forwards repository scope unchanged to the history request", async () => {
    const readSessionHistory = mock(async () => []);
    const wrapper = ({ children }: PropsWithChildren) => (
      <IsolatedQueryWrapper>
        <HostRuntimeStatusContext value={readyRuntimeStatus}>
          <RuntimeDefinitionsContext.Provider value={createRuntimeDefinitionsContextValue()}>
            <AgentOperationsContext.Provider
              value={operations(async () => null, readSessionHistory)}
            >
              <HistoryOwner>{children}</HistoryOwner>
            </AgentOperationsContext.Provider>
          </RuntimeDefinitionsContext.Provider>
        </HostRuntimeStatusContext>
      </IsolatedQueryWrapper>
    );
    const harness = createHookHarness(
      useRuntimeTranscriptSessionHistory,
      {
        isOpen: true,
        workspaceId: "workspace-1",
        target: {
          runnerId: TEST_RUNNER_ID,
          externalSessionId: "repository-thread",
          runtimeKind: "opencode",
          workingDirectory: "/repo/worktree",
          sessionScope: { kind: "repository", workspaceId: "workspace-1" },
        },
        runtimeReadinessState: "ready" as const,
        liveSession: null,
      },
      { wrapper },
    );

    try {
      await harness.mount();
      await harness.waitFor(() => readSessionHistory.mock.calls.length === 1);

      expect(readSessionHistory).toHaveBeenCalledWith({
        runnerId: TEST_RUNNER_ID,
        workspaceId: "workspace-1",
        runtimeKind: "opencode",
        workingDirectory: "/repo/worktree",
        externalSessionId: "repository-thread",
        sessionScope: { kind: "repository", workspaceId: "workspace-1" },
        runtimePolicy: { kind: "opencode" },
      });
    } finally {
      await harness.unmount();
    }
  });

  test("loads a completed child transcript without a live projection entry", async () => {
    const history: AgentSessionHistoryMessage[] = [
      {
        messageId: "assistant-child-1",
        role: "assistant",
        timestamp: "2026-07-17T08:00:00.000Z",
        text: "Completed child output",
        parts: [],
      },
    ];
    const readSessionHistory = mock(async () => history);
    const wrapper = ({ children }: PropsWithChildren) => (
      <IsolatedQueryWrapper>
        <HostRuntimeStatusContext value={readyRuntimeStatus}>
          <RuntimeDefinitionsContext.Provider value={createRuntimeDefinitionsContextValue()}>
            <AgentOperationsContext.Provider
              value={operations(async () => null, readSessionHistory)}
            >
              <HistoryOwner>{children}</HistoryOwner>
            </AgentOperationsContext.Provider>
          </RuntimeDefinitionsContext.Provider>
        </HostRuntimeStatusContext>
      </IsolatedQueryWrapper>
    );
    const harness = createHookHarness(
      useRuntimeTranscriptSessionHistory,
      {
        isOpen: true,
        workspaceId: "workspace-1",
        target: {
          runnerId: TEST_RUNNER_ID,
          externalSessionId: "child-thread",
          runtimeKind: "opencode",
          workingDirectory: "/repo/worktree",
        },
        runtimeReadinessState: "ready" as const,
        liveSession: null,
      },
      { wrapper },
    );

    try {
      await harness.mount();
      await harness.waitFor((state) => state.session !== null);

      expect(readSessionHistory).toHaveBeenCalledWith({
        runnerId: TEST_RUNNER_ID,
        workspaceId: "workspace-1",
        runtimeKind: "opencode",
        workingDirectory: "/repo/worktree",
        externalSessionId: "child-thread",
        runtimePolicy: { kind: "opencode" },
      });
      expect(harness.getLatest().session?.messages.items[0]?.content).toBe(
        "Completed child output",
      );
      expect(harness.getLatest().interactionSession).toBeNull();
    } finally {
      await harness.unmount();
    }
  });

  test("loads completed Codex child history through a policy-bound runtime ref", async () => {
    const readSessionHistory = mock(async () => []);
    const connection = createTestClientConnection();
    const queryClient = connection.queryClient;
    queryClient.setQueryData(
      settingsSnapshotQueryOptions().queryKey,
      createSettingsSnapshotFixture(),
    );
    const wrapper = ({ children }: PropsWithChildren) => (
      <ClientConnectionProvider connection={connection}>
        <HostRuntimeStatusContext value={readyRuntimeStatus}>
          <RuntimeDefinitionsContext.Provider value={createRuntimeDefinitionsContextValue()}>
            <AgentOperationsContext.Provider
              value={operations(async () => null, readSessionHistory)}
            >
              <HistoryOwner>{children}</HistoryOwner>
            </AgentOperationsContext.Provider>
          </RuntimeDefinitionsContext.Provider>
        </HostRuntimeStatusContext>
      </ClientConnectionProvider>
    );
    const harness = createHookHarness(
      useRuntimeTranscriptSessionHistory,
      {
        isOpen: true,
        workspaceId: "workspace-1",
        target: {
          runnerId: TEST_RUNNER_ID,
          externalSessionId: "child-thread",
          runtimeKind: "codex",
          workingDirectory: "/repo/worktree",
        },
        runtimeReadinessState: "ready" as const,
        liveSession: null,
      },
      { wrapper },
    );

    try {
      await harness.mount();
      await harness.waitFor(() => readSessionHistory.mock.calls.length === 1);

      expect(readSessionHistory).toHaveBeenCalledWith(
        expect.objectContaining({
          runnerId: TEST_RUNNER_ID,
          workspaceId: "workspace-1",
          runtimeKind: "codex",
          workingDirectory: "/repo/worktree",
          externalSessionId: "child-thread",
          runtimePolicy: expect.objectContaining({ kind: "codex" }),
        }),
      );
    } finally {
      await harness.unmount();
    }
  });

  test("keeps pending input visible while selected history remains unresolved", async () => {
    const never = new Promise<AgentSessionHistoryMessage[]>(() => undefined);
    const readSessionHistory = mock(async () => never);
    const liveSession = session({
      runtimeKind: "opencode",
      pendingApprovals: [
        {
          requestId: "opaque-1",
          requestType: "command_execution",
          title: "Run command",
        },
      ],
    });
    const harness = createHarness(liveSession, readSessionHistory);

    try {
      await harness.mount();
      await harness.waitFor(() => readSessionHistory.mock.calls.length === 1);
      expect(harness.getLatest().transcriptState).toEqual({ kind: "visible" });
      expect(harness.getLatest().interactionSession?.pendingApprovals).toHaveLength(1);
    } finally {
      await harness.unmount();
    }
  });

  test("reports a failed history read of an unbound live session until a retry succeeds", async () => {
    const retried = Promise.withResolvers<AgentSessionHistoryMessage[]>();
    const readSessionHistory = mock(() => retried.promise);
    readSessionHistory.mockRejectedValueOnce(new Error("The runtime did not return the history."));
    const live = session({
      runtimeKind: "opencode",
      messages: createSessionMessagesState("thread-1", [
        {
          id: "live-1",
          role: "assistant",
          content: "Live reply",
          timestamp: "2026-07-16T08:01:00.000Z",
        },
      ]),
    });
    const harness = createHarness(live, readSessionHistory);
    const failed = {
      kind: "visible" as const,
      historyFailure: {
        code: "request_failed" as const,
        summary: "Conversation history could not be loaded.",
        detail: "The runtime did not return the history.",
      },
    };

    try {
      await harness.mount();
      await harness.waitFor((state) => state.retryHistory !== null);
      expect(harness.getLatest().session?.messages.items[0]?.content).toBe("Live reply");
      expect(harness.getLatest().transcriptState).toEqual(failed);

      // The failure stays while the retry reads, so the notice does not leave and come back.
      await harness.run((state) => state.retryHistory?.());
      await harness.waitFor((state) => state.isRetryingHistory);
      expect(harness.getLatest().transcriptState).toEqual(failed);
      expect(harness.getLatest().retryHistory).not.toBeNull();

      await harness.run(() => retried.resolve([]));
      await harness.waitFor((state) => state.retryHistory === null);
      expect(harness.getLatest().transcriptState).toEqual({ kind: "visible" });
    } finally {
      await harness.unmount();
    }
  });

  test("reports the settings failure that stops the history read of an unbound live session", async () => {
    const readSessionHistory = mock(async () => []);
    // The Codex policy reads the settings, and this client has none.
    const harness = createHarness(session({ runtimeKind: "codex" }), readSessionHistory);

    try {
      await harness.mount();
      await harness.waitFor(
        ({ transcriptState }) =>
          transcriptState.kind === "visible" && transcriptState.historyFailure !== undefined,
      );
      expect(readSessionHistory).not.toHaveBeenCalled();
    } finally {
      await harness.unmount();
    }
  });

  test("keeps a background question that arrives while history is loading", async () => {
    const history = Promise.withResolvers<AgentSessionHistoryMessage[]>();
    const readSessionHistory = mock(() => history.promise);
    const harness = createHarness(session({ runtimeKind: "opencode" }), readSessionHistory);
    const question = {
      requestId: "question-live",
      blocking: false,
      questions: [
        {
          header: "Environment",
          question: "Which environment?",
          options: [
            { label: "Staging", description: "Staging" },
            { label: "Production", description: "Production" },
          ],
        },
      ],
    };

    try {
      await harness.mount();
      await harness.waitFor(() => readSessionHistory.mock.calls.length === 1);
      await harness.update({
        isOpen: true,
        workspaceId: "workspace-1",
        target: {
          runnerId: TEST_RUNNER_ID,
          externalSessionId: "thread-1",
          runtimeKind: "opencode",
          workingDirectory: "/repo/worktree",
        },
        runtimeReadinessState: "ready",
        liveSession: session({ runtimeKind: "opencode", pendingQuestions: [question] }),
      });
      await harness.run(() => {
        history.resolve([]);
      });
      await harness.waitFor((state) => !state.isRetryingHistory);

      expect(harness.getLatest().session?.pendingQuestions).toEqual([question]);
    } finally {
      await harness.unmount();
    }
  });

  test("shows Claude history before the runtime catalog resolves", async () => {
    const history: AgentSessionHistoryMessage[] = [
      {
        messageId: "user-skill-1",
        role: "user",
        timestamp: "2026-07-27T10:00:00.000Z",
        text: "/grill-me",
        displayParts: [{ kind: "text", text: "/grill-me" }],
        state: "read",
        parts: [],
      },
    ];
    const readSessionHistory = mock(async () => history);
    let resolveCatalog: ((catalog: AgentRuntimeCatalog) => void) | undefined;
    const loadRepoRuntimeCatalog = mock(
      () =>
        new Promise<AgentRuntimeCatalog>((resolve) => {
          resolveCatalog = resolve;
        }),
    );
    const connection = createTestClientConnection();
    const queryClient = connection.queryClient;
    queryClient.setQueryData(
      settingsSnapshotQueryOptions().queryKey,
      createSettingsSnapshotFixture(),
    );
    const wrapper = ({ children }: PropsWithChildren) => (
      <ClientConnectionProvider connection={connection}>
        <HostRuntimeStatusContext value={readyRuntimeStatus}>
          <RuntimeDefinitionsContext.Provider
            value={createRuntimeDefinitionsContextValue({ loadRepoRuntimeCatalog })}
          >
            <AgentOperationsContext.Provider
              value={operations(async () => null, readSessionHistory)}
            >
              <HistoryOwner>{children}</HistoryOwner>
            </AgentOperationsContext.Provider>
          </RuntimeDefinitionsContext.Provider>
        </HostRuntimeStatusContext>
      </ClientConnectionProvider>
    );
    const harness = createHookHarness(
      useRuntimeTranscriptSessionHistory,
      {
        isOpen: true,
        workspaceId: "workspace-1",
        target: {
          runnerId: TEST_RUNNER_ID,
          externalSessionId: "claude-thread",
          runtimeKind: "claude",
          workingDirectory: "/repo/worktree",
        },
        runtimeReadinessState: "ready" as const,
        liveSession: null,
      },
      { wrapper },
    );

    try {
      await harness.mount();
      await harness.waitFor((state) => state.session !== null);
      await harness.waitFor(() => loadRepoRuntimeCatalog.mock.calls.length === 1);
      expect(loadRepoRuntimeCatalog).toHaveBeenCalledWith({
        runnerId: TEST_RUNNER_ID,
        workspaceId: "workspace-1",
        runtimeKind: "claude",
        workingDirectory: "/repo/worktree",
      });
      expect(harness.getLatest().session?.messages.items[0]?.content).toBe("/grill-me");
      expect(harness.getLatest().session?.messages.items[0]?.meta).toMatchObject({
        kind: "user",
        parts: [{ kind: "text", text: "/grill-me" }],
      });

      resolveCatalog?.(
        createRuntimeCatalogFixture({
          skills: {
            skills: [
              {
                id: "grill-me",
                name: "grill-me",
                path: "grill-me",
                title: "grill-me",
              },
            ],
          },
        }),
      );
      await harness.waitFor((state) => {
        const meta = state.session?.messages.items[0]?.meta;
        return (
          meta?.kind === "user" &&
          meta.parts?.some((part) => part.kind === "skill_mention") === true
        );
      });
    } finally {
      await harness.unmount();
    }
  });

  test("surfaces a failed skill read and retries it", async () => {
    const readSessionHistory = mock(async () => []);
    let attempt = 0;
    const loadRepoRuntimeCatalog = mock(async () => {
      attempt += 1;
      if (attempt === 1) {
        throw new Error("catalog offline");
      }
      return createRuntimeCatalogFixture({
        skills: {
          skills: [{ id: "grill-me", name: "grill-me", path: "grill-me" }],
        },
      });
    });
    const connection = createTestClientConnection();
    const queryClient = connection.queryClient;
    queryClient.setQueryData(
      settingsSnapshotQueryOptions().queryKey,
      createSettingsSnapshotFixture(),
    );
    const wrapper = ({ children }: PropsWithChildren) => (
      <ClientConnectionProvider connection={connection}>
        <HostRuntimeStatusContext value={readyRuntimeStatus}>
          <RuntimeDefinitionsContext.Provider
            value={createRuntimeDefinitionsContextValue({ loadRepoRuntimeCatalog })}
          >
            <AgentOperationsContext.Provider
              value={operations(async () => null, readSessionHistory)}
            >
              <HistoryOwner>{children}</HistoryOwner>
            </AgentOperationsContext.Provider>
          </RuntimeDefinitionsContext.Provider>
        </HostRuntimeStatusContext>
      </ClientConnectionProvider>
    );
    const harness = createHookHarness(
      useRuntimeTranscriptSessionHistory,
      {
        isOpen: true,
        workspaceId: "workspace-1",
        target: {
          runnerId: TEST_RUNNER_ID,
          externalSessionId: "claude-thread",
          runtimeKind: "claude",
          workingDirectory: "/repo/worktree",
        },
        runtimeReadinessState: "ready" as const,
        liveSession: null,
      },
      { wrapper },
    );

    try {
      await harness.mount();
      await harness.waitFor((state) => state.skillSurfaceError !== null);

      expect(harness.getLatest().skillSurfaceError).toBe("catalog offline");
      expect(harness.getLatest().retrySkills).not.toBeNull();
      expect(harness.getLatest().transcriptState).toEqual({ kind: "visible" });

      await harness.run((state) => {
        state.retrySkills?.();
      });
      await harness.waitFor((state) => state.skillSurfaceError === null);

      expect(loadRepoRuntimeCatalog).toHaveBeenCalledTimes(2);
      expect(harness.getLatest().transcriptState).toEqual({ kind: "visible" });
    } finally {
      await harness.unmount();
    }
  });

  test("hides a failed skill read and its retry while the runtime is not ready", async () => {
    const loadRepoRuntimeCatalog = mock(async (): Promise<AgentRuntimeCatalog> => {
      throw new Error("catalog offline");
    });
    const connection = createTestClientConnection();
    const queryClient = connection.queryClient;
    queryClient.setQueryData(
      settingsSnapshotQueryOptions().queryKey,
      createSettingsSnapshotFixture(),
    );
    const wrapper = ({ children }: PropsWithChildren) => (
      <ClientConnectionProvider connection={connection}>
        <HostRuntimeStatusContext value={readyRuntimeStatus}>
          <RuntimeDefinitionsContext.Provider
            value={createRuntimeDefinitionsContextValue({ loadRepoRuntimeCatalog })}
          >
            <AgentOperationsContext.Provider
              value={operations(
                async () => null,
                mock(async () => []),
              )}
            >
              <HistoryOwner>{children}</HistoryOwner>
            </AgentOperationsContext.Provider>
          </RuntimeDefinitionsContext.Provider>
        </HostRuntimeStatusContext>
      </ClientConnectionProvider>
    );
    const props: Parameters<typeof useRuntimeTranscriptSessionHistory>[0] = {
      isOpen: true,
      workspaceId: "workspace-1",
      target: {
        runnerId: TEST_RUNNER_ID,
        externalSessionId: "claude-thread",
        runtimeKind: "claude",
        workingDirectory: "/repo/worktree",
      },
      runtimeReadinessState: "ready",
      liveSession: null,
    };
    const harness = createHookHarness(useRuntimeTranscriptSessionHistory, props, { wrapper });

    try {
      await harness.mount();
      await harness.waitFor((state) => state.skillSurfaceError !== null);

      await harness.update({ ...props, runtimeReadinessState: "checking" });

      expect(harness.getLatest().skillSurfaceError).toBeNull();
      expect(harness.getLatest().retrySkills).toBeNull();
      expect(loadRepoRuntimeCatalog).toHaveBeenCalledTimes(1);
    } finally {
      await harness.unmount();
    }
  });

  test("drops retained skill mentions after a failed background refresh", async () => {
    const history: AgentSessionHistoryMessage[] = [
      {
        messageId: "user-skill-1",
        role: "user",
        timestamp: "2026-07-27T10:00:00.000Z",
        text: "/grill-me",
        displayParts: [{ kind: "text", text: "/grill-me" }],
        state: "read",
        parts: [],
      },
    ];
    const readSessionHistory = mock(async () => history);
    let rejectRefresh: ((reason: Error) => void) | undefined;
    const refresh = new Promise<AgentRuntimeCatalog>((_resolve, reject) => {
      rejectRefresh = reject;
    });
    const catalogRequests = [
      Promise.resolve(
        createRuntimeCatalogFixture({
          skills: { skills: [{ id: "grill-me", name: "grill-me", path: "grill-me" }] },
        }),
      ),
      refresh,
    ];
    const loadRepoRuntimeCatalog = mock(() => {
      const request = catalogRequests.shift();
      if (!request) {
        throw new Error("unexpected catalog request");
      }
      return request;
    });
    const connection = createTestClientConnection();
    const queryClient = connection.queryClient;
    queryClient.setQueryData(
      settingsSnapshotQueryOptions().queryKey,
      createSettingsSnapshotFixture(),
    );
    const wrapper = ({ children }: PropsWithChildren) => (
      <ClientConnectionProvider connection={connection}>
        <HostRuntimeStatusContext value={readyRuntimeStatus}>
          <RuntimeDefinitionsContext.Provider
            value={createRuntimeDefinitionsContextValue({ loadRepoRuntimeCatalog })}
          >
            <AgentOperationsContext.Provider
              value={operations(async () => null, readSessionHistory)}
            >
              <HistoryOwner>{children}</HistoryOwner>
            </AgentOperationsContext.Provider>
          </RuntimeDefinitionsContext.Provider>
        </HostRuntimeStatusContext>
      </ClientConnectionProvider>
    );
    const harness = createHookHarness(
      useRuntimeTranscriptSessionHistory,
      {
        isOpen: true,
        workspaceId: "workspace-1",
        target: {
          runnerId: TEST_RUNNER_ID,
          externalSessionId: "claude-thread",
          runtimeKind: "claude",
          workingDirectory: "/repo/worktree",
        },
        runtimeReadinessState: "ready" as const,
        liveSession: null,
      },
      { wrapper },
    );
    const catalogKey = runtimeCatalogQueryKeys.catalog({
      runnerId: TEST_RUNNER_ID,
      workspaceId: "workspace-1",
      runtimeKind: "claude",
      workingDirectory: "/repo/worktree",
    });
    const messageHasSkillMention = (): boolean => {
      const item = harness.getLatest().session?.messages.items[0];
      return (
        item?.meta?.kind === "user" &&
        item.meta.parts?.some((part) => part.kind === "skill_mention") === true
      );
    };

    try {
      await harness.mount();
      await harness.waitFor(() => messageHasSkillMention());

      await harness.run(() => {
        void queryClient.invalidateQueries({ queryKey: catalogKey, exact: true });
      });
      await harness.waitFor(
        () => queryClient.getQueryState(catalogKey)?.fetchStatus === "fetching",
      );
      expect(messageHasSkillMention()).toBe(true);

      rejectRefresh?.(new Error("catalog offline"));
      await harness.waitFor((state) => state.skillSurfaceError === "catalog offline");

      expect(messageHasSkillMention()).toBe(false);
    } finally {
      await harness.unmount();
    }
  });

  test("does not request history again after it is loaded", async () => {
    const readSessionHistory = mock(async () => []);
    const loadHistory = mock(async () => null);
    const harness = createHarness(
      session({
        historyLoadState: "loaded",
        sessionAssociation: {
          kind: "workflow",
          workspaceId: "workspace-1",
          taskId: "task-1",
          role: "build",
        },
      }),
      readSessionHistory,
      undefined,
      loadHistory,
    );

    try {
      await harness.mount();
      expect(readSessionHistory).not.toHaveBeenCalled();
      expect(loadHistory).not.toHaveBeenCalled();
      expect(harness.getLatest().transcriptState).toEqual({ kind: "visible" });
    } finally {
      await harness.unmount();
    }
  });

  test("resolves subagent model over compact paged remote hosts without sticking in loading", async () => {
    const readSessionHistory = mock(async () => {
      throw new Error("Expected paged history read on compact-pages capable host");
    });
    const readSessionHistoryPage = mock(async () => ({
      messages: [
        {
          messageId: "assistant-sub-1",
          role: "assistant" as const,
          timestamp: "2026-12-20T08:00:00.000Z",
          text: "Subagent answer",
          model: { providerId: "anthropic", modelId: "claude-sonnet-4" },
          parts: [],
        },
      ],
      hasEarlier: false,
      totalMessages: 1,
    }));
    const connection = createTestClientConnection({
      host: createTestHostConnection({
        hasCapability: (capability) => capability === REMOTE_COMPACT_HISTORY_PAGES_CAPABILITY,
      }),
    });
    connection.queryClient.setQueryData(
      settingsSnapshotQueryOptions().queryKey,
      createSettingsSnapshotFixture(),
    );
    const sessionsStore = createAgentSessionsStore("workspace-1");
    const wrapper = ({ children }: PropsWithChildren) => (
      <ClientConnectionProvider connection={connection}>
        <HostRuntimeStatusContext value={readyRuntimeStatus}>
          <RuntimeDefinitionsContext.Provider value={createRuntimeDefinitionsContextValue()}>
            <AgentSessionsContext.Provider value={sessionsStore}>
              <AgentOperationsContext.Provider
                value={{
                  ...operations(async () => null, readSessionHistory),
                  readSessionHistoryPage,
                }}
              >
                <HistoryOwner>{children}</HistoryOwner>
              </AgentOperationsContext.Provider>
            </AgentSessionsContext.Provider>
          </RuntimeDefinitionsContext.Provider>
        </HostRuntimeStatusContext>
      </ClientConnectionProvider>
    );
    const harness = createHookHarness(
      useSubagentModel,
      {
        runnerId: TEST_RUNNER_ID,
        externalSessionId: "subagent-paged-thread",
        runtimeKind: "opencode" as const,
        workingDirectory: "/repo/worktree",
        sessionScope: { kind: "repository" as const, workspaceId: "workspace-1" },
      },
      { wrapper },
    );

    try {
      await harness.mount();
      await harness.waitFor((state) => "model" in state);
      expect(harness.getLatest()).toEqual({
        model: { providerId: "anthropic", modelId: "claude-sonnet-4" },
      });
      expect(readSessionHistoryPage).toHaveBeenCalledTimes(1);
      expect(readSessionHistory).not.toHaveBeenCalled();
    } finally {
      await harness.unmount();
    }
  });

  test("preserves Codex subagent start and completion records that share a messageId in paged readonly history", async () => {
    const readSessionHistory = mock(async () => {
      throw new Error("Expected paged history read on compact-pages capable host");
    });
    const readSessionHistoryPage = mock(async (input: { beforeMessageId?: string | undefined }) => {
      if (input.beforeMessageId === "m-2") {
        return {
          messages: [
            {
              messageId: "sub-cross",
              role: "assistant" as const,
              timestamp: "2026-12-20T08:00:00.000Z",
              text: "",
              parts: [
                {
                  kind: "subagent" as const,
                  messageId: "sub-cross",
                  partId: "sub-cross-start",
                  correlationKey: "sub-cross",
                  externalSessionId: "child-cross",
                  status: "running" as const,
                  description: "Cross-page subagent",
                  startedAtMs: 1000,
                },
              ],
            },
          ],
          hasEarlier: false,
          totalMessages: 4,
        };
      }
      return {
        messages: [
          {
            messageId: "m-2",
            role: "user" as const,
            timestamp: "2026-12-20T08:01:00.000Z",
            text: "Run both subagents",
            displayParts: [],
            state: "read" as const,
            parts: [],
          },
          {
            messageId: "sub-same",
            role: "assistant" as const,
            timestamp: "2026-12-20T08:01:01.000Z",
            text: "",
            parts: [
              {
                kind: "subagent" as const,
                messageId: "sub-same",
                partId: "sub-same-start",
                correlationKey: "sub-same",
                externalSessionId: "child-same",
                status: "running" as const,
                description: "Same-page subagent",
                startedAtMs: 2000,
              },
            ],
          },
          {
            messageId: "sub-same",
            role: "assistant" as const,
            timestamp: "2026-12-20T08:01:05.000Z",
            text: "",
            parts: [
              {
                kind: "subagent" as const,
                messageId: "sub-same",
                partId: "sub-same-end",
                correlationKey: "sub-same",
                externalSessionId: "child-same",
                status: "completed" as const,
                endedAtMs: 3000,
              },
            ],
          },
          {
            messageId: "sub-cross",
            role: "assistant" as const,
            timestamp: "2026-12-20T08:01:06.000Z",
            text: "",
            parts: [
              {
                kind: "subagent" as const,
                messageId: "sub-cross",
                partId: "sub-cross-end",
                correlationKey: "sub-cross",
                externalSessionId: "child-cross",
                status: "completed" as const,
                endedAtMs: 4000,
              },
            ],
          },
        ],
        hasEarlier: true,
        nextBeforeMessageId: "m-2",
        totalMessages: 4,
      };
    });
    const connection = createTestClientConnection({
      host: createTestHostConnection({
        hasCapability: (capability) => capability === REMOTE_COMPACT_HISTORY_PAGES_CAPABILITY,
      }),
    });
    connection.queryClient.setQueryData(
      settingsSnapshotQueryOptions().queryKey,
      createSettingsSnapshotFixture(),
    );
    const wrapper = ({ children }: PropsWithChildren) => (
      <ClientConnectionProvider connection={connection}>
        <HostRuntimeStatusContext value={readyRuntimeStatus}>
          <RuntimeDefinitionsContext.Provider value={createRuntimeDefinitionsContextValue()}>
            <AgentOperationsContext.Provider
              value={{
                ...operations(async () => null, readSessionHistory),
                readSessionHistoryPage,
              }}
            >
              <HistoryOwner>{children}</HistoryOwner>
            </AgentOperationsContext.Provider>
          </RuntimeDefinitionsContext.Provider>
        </HostRuntimeStatusContext>
      </ClientConnectionProvider>
    );
    const harness = createHookHarness(
      useRuntimeTranscriptSessionHistory,
      {
        isOpen: true,
        workspaceId: "workspace-1",
        target: {
          runnerId: TEST_RUNNER_ID,
          externalSessionId: "codex-parent-paged",
          runtimeKind: "codex" as const,
          workingDirectory: "/repo/worktree",
          sessionScope: { kind: "repository" as const, workspaceId: "workspace-1" },
        },
        runtimeReadinessState: "ready" as const,
        liveSession: null,
      },
      { wrapper },
    );

    try {
      await harness.mount();
      await harness.waitFor((state) => state.session !== null);
      const initialSubagents =
        harness
          .getLatest()
          .session?.messages.items.filter((item) => item.meta?.kind === "subagent") ?? [];
      const samePage = initialSubagents.find(
        (item) => item.meta?.kind === "subagent" && item.meta.correlationKey === "sub-same",
      );
      expect(samePage?.meta?.kind).toBe("subagent");
      if (samePage?.meta?.kind === "subagent") {
        expect(samePage.meta.status).toBe("completed");
        expect(samePage.meta.description).toBe("Same-page subagent");
      }

      await harness.run((state) => {
        state.loadEarlierHistory?.();
      });
      await harness.waitFor((state) => state.session?.historyPagination?.hasEarlier === false);
      const afterEarlier =
        harness
          .getLatest()
          .session?.messages.items.filter((item) => item.meta?.kind === "subagent") ?? [];
      const crossPage = afterEarlier.find(
        (item) => item.meta?.kind === "subagent" && item.meta.correlationKey === "sub-cross",
      );
      expect(crossPage?.meta?.kind).toBe("subagent");
      if (crossPage?.meta?.kind === "subagent") {
        expect(crossPage.meta.status).toBe("completed");
        expect(crossPage.meta.description).toBe("Cross-page subagent");
        expect(crossPage.meta.startedAtMs).toBe(1000);
        expect(crossPage.meta.endedAtMs).toBe(4000);
      }
    } finally {
      await harness.unmount();
    }
  });

  test("applies coverage-aware freshness to paged readonly history", async () => {
    const readSessionHistory = mock(async () => {
      throw new Error("Expected paged history read on compact-pages capable host");
    });
    const pageFor = (text: string): AgentSessionHistoryPage => ({
      messages: [
        {
          messageId: `msg-${text}`,
          role: "assistant",
          timestamp: "2026-12-20T08:00:00.000Z",
          text,
          parts: [],
        },
      ],
      hasEarlier: false,
      totalMessages: 1,
    });
    const racedPage = Promise.withResolvers<AgentSessionHistoryPage>();
    let readCount = 0;
    const readSessionHistoryPage = mock(async (): Promise<AgentSessionHistoryPage> => {
      readCount += 1;
      if (readCount === 3) {
        return racedPage.promise;
      }
      return pageFor(`reply-${readCount}`);
    });
    const connection = createTestClientConnection({
      host: createTestHostConnection({
        hasCapability: (capability) => capability === REMOTE_COMPACT_HISTORY_PAGES_CAPABILITY,
      }),
    });
    connection.queryClient.setQueryData(
      settingsSnapshotQueryOptions().queryKey,
      createSettingsSnapshotFixture(),
    );
    const wrapper = ({ children }: PropsWithChildren) => (
      <ClientConnectionProvider connection={connection}>
        <HostRuntimeStatusContext value={readyRuntimeStatus}>
          <RuntimeDefinitionsContext.Provider value={createRuntimeDefinitionsContextValue()}>
            <AgentOperationsContext.Provider
              value={{
                ...operations(async () => null, readSessionHistory),
                readSessionHistoryPage,
              }}
            >
              <HistoryOwner>{children}</HistoryOwner>
            </AgentOperationsContext.Provider>
          </RuntimeDefinitionsContext.Provider>
        </HostRuntimeStatusContext>
      </ClientConnectionProvider>
    );
    const target = {
      runnerId: TEST_RUNNER_ID,
      externalSessionId: "paged-freshness-thread",
      runtimeKind: "opencode" as const,
      workingDirectory: "/repo/worktree",
      sessionScope: { kind: "repository" as const, workspaceId: "workspace-1" },
    };
    const props = (isOpen: boolean) => ({
      isOpen,
      workspaceId: "workspace-1",
      target,
      runtimeReadinessState: "ready" as const,
      liveSession: null,
    });
    const harness = createHookHarness(useRuntimeTranscriptSessionHistory, props(true), { wrapper });
    let observation:
      | ReturnType<ReturnType<typeof getSessionHistoryFreshnessTracker>["observeWorkspace"]>
      | undefined;

    try {
      // Without proven live coverage, reopening refetches instead of treating pages as fresh forever.
      await harness.mount();
      await harness.waitFor((state) => state.session?.messages.items[0]?.content === "reply-1");
      await harness.update(props(false));
      await harness.update(props(true));
      await harness.waitFor((state) => state.session?.messages.items[0]?.content === "reply-2");
      expect(readSessionHistoryPage).toHaveBeenCalledTimes(2);

      // Start live workspace observation covering the session.
      const scope = testRunnerWorkspace("workspace-1");
      const liveRef = {
        runnerId: TEST_RUNNER_ID,
        workspaceId: "workspace-1",
        runtimeKind: "opencode" as const,
        workingDirectory: "/repo/worktree",
        externalSessionId: "paged-freshness-thread",
      };
      observation = getSessionHistoryFreshnessTracker(connection.queryClient).observeWorkspace(
        scope,
      );
      observation.recordEvent(
        createLiveSnapshotEnvelope({
          sessions: [
            {
              ref: liveRef,
              activity: "idle",
              title: "Readonly chat",
              startedAt: "2026-12-20T08:00:00.000Z",
              pendingApprovals: [],
              pendingQuestions: [],
              contextUsage: null,
            },
          ],
        }),
      );

      // Reopen triggers read #3 (in-flight); a live event arrives before read #3 resolves.
      await harness.update(props(false));
      await harness.update(props(true));
      await harness.waitFor(() => readSessionHistoryPage.mock.calls.length === 3);
      observation.recordEvent({
        type: "transcript_event",
        sequence: 1,
        event: {
          type: "assistant_message",
          sessionRef: liveRef,
          externalSessionId: liveRef.externalSessionId,
          timestamp: "2026-12-20T08:00:05.000Z",
          messageId: "live-1",
          message: "Live update",
        },
      });
      await harness.run(() => {
        racedPage.resolve(pageFor("stale-raced-reply"));
      });
      await harness.waitFor(
        (state) => state.session?.messages.items[0]?.content === "stale-raced-reply",
      );

      // Because read #3 started before sequence 1, reopening must refetch fresh page #4.
      await harness.update(props(false));
      await harness.update(props(true));
      await harness.waitFor((state) => state.session?.messages.items[0]?.content === "reply-4");
      expect(readSessionHistoryPage).toHaveBeenCalledTimes(4);

      // With current proven coverage and no further events, reopening reuses cached page #4.
      await harness.update(props(false));
      await harness.update(props(true));
      await harness.waitFor((state) => state.session?.messages.items[0]?.content === "reply-4");
      expect(readSessionHistoryPage).toHaveBeenCalledTimes(4);
    } finally {
      observation?.close();
      await harness.unmount();
    }
  });

  test("keeps authoritative empty live questions, blocks earlier fetch during tail refetch, and exposes refresh retry on error", async () => {
    const readSessionHistory = mock(async () => {
      throw new Error("Expected paged history read on compact-pages capable host");
    });
    const staleQuestion = {
      requestId: "q-stale",
      blocking: false,
      questions: [
        {
          header: "Env",
          question: "Which env?",
          options: [{ label: "Dev", description: "Dev" }],
        },
      ],
    };
    const tailRefetch = Promise.withResolvers<AgentSessionHistoryPage>();
    let tailCallCount = 0;
    const readSessionHistoryPage = mock(
      async (input: { beforeMessageId?: string | undefined }): Promise<AgentSessionHistoryPage> => {
        if (input.beforeMessageId === "m-3") {
          return {
            messages: [
              {
                messageId: "m-1",
                role: "assistant",
                timestamp: "2026-12-20T08:00:00.000Z",
                text: "Earlier",
                parts: [],
              },
            ],
            hasEarlier: false,
            totalMessages: 2,
          };
        }
        tailCallCount += 1;
        if (tailCallCount === 1) {
          return {
            messages: [
              {
                messageId: "m-3",
                role: "assistant",
                timestamp: "2026-12-20T08:01:00.000Z",
                text: "Initial tail",
                parts: [],
              },
            ],
            hasEarlier: true,
            nextBeforeMessageId: "m-3",
            totalMessages: 2,
            pendingQuestions: [staleQuestion],
          };
        }
        if (tailCallCount === 2) {
          return tailRefetch.promise;
        }
        throw new Error("Refresh failed");
      },
    );
    const connection = createTestClientConnection({
      host: createTestHostConnection({
        hasCapability: (capability) => capability === REMOTE_COMPACT_HISTORY_PAGES_CAPABILITY,
      }),
    });
    connection.queryClient.setQueryData(
      settingsSnapshotQueryOptions().queryKey,
      createSettingsSnapshotFixture(),
    );
    const wrapper = ({ children }: PropsWithChildren) => (
      <ClientConnectionProvider connection={connection}>
        <HostRuntimeStatusContext value={readyRuntimeStatus}>
          <RuntimeDefinitionsContext.Provider value={createRuntimeDefinitionsContextValue()}>
            <AgentOperationsContext.Provider
              value={{
                ...operations(async () => null, readSessionHistory),
                readSessionHistoryPage,
              }}
            >
              <HistoryOwner>{children}</HistoryOwner>
            </AgentOperationsContext.Provider>
          </RuntimeDefinitionsContext.Provider>
        </HostRuntimeStatusContext>
      </ClientConnectionProvider>
    );
    const live = session({ runtimeKind: "opencode", externalSessionId: "paged-edge-thread" });
    const target = {
      runnerId: TEST_RUNNER_ID,
      externalSessionId: "paged-edge-thread",
      runtimeKind: "opencode" as const,
      workingDirectory: "/repo/worktree",
      sessionScope: { kind: "repository" as const, workspaceId: "workspace-1" },
    };
    const props = (isOpen: boolean) => ({
      isOpen,
      workspaceId: "workspace-1",
      target,
      runtimeReadinessState: "ready" as const,
      liveSession: live,
    });
    const harness = createHookHarness(useRuntimeTranscriptSessionHistory, props(true), { wrapper });

    try {
      await harness.mount();
      await harness.waitFor(
        (state) => state.session?.messages.items[0]?.content === "Initial tail",
      );
      // Authoritative empty live pendingQuestions is preserved despite stale page pendingQuestions.
      expect(harness.getLatest().session?.pendingQuestions).toEqual([]);

      // Reopen triggers tail refetch #2 (no proven coverage). Calling loadEarlierHistory while
      // tail refetch is active must not cancel or discard the fresh tail.
      await harness.update(props(false));
      await harness.update(props(true));
      await harness.waitFor(() => tailCallCount === 2);
      await harness.run((state) => {
        state.loadEarlierHistory?.();
      });
      await harness.run(() => {
        tailRefetch.resolve({
          messages: [
            {
              messageId: "m-5",
              role: "assistant",
              timestamp: "2026-12-20T08:02:00.000Z",
              text: "Fresh tail",
              parts: [],
            },
          ],
          hasEarlier: false,
          totalMessages: 2,
        });
      });
      await harness.waitFor((state) => state.session?.messages.items[0]?.content === "Fresh tail");

      // Reopen triggers tail refetch #3 which fails: cached messages stay visible with the failure and its retry.
      await harness.update(props(false));
      await harness.update(props(true));
      await harness.waitFor((state) => state.retryHistory !== null);
      expect(harness.getLatest().session?.messages.items[0]?.content).toBe("Fresh tail");
      expect(harness.getLatest().transcriptState).toMatchObject({
        kind: "visible",
        historyFailure: { detail: "Refresh failed" },
      });
    } finally {
      await harness.unmount();
    }
  });

  test("preserves unchanged tail message references when prepending an earlier page in paged readonly history", async () => {
    const readSessionHistory = mock(async () => {
      throw new Error("Expected paged history read on compact-pages capable host");
    });
    const readSessionHistoryPage = mock(
      async (input: { beforeMessageId?: string | undefined }): Promise<AgentSessionHistoryPage> => {
        if (input.beforeMessageId === "m-2") {
          return {
            messages: [
              {
                messageId: "m-1",
                role: "assistant",
                timestamp: "2026-12-20T08:00:00.000Z",
                text: "Earlier message",
                parts: [],
              },
            ],
            hasEarlier: false,
            totalMessages: 3,
          };
        }
        return {
          messages: [
            {
              messageId: "m-2",
              role: "user",
              timestamp: "2026-12-20T08:01:00.000Z",
              text: "Middle message",
              displayParts: [],
              state: "read",
              parts: [],
            },
            {
              messageId: "m-3",
              role: "assistant",
              timestamp: "2026-12-20T08:02:00.000Z",
              text: "Tail message",
              parts: [],
            },
          ],
          hasEarlier: true,
          nextBeforeMessageId: "m-2",
          totalMessages: 3,
        };
      },
    );
    const connection = createTestClientConnection({
      host: createTestHostConnection({
        hasCapability: (capability) => capability === REMOTE_COMPACT_HISTORY_PAGES_CAPABILITY,
      }),
    });
    connection.queryClient.setQueryData(
      settingsSnapshotQueryOptions().queryKey,
      createSettingsSnapshotFixture(),
    );
    const wrapper = ({ children }: PropsWithChildren) => (
      <ClientConnectionProvider connection={connection}>
        <HostRuntimeStatusContext value={readyRuntimeStatus}>
          <RuntimeDefinitionsContext.Provider value={createRuntimeDefinitionsContextValue()}>
            <AgentOperationsContext.Provider
              value={{
                ...operations(async () => null, readSessionHistory),
                readSessionHistoryPage,
              }}
            >
              <HistoryOwner>{children}</HistoryOwner>
            </AgentOperationsContext.Provider>
          </RuntimeDefinitionsContext.Provider>
        </HostRuntimeStatusContext>
      </ClientConnectionProvider>
    );
    const harness = createHookHarness(
      useRuntimeTranscriptSessionHistory,
      {
        isOpen: true,
        workspaceId: "workspace-1",
        target: {
          runnerId: TEST_RUNNER_ID,
          externalSessionId: "paged-stable-tail-refs",
          runtimeKind: "opencode" as const,
          workingDirectory: "/repo/worktree",
          sessionScope: { kind: "repository" as const, workspaceId: "workspace-1" },
        },
        runtimeReadinessState: "ready" as const,
        liveSession: null,
      },
      { wrapper },
    );

    try {
      await harness.mount();
      await harness.waitFor((state) => state.session?.messages.items.length === 2);
      const tailBefore = harness.getLatest().session!.messages.items[1];
      const middleBefore = harness.getLatest().session!.messages.items[0];

      await harness.run((state) => {
        state.loadEarlierHistory?.();
      });
      await harness.waitFor((state) => state.session?.messages.items.length === 3);

      const itemsAfter = harness.getLatest().session!.messages.items;
      expect(itemsAfter.map((item) => item.id)).toEqual(["m-1", "m-2", "m-3"]);
      expect(itemsAfter[1]).toBe(middleBefore);
      expect(itemsAfter[2]).toBe(tailBefore);
    } finally {
      await harness.unmount();
    }
  });
});
