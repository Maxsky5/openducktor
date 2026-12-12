import { describe, expect, test } from "bun:test";
import { AgentRuntimeTestAdapter } from "../../../test-support/agent-runtime-test-adapter";
import type { SessionRef } from "@openducktor/core";
import { agentSessionIdentityKey } from "../../../lib/agent-session-identity";
import { createAgentSessionsStore } from "../../agent-sessions-store";
import { replaceAgentSession } from "../../agent-session-collection";
import {
  findSessionMessageForTest,
  lastSessionMessageForTest,
} from "../../../test-support/session-message-test-helpers";
import type { AgentSessionIdentity, AgentSessionState } from "../../../types/agent-orchestrator";
import {
  createSessionUpdater,
  listenToAgentSessionEvents,
  type SessionEvent,
} from "../events/session-events-test-harness";
import { historyToChatMessages } from "../support/session-history-chat-messages";
import { createSessionTurnMetadata } from "../support/session-turn-metadata";
import { createTaskCardFixture } from "../test-utils";
import {
  buildSession,
  createSessionActions,
  createSessionsRef,
  createSessionTurnStateFixture,
  getSession,
} from "./session-actions.test-helpers";
import { TEST_RUNNER_ID } from "../../../test-support/runner-fixture";
import { getToolLifecyclePhase } from "../../messages/tool-lifecycle";

const runningBashToolMessage = () => ({
  id: "bash-running",
  role: "tool" as const,
  content: "Tool Bash running...",
  timestamp: "2026-02-22T08:00:09.000Z",
  meta: {
    kind: "tool" as const,
    partId: "part-bash-running",
    callId: "call-bash-running",
    tool: "Bash",
    toolType: "bash" as const,
    status: "running" as const,
  },
});

// A user stop ends the turn, so a command that still runs must not stay running.
const expectBashToolCancelled = (session: AgentSessionState | undefined) => {
  const message = session
    ? findSessionMessageForTest(session, (candidate) => candidate.id === "bash-running")
    : undefined;
  if (message?.meta?.kind !== "tool") throw new Error("Expected the Bash tool message");
  expect(getToolLifecyclePhase(message.meta)).toBe("cancelled");
};

describe("agent-orchestrator/handlers/session-actions stop", () => {
  test.each(["before", "after"])(
    "keeps one native interruption notice when it arrives %s the stop reply",
    async (order) => {
      const adapter = new AgentRuntimeTestAdapter();
      let listener: ((event: SessionEvent) => void) | undefined;
      adapter.subscribeEvents = async (_ref, handler) => {
        listener = handler;
        return () => {};
      };
      const sessionsRef = createSessionsRef([
        buildSession({
          status: "running",
          pendingQuestions: [{ requestId: "form-1", questions: [] }],
          messages: [
            {
              id: "previous-stop",
              role: "system",
              content: "Session stopped at your request.",
              timestamp: "2026-02-22T08:00:01.000Z",
              meta: {
                kind: "session_notice",
                tone: "cancelled",
                reason: "user_stopped",
                title: "Stopped",
              },
            },
            {
              id: "user-1",
              role: "user",
              content: "Ask a question",
              timestamp: "2026-02-22T08:00:02.000Z",
            },
          ],
        }),
      ]);
      const updateSession = createSessionUpdater(sessionsRef);
      const unsubscribe = await listenToAgentSessionEvents({
        adapter,
        sessionsRef,
        updateSession,
        resolveTurnDurationMs: () => undefined,
        clearTurnDuration: () => {},
      });
      const interruption: SessionEvent = {
        type: "session_idle",
        externalSessionId: "session-1",
        timestamp: "2026-02-22T08:00:10.000Z",
        interruption: { messageId: "native-stop", message: "Turn interrupted." },
      };
      adapter.stopSession = async () => {
        if (order === "before") listener!(interruption);
      };
      const actions = createSessionActions({ adapter, sessionsRef, updateSession });
      try {
        await actions.stopAgentSession(getSession(sessionsRef));
        if (order === "after") listener!(interruption);
        listener!(interruption);
        const stopped = getSession(sessionsRef);
        expect(stopped).toMatchObject({
          status: "stopped",
          stopRequestedAt: null,
          pendingQuestions: [],
          pendingApprovals: [],
        });
        expect(stopped.messages.items.map((message) => message.id)).toEqual([
          "previous-stop",
          "user-1",
          "native-stop",
        ]);
        const notice = lastSessionMessageForTest(stopped)!;
        expect(notice).toEqual({
          id: "native-stop",
          role: "system",
          content: "Turn interrupted.",
          timestamp: interruption.timestamp,
          meta: {
            kind: "session_notice",
            tone: "cancelled",
            reason: "session_interrupted",
            title: "Interrupted",
          },
        });
        expect(
          historyToChatMessages(
            [
              {
                messageId: "native-stop",
                role: "system",
                timestamp: interruption.timestamp,
                text: "Turn interrupted.",
                parts: [],
                notice: { tone: "cancelled", reason: "session_interrupted", title: "Interrupted" },
              },
            ],
            { role: "build" },
          ),
        ).toEqual([notice]);
      } finally {
        unsubscribe();
      }
    },
  );
  test("an old stop result does not stop a new execution episode", async () => {
    const entered = Promise.withResolvers<void>();
    const finish = Promise.withResolvers<void>();
    const adapter = new AgentRuntimeTestAdapter();
    adapter.stopSession = () => {
      entered.resolve();
      return finish.promise;
    };
    const sessionsRef = createSessionsRef([
      buildSession({ status: "running", executionEpisodeId: "old" }),
    ]);
    const actions = createSessionActions({ adapter, sessionsRef });
    const stopping = actions.stopAgentSession(getSession(sessionsRef));
    await entered.promise;
    sessionsRef.current = replaceAgentSession(sessionsRef.current, {
      ...getSession(sessionsRef),
      status: "running",
      executionEpisodeId: "new",
      pendingQuestions: [{ requestId: "answer", questions: [] }],
    });
    finish.resolve();
    await stopping;
    expect(getSession(sessionsRef)).toMatchObject({
      status: "running",
      executionEpisodeId: "new",
      pendingQuestions: [{ requestId: "answer", questions: [] }],
    });
  });
  test("stops a workspace-scoped planner session and clears pending state", async () => {
    const adapter = new AgentRuntimeTestAdapter();
    const stopTargets: SessionRef[] = [];
    adapter.stopSession = async (target) => {
      stopTargets.push(target);
    };

    const sessionsRef = createSessionsRef([
      buildSession({
        sessionAssociation: {
          kind: "workflow",
          workspaceId: "workspace-1",
          taskId: "task-1",
          role: "planner",
        },
        workingDirectory: "/tmp/repo",
        runtimeStatusMessage: "Safety buffering",
        pendingApprovals: [
          {
            requestId: "perm-1",
            requestType: "permission_grant" as const,
            title: `Approve permission: ${"read"}`,
            summary: `Approval request for ${"read"}.`,
            affectedPaths: ["*"],
            action: { name: "read" },
            mutation: "read_only" as const,
            supportedReplyOutcomes: [
              "approve_once" as const,
              "approve_session" as const,
              "reject" as const,
            ],
          },
        ],
        pendingQuestions: [
          {
            requestId: "question-1",
            questions: [
              {
                header: "Confirm",
                question: "Confirm",
                options: [],
                multiple: false,
                custom: false,
              },
            ],
          },
        ],
      }),
    ]);
    const actions = createSessionActions({
      adapter,
      sessionsRef,
    });

    await actions.stopAgentSession(getSession(sessionsRef));
    expect(stopTargets).toEqual([
      {
        runnerId: TEST_RUNNER_ID,
        workspaceId: "workspace-1",
        runtimeKind: "opencode",
        workingDirectory: "/tmp/repo",
        externalSessionId: "session-1",
      },
    ]);
    expect(getSession(sessionsRef)?.status).toBe("stopped");
    expect(getSession(sessionsRef)?.runtimeStatusMessage).toBeNull();
    expect(getSession(sessionsRef)?.pendingApprovals).toHaveLength(0);
    expect(getSession(sessionsRef)?.pendingQuestions).toHaveLength(0);
  });

  test("keeps session active when authoritative session stop fails", async () => {
    const adapter = new AgentRuntimeTestAdapter();
    const originalStopSession = adapter.stopSession;
    let localStopCalls = 0;
    adapter.stopSession = async () => {
      localStopCalls += 1;
      throw new Error("build stop failed");
    };
    const sessionsRef = createSessionsRef([
      buildSession({
        pendingApprovals: [
          {
            requestId: "perm-1",
            requestType: "permission_grant" as const,
            title: `Approve permission: ${"read"}`,
            summary: `Approval request for ${"read"}.`,
            affectedPaths: ["*"],
            action: { name: "read" },
            mutation: "read_only" as const,
            supportedReplyOutcomes: [
              "approve_once" as const,
              "approve_session" as const,
              "reject" as const,
            ],
          },
        ],
        pendingQuestions: [
          {
            requestId: "question-1",
            questions: [
              {
                header: "Confirm",
                question: "Confirm",
                options: [],
                multiple: false,
                custom: false,
              },
            ],
          },
        ],
      }),
    ]);
    const sessionKey = agentSessionIdentityKey(getSession(sessionsRef));
    const sessionTurnState = createSessionTurnStateFixture();
    sessionTurnState.turnMetadata.recordModel(sessionKey, null);

    const actions = createSessionActions({
      adapter,
      sessionsRef,
      taskRef: { current: [] },
      sessionTurnState: sessionTurnState.sessionTurnState,
    });

    try {
      await expect(actions.stopAgentSession(getSession(sessionsRef))).rejects.toThrow(
        "Failed to stop session 'session-1': build stop failed",
      );
      expect(localStopCalls).toBe(1);
      expect(sessionTurnState.turnMetadata.readModel(sessionKey)).toBeNull();
      expect(getSession(sessionsRef)?.status).toBe("running");
      expect(getSession(sessionsRef)?.stopRequestedAt).toBeNull();
      expect(getSession(sessionsRef)?.pendingApprovals).toHaveLength(1);
      expect(getSession(sessionsRef)?.pendingQuestions).toHaveLength(1);
    } finally {
      adapter.stopSession = originalStopSession;
    }
  });

  test("keeps terminal event state when the host stop later fails", async () => {
    const adapter = new AgentRuntimeTestAdapter();
    const session = buildSession();
    const sessionsRef = createSessionsRef([session]);
    const sessionsStore = createAgentSessionsStore("/tmp/repo");
    sessionsStore.replaceSession(session);
    adapter.stopSession = async () => {
      sessionsStore.updateSession(session, (current) => ({
        ...current,
        status: "stopped",
        stopRequestedAt: null,
      }));
      throw new Error("stop failed after terminal event");
    };
    const actions = createSessionActions({
      adapter,
      sessionsRef,
      readSessionSnapshot: sessionsStore.getSessionSnapshot,
      updateSession: sessionsStore.updateSession,
    });

    await expect(actions.stopAgentSession(session)).rejects.toThrow(
      "Failed to stop session 'session-1': stop failed after terminal event",
    );

    expect(sessionsStore.getSessionSnapshot(session)?.status).toBe("stopped");
  });

  test("records stop intent before awaiting authoritative session stop", async () => {
    const adapter = new AgentRuntimeTestAdapter();
    const stopDeferred = Promise.withResolvers<void>();
    adapter.stopSession = async () => {
      await stopDeferred.promise;
    };
    const sessionsRef = createSessionsRef([
      buildSession({
        sessionAssociation: {
          kind: "workflow",
          workspaceId: "workspace-1",
          taskId: "task-1",
          role: "build",
        },
      }),
    ]);
    const actions = createSessionActions({
      adapter,
      sessionsRef,
      taskRef: { current: [] },
    });

    const stopPromise = actions.stopAgentSession(getSession(sessionsRef));
    await Promise.resolve();

    expect(getSession(sessionsRef)?.stopRequestedAt).toBeString();
    expect(getSession(sessionsRef)?.status).toBe("running");

    stopDeferred.resolve();
    await stopPromise;

    expect(getSession(sessionsRef)?.stopRequestedAt).toBeNull();
    expect(getSession(sessionsRef)?.status).toBe("stopped");
  });

  test("preserves the user-stopped notice when local stop emits session_finished", async () => {
    const adapter = new AgentRuntimeTestAdapter();
    const originalSubscribeEvents = adapter.subscribeEvents;
    const originalStopSession = adapter.stopSession;
    let sessionEventListener: Parameters<AgentRuntimeTestAdapter["subscribeEvents"]>[1] | null =
      null;
    adapter.subscribeEvents = async (_externalSessionId, listener) => {
      sessionEventListener = listener;
      return () => {
        sessionEventListener = null;
      };
    };

    const session = buildSession({
      sessionAssociation: {
        kind: "workflow",
        workspaceId: "workspace-1",
        taskId: "task-1",
        role: "build",
      },
      messages: [
        {
          id: "tool-running",
          role: "tool",
          content: "Tool todowrite running...",
          timestamp: "2026-02-22T08:00:08.000Z",
          meta: {
            kind: "tool",
            partId: "part-tool-running",
            callId: "call-tool-running",
            tool: "todowrite",
            toolType: "todo",
            status: "running",
          },
        },
        runningBashToolMessage(),
      ],
      pendingApprovals: [
        {
          requestId: "perm-1",
          requestType: "permission_grant" as const,
          title: `Approve permission: ${"read"}`,
          summary: `Approval request for ${"read"}.`,
          affectedPaths: ["*"],
          action: { name: "read" },
          mutation: "read_only" as const,
          supportedReplyOutcomes: [
            "approve_once" as const,
            "approve_session" as const,
            "reject" as const,
          ],
        },
      ],
    });
    const sessionsRef = createSessionsRef([session]);
    const sessionsStore = createAgentSessionsStore("/tmp/repo");
    sessionsStore.replaceSession(session);
    const updateSession = (
      identity: AgentSessionIdentity,
      updater: (current: AgentSessionState) => AgentSessionState,
    ) => sessionsStore.updateSession(identity, updater);

    const unsubscribe = await listenToAgentSessionEvents({
      adapter,
      sessionsRef,
      sessionRef: {
        externalSessionId: "session-1",
        runnerId: TEST_RUNNER_ID,
        workspaceId: "workspace-1",
        runtimeKind: "opencode",
        workingDirectory: "/tmp/repo",
        runtimePolicy: { kind: "opencode" },
      },
      turnMetadata: createSessionTurnMetadata(),
      readSession: sessionsStore.getSessionSnapshot,
      ensureSession: (identity, createSession) => {
        const current = sessionsStore.getSessionSnapshot(identity);
        if (current) {
          return current;
        }
        const nextSession = createSession();
        sessionsStore.replaceSession(nextSession);
        return nextSession;
      },
      updateSession,
      updateSessionTodos: () => {},
      isSessionObserved: (identity) => identity.externalSessionId === "session-1",
      buildReadOnlyApprovalRejectionMessage: async () => "Rejected by read-only policy.",
      recordTurnActivityTimestamp: () => {},
      recordTurnUserMessageTimestamp: () => {},
      resolveTurnDurationMs: () => undefined,
      clearTurnDuration: () => {},
      readOnlyApprovalAutoRejectSafe: false,
    });

    adapter.stopSession = async (sessionRef) => {
      sessionEventListener?.({
        type: "session_finished",
        externalSessionId: sessionRef.externalSessionId,
        timestamp: "2026-02-22T08:00:10.000Z",
        message: "Session stopped",
      });
    };

    const actions = createSessionActions({
      adapter,
      sessionsRef,
      taskRef: { current: [] },
      readSessionSnapshot: sessionsStore.getSessionSnapshot,
      updateSession,
    });

    try {
      await actions.stopAgentSession(session);

      const stoppedSession = sessionsStore.getSessionSnapshot(session);
      if (!stoppedSession) {
        throw new Error("Expected stopped session");
      }
      const lastMessage = lastSessionMessageForTest(stoppedSession);
      expect(lastMessage?.content).toBe("Session stopped at your request.");
      expect(lastMessage?.meta).toEqual({
        kind: "session_notice",
        tone: "cancelled",
        reason: "user_stopped",
        title: "Stopped",
      });
      const toolMessage = findSessionMessageForTest(
        stoppedSession,
        (message) => message.id === "tool-running",
      );
      expect(toolMessage?.meta?.kind).toBe("tool");
      if (toolMessage?.meta?.kind !== "tool") {
        throw new Error("Expected tool metadata");
      }
      expect(toolMessage.meta.status).toBe("error");
      expect(toolMessage.meta.error).toBe("Session stopped at your request.");
      expectBashToolCancelled(stoppedSession);
      expect(stoppedSession.status).toBe("stopped");
      expect(stoppedSession.stopRequestedAt).toBeNull();
    } finally {
      adapter.subscribeEvents = originalSubscribeEvents;
      adapter.stopSession = originalStopSession;
      unsubscribe();
    }
  });

  test("appends the user-stopped notice when authoritative stop has no local runtime event", async () => {
    const adapter = new AgentRuntimeTestAdapter();
    const originalStopSession = adapter.stopSession;
    let localStopCalls = 0;
    adapter.stopSession = async () => {
      localStopCalls += 1;
    };

    const sessionsRef = createSessionsRef([
      buildSession({
        runtimeKind: "codex",
        sessionAssociation: {
          kind: "workflow",
          workspaceId: "workspace-1",
          taskId: "task-1",
          role: "build",
        },
        messages: [
          {
            id: "tool-running",
            role: "tool",
            content: "Tool todowrite running...",
            timestamp: "2026-02-22T08:00:08.000Z",
            meta: {
              kind: "tool",
              partId: "part-tool-running",
              callId: "call-tool-running",
              tool: "todowrite",
              toolType: "todo",
              status: "running",
            },
          },
          runningBashToolMessage(),
        ],
      }),
    ]);

    const actions = createSessionActions({
      adapter,
      sessionsRef,
      taskRef: { current: [] },
    });

    try {
      await actions.stopAgentSession(getSession(sessionsRef));

      expect(localStopCalls).toBe(1);
      const lastMessage = lastSessionMessageForTest(getSession(sessionsRef));
      expect(lastMessage?.content).toBe("Session stopped at your request.");
      expect(lastMessage?.meta).toEqual({
        kind: "session_notice",
        tone: "cancelled",
        reason: "user_stopped",
        title: "Stopped",
      });
      const toolMessage = findSessionMessageForTest(
        getSession(sessionsRef),
        (message) => message.id === "tool-running",
      );
      expect(toolMessage?.meta?.kind).toBe("tool");
      if (toolMessage?.meta?.kind !== "tool") {
        throw new Error("Expected tool metadata");
      }
      expect(toolMessage.meta.status).toBe("error");
      expect(toolMessage.meta.error).toBe("Session stopped at your request.");
      expectBashToolCancelled(getSession(sessionsRef));
      expect(getSession(sessionsRef)?.status).toBe("stopped");
      expect(getSession(sessionsRef)?.stopRequestedAt).toBeNull();
    } finally {
      adapter.stopSession = originalStopSession;
    }
  });

  test("clears renderer turn state after the host stop succeeds", async () => {
    const adapter = new AgentRuntimeTestAdapter();
    const callOrder: string[] = [];
    adapter.stopSession = async () => {
      callOrder.push("host-stop");
    };

    const sessionsRef = createSessionsRef([buildSession()]);
    const sessionKey = agentSessionIdentityKey(getSession(sessionsRef));
    const sessionTurnState = createSessionTurnStateFixture();
    sessionTurnState.assistantTurnTiming.recordTurnUserMessageTimestamp(sessionKey, 1);
    sessionTurnState.turnMetadata.recordModel(sessionKey, null);

    const actions = createSessionActions({
      adapter,
      sessionsRef,
      taskRef: { current: [] },
      sessionTurnState: sessionTurnState.sessionTurnState,
    });

    await expect(actions.stopAgentSession(getSession(sessionsRef))).resolves.toBeUndefined();
    expect(callOrder).toEqual(["host-stop"]);
    expect(
      sessionTurnState.assistantTurnTiming.readTurnUserMessageStartedAtMs(sessionKey),
    ).toBeUndefined();
    expect(sessionTurnState.turnMetadata.readModel(sessionKey)).toBeUndefined();
    expect(getSession(sessionsRef)?.status).toBe("stopped");
  });

  test("stops shared-runtime qa sessions authoritatively without runId", async () => {
    const adapter = new AgentRuntimeTestAdapter();
    let buildStopCalls = 0;
    adapter.stopSession = async (target) => {
      buildStopCalls += 1;
      expect(target).toEqual({
        runnerId: TEST_RUNNER_ID,
        workspaceId: "workspace-1",
        runtimeKind: "opencode",
        workingDirectory: "/tmp/repo/worktree",
        externalSessionId: "session-1",
      });
    };

    const sessionsRef = createSessionsRef([
      buildSession({
        sessionAssociation: {
          kind: "workflow",
          workspaceId: "workspace-1",
          taskId: "task-1",
          role: "qa",
        },
      }),
    ]);

    const actions = createSessionActions({
      adapter,
      sessionsRef,
    });

    await actions.stopAgentSession(getSession(sessionsRef));
    expect(buildStopCalls).toBe(1);
    expect(getSession(sessionsRef)?.status).toBe("stopped");
  });

  test("refreshes task-owned state after the host stops the session", async () => {
    const adapter = new AgentRuntimeTestAdapter();

    const callOrder: string[] = [];
    adapter.stopSession = async () => {
      callOrder.push("stop-authoritative-session");
    };

    const sessionsRef = createSessionsRef([
      buildSession({
        pendingApprovals: [
          {
            requestId: "perm-1",
            requestType: "permission_grant" as const,
            title: `Approve permission: ${"read"}`,
            summary: `Approval request for ${"read"}.`,
            affectedPaths: ["*"],
            action: { name: "read" },
            mutation: "read_only" as const,
            supportedReplyOutcomes: [
              "approve_once" as const,
              "approve_session" as const,
              "reject" as const,
            ],
          },
        ],
        pendingQuestions: [
          {
            requestId: "question-1",
            questions: [
              {
                header: "Proceed",
                question: "Proceed?",
                options: [],
                multiple: false,
                custom: false,
              },
            ],
          },
        ],
      }),
    ]);

    const actions = createSessionActions({
      adapter,
      sessionsRef,
      taskRef: { current: [] },
      refreshTaskData: async () => {
        callOrder.push("refresh-task-data");
      },
      invalidateSessionStopQueries: async () => {
        callOrder.push("invalidate-stop-queries");
      },
    });

    const stopPromise = actions.stopAgentSession(getSession(sessionsRef));
    await Promise.resolve();

    expect(callOrder).toContain("stop-authoritative-session");
    expect(callOrder).not.toContain("force-read-model-refresh");

    await stopPromise;

    expect(callOrder).toContain("invalidate-stop-queries");
    expect(callOrder).toContain("refresh-task-data");
    expect(callOrder).not.toContain("force-read-model-refresh");
    expect(getSession(sessionsRef)?.status).toBe("stopped");
    expect(getSession(sessionsRef)?.pendingApprovals).toHaveLength(0);
    expect(getSession(sessionsRef)?.pendingQuestions).toHaveLength(0);
  });

  test("refreshes task-owned state after successful authoritative stop", async () => {
    const adapter = new AgentRuntimeTestAdapter();
    const refreshTaskDataCalls: Array<
      [import("@openducktor/contracts").WorkspaceRef, string | string[] | undefined]
    > = [];
    let loadSourceSessionCalls = 0;
    let stopCalls = 0;
    const invalidationCalls: Array<{
      workspaceId: string;
      taskId: string;
      runtimeKind?: string;
    }> = [];

    adapter.stopSession = async () => {
      stopCalls += 1;
    };

    const sessionsRef = createSessionsRef([
      buildSession({
        runtimeKind: "opencode",
      }),
    ]);

    const actions = createSessionActions({
      adapter,
      sessionsRef,
      taskRef: { current: [] },
      refreshTaskData: async (workspace, taskIdOrIds) => {
        refreshTaskDataCalls.push([workspace, taskIdOrIds]);
      },
      invalidateSessionStopQueries: async (input) => {
        invalidationCalls.push(input);
      },
    });

    await actions.stopAgentSession(getSession(sessionsRef));
    expect(stopCalls).toBe(1);
    expect(refreshTaskDataCalls).toEqual([[{ workspaceId: "workspace-1" }, "task-1"]]);
    expect(loadSourceSessionCalls).toBe(0);
    expect(invalidationCalls).toEqual([
      {
        workspaceId: "workspace-1",
        taskId: "task-1",
      },
    ]);
  });

  test("does not refresh task state for a repository session", async () => {
    const adapter = new AgentRuntimeTestAdapter();
    const stopTargets: SessionRef[] = [];
    adapter.stopSession = async (target) => {
      stopTargets.push(target);
    };
    const taskCalls: string[] = [];
    const sessionsRef = createSessionsRef([
      buildSession({
        sessionAssociation: { kind: "repository", workspaceId: "workspace-1" },
      }),
    ]);
    const actions = createSessionActions({
      adapter,
      sessionsRef,
      workspaceId: "active-workspace",
      refreshTaskData: async () => {
        taskCalls.push("refresh");
      },
      invalidateSessionStopQueries: async () => {
        taskCalls.push("invalidate");
      },
    });

    await actions.stopAgentSession(getSession(sessionsRef));

    expect(getSession(sessionsRef)?.status).toBe("stopped");
    expect(stopTargets).toEqual([
      {
        runnerId: TEST_RUNNER_ID,
        workspaceId: "active-workspace",
        runtimeKind: "opencode",
        workingDirectory: "/tmp/repo/worktree",
        externalSessionId: "session-1",
      },
    ]);
    expect(taskCalls).toEqual([]);
  });

  test("stops an unbound live session without task side effects", async () => {
    const adapter = new AgentRuntimeTestAdapter();
    const stopTargets: SessionRef[] = [];
    adapter.stopSession = async (target) => {
      stopTargets.push(target);
    };
    const taskCalls: string[] = [];
    const sessionsRef = createSessionsRef([
      buildSession({
        sessionAssociation: { kind: "unbound" },
        workingDirectory: "/tmp/repo/unbound-chat",
      }),
    ]);
    const actions = createSessionActions({
      adapter,
      sessionsRef,
      refreshTaskData: async () => {
        taskCalls.push("refresh");
      },
      invalidateSessionStopQueries: async () => {
        taskCalls.push("invalidate");
      },
    });

    await actions.stopAgentSession(getSession(sessionsRef));

    expect(stopTargets).toEqual([
      {
        runnerId: TEST_RUNNER_ID,
        workspaceId: "workspace-1",
        runtimeKind: "opencode",
        workingDirectory: "/tmp/repo/unbound-chat",
        externalSessionId: "session-1",
      },
    ]);
    expect(getSession(sessionsRef).status).toBe("stopped");
    expect(taskCalls).toEqual([]);
  });

  test("rejects a missing association before stopping the runtime", async () => {
    const adapter = new AgentRuntimeTestAdapter();
    let stopCalls = 0;
    adapter.stopSession = async () => {
      stopCalls += 1;
    };
    const malformedSession = buildSession();
    Reflect.deleteProperty(malformedSession, "sessionAssociation");
    const sessionsRef = createSessionsRef([malformedSession]);
    const actions = createSessionActions({ adapter, sessionsRef });

    await expect(actions.stopAgentSession(getSession(sessionsRef))).rejects.toThrow(
      "Cannot stop for session 'session-1' because its association is missing.",
    );
    expect(stopCalls).toBe(0);
  });

  test("reports workflow stop refresh failure", async () => {
    const adapter = new AgentRuntimeTestAdapter();
    adapter.stopSession = async () => {};
    const taskCalls: string[] = [];
    const sessionsRef = createSessionsRef([buildSession()]);
    const actions = createSessionActions({
      adapter,
      sessionsRef,
      refreshTaskData: async () => {
        taskCalls.push("refresh");
      },
      invalidateSessionStopQueries: async () => {
        taskCalls.push("invalidate");
        throw new Error("stopped session refresh failed");
      },
    });

    await expect(actions.stopAgentSession(getSession(sessionsRef))).rejects.toThrow(
      "stopped session refresh failed",
    );

    expect(getSession(sessionsRef).status).toBe("stopped");
    expect(taskCalls).toContain("invalidate");
  });

  test("rejects stop without an active workspace", async () => {
    const adapter = new AgentRuntimeTestAdapter();
    const stopTargets: SessionRef[] = [];
    adapter.stopSession = async (target) => {
      stopTargets.push(target);
    };
    const sessionsRef = createSessionsRef([buildSession()]);

    const actions = createSessionActions({
      workspaceId: null,
      adapter,
      sessionsRef,
    });

    await expect(actions.stopAgentSession(getSession(sessionsRef))).rejects.toThrow(
      "Select a workspace before changing a session.",
    );
    expect(stopTargets).toEqual([]);
  });

  test("allows stopping a running session even when role is unavailable", async () => {
    const adapter = new AgentRuntimeTestAdapter();
    let stopCalls = 0;
    adapter.stopSession = async () => {
      stopCalls += 1;
    };
    const sessionsRef = createSessionsRef([
      buildSession({
        status: "running",
        sessionAssociation: {
          kind: "workflow",
          workspaceId: "workspace-1",
          taskId: "task-1",
          role: "build",
        },
      }),
    ]);

    const actions = createSessionActions({
      adapter,
      sessionsRef,
      taskRef: {
        current: [
          createTaskCardFixture({
            id: "task-1",
            status: "open",
            agentWorkflows: {
              spec: { required: true, canSkip: false, available: true, completed: false },
              planner: { required: true, canSkip: false, available: false, completed: false },
              build: { required: true, canSkip: false, available: false, completed: false },
              qa: { required: true, canSkip: false, available: false, completed: false },
            },
          }),
        ],
      },
    });

    await actions.stopAgentSession(getSession(sessionsRef));
    expect(stopCalls).toBe(1);
    expect(getSession(sessionsRef)?.status).toBe("stopped");
  });
});
