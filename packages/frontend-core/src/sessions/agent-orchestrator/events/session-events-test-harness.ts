import {
  agentSessionTranscriptEventSchema,
  resolveCodexEffectivePolicy,
} from "@openducktor/contracts";
import {
  type AgentEvent,
  type AgentSessionTodoItem,
  type EventUnsubscribe,
  type PolicyBoundSessionRef,
  workflowAgentSessionScope,
} from "@openducktor/core";
import { specPlanBuildWorkflow } from "@openducktor/workflows";
import { BUILTIN_ROLE_IDS } from "@openducktor/workflows/test-support";
import {
  agentSessionIdentityKey,
  toAgentSessionIdentity,
} from "../../../lib/agent-session-identity";
import {
  type AgentSessionCollection,
  createAgentSessionCollection,
  getAgentSession,
  listAgentSessions,
  replaceAgentSessionByIdentity,
} from "../../agent-session-collection";
import type { ClientFeedback } from "../../../platform/client-feedback";
import { createFeedbackFake } from "../../../test-support/feedback-fake";
import {
  createSessionMessagesFixture,
  lastSessionMessageForTest,
  sessionMessageAt,
  sessionMessagesToArray,
} from "../../../test-support/session-message-test-helpers";
import {
  createAgentSessionFixture,
  createSettingsSnapshotFixture,
} from "../../../test-support/shared-test-fixtures";
import type { AgentSessionIdentity, AgentSessionState } from "../../../types/agent-orchestrator";
import { projectSessionTranscriptActivity } from "../session-read-model/agent-session-live-activity";
import {
  createSessionTurnMetadata,
  type SessionTurnMetadata,
} from "../support/session-turn-metadata";
import { createSessionTurnState } from "../support/session-turn-state";
import type {
  ReadSession,
  SessionEvent,
  SessionEventContext,
  SessionTurnContext,
  UpdateSession,
  UpdateSessionTodos,
} from "./session-event-types";
import { handleAssistantPart } from "./session-parts";
import { createAgentSessionTranscriptEventConsumer } from "./session-transcript-events";

const builtinRoleId = (role: string): (typeof BUILTIN_ROLE_IDS)[number] => {
  const id = BUILTIN_ROLE_IDS.find((candidate) => candidate === role);
  if (!id) throw new Error(`Session event tests use built-in roles, not "${role}".`);
  return id;
};

export const createRecordingSessionTodosUpdater = () => {
  const todosBySessionKey = new Map<string, AgentSessionTodoItem[]>();
  return {
    updateSessionTodos: (
      session: Parameters<UpdateSessionTodos>[0],
      updater: Parameters<UpdateSessionTodos>[1],
    ) => {
      const sessionKey = agentSessionIdentityKey(session);
      const currentTodos = todosBySessionKey.get(sessionKey) ?? [];
      todosBySessionKey.set(sessionKey, updater(currentTodos));
    },
    getTodos: (session?: Parameters<UpdateSessionTodos>[0]) => {
      if (session) {
        return todosBySessionKey.get(agentSessionIdentityKey(session)) ?? [];
      }
      if (todosBySessionKey.size === 1) {
        return [...todosBySessionKey.values()][0] ?? [];
      }
      return [];
    },
  };
};

type BuildSessionOverrides =
  import("../../../test-support/shared-test-fixtures").AgentSessionFixtureOverrides;

export const buildSession = (overrides: BuildSessionOverrides = {}): AgentSessionState => {
  return createAgentSessionFixture(
    {
      runtimeKind: "opencode",
      externalSessionId: "session-1",
      sessionAssociation: {
        kind: "workflow",
        workspaceId: "workspace-1",
        taskId: "task-1",
        role: "spec",
      },

      status: "running",
      runtimeStatusMessage: null,
      startedAt: "2026-02-22T08:00:00.000Z",
      workingDirectory: "/tmp/repo",
      messages: createSessionMessagesFixture("session-1"),
      contextUsage: null,
      pendingApprovals: [],
      pendingQuestions: [],
      selectedModel: null,
      historyLoadState: "not_requested",
    },
    overrides,
  );
};

type SessionsRef = { current: AgentSessionCollection };

export const findSession = (
  sessionsRef: SessionsRef,
  externalSessionId = "session-1",
): AgentSessionState | undefined =>
  listAgentSessions(sessionsRef.current).find(
    (session) => session.externalSessionId === externalSessionId,
  );

export const getSession = (
  sessionsRef: SessionsRef,
  externalSessionId = "session-1",
): AgentSessionState => {
  const session = findSession(sessionsRef, externalSessionId);
  if (!session) {
    throw new Error(`Expected session ${externalSessionId}`);
  }
  return session;
};

export const createSessionsRef = (sessions: AgentSessionState[]): SessionsRef => ({
  current: createAgentSessionCollection(sessions),
});

export const createSessionUpdater = (sessionsRef: SessionsRef) => {
  return (
    identity: AgentSessionIdentity,
    updater: (current: AgentSessionState) => AgentSessionState,
  ): AgentSessionState | null => {
    const current = getAgentSession(sessionsRef.current, identity);
    if (!current) {
      return null;
    }
    const nextSession = updater(current);
    sessionsRef.current = replaceAgentSessionByIdentity(sessionsRef.current, identity, nextSession);
    return nextSession;
  };
};

const runtimeRefForSession = (session: AgentSessionState): PolicyBoundSessionRef => {
  if (session.sessionAssociation.kind !== "workflow") {
    throw new Error(`Session '${session.externalSessionId}' is not a workflow session.`);
  }
  const sessionScope = workflowAgentSessionScope(
    "workspace-1",
    session.sessionAssociation.taskId,
    session.sessionAssociation.role,
  );
  const baseRef = {
    runnerId: session.runnerId,
    workspaceId: "workspace-1",
    externalSessionId: session.externalSessionId,
    workingDirectory: session.workingDirectory,
    sessionScope,
  };

  if (session.runtimeKind === "opencode") {
    return {
      ...baseRef,
      runtimeKind: "opencode",
      runtimePolicy: { kind: "opencode" },
    };
  }

  if (session.runtimeKind === "claude") {
    return {
      ...baseRef,
      runtimeKind: "claude",
      runtimePolicy: { kind: "claude" },
    };
  }

  if (session.runtimeKind === "codex") {
    const role = builtinRoleId(session.sessionAssociation.role);
    const resolution = resolveCodexEffectivePolicy(
      createSettingsSnapshotFixture().agentRuntimes.codex,
      role,
      specPlanBuildWorkflow.role(role).workspaceAccess === "write",
    );
    if (!resolution.ok) throw new Error(resolution.problem);
    return {
      ...baseRef,
      runtimeKind: "codex",
      runtimePolicy: { kind: "codex", policy: resolution.policy },
    };
  }

  throw new Error(`Unsupported runtime kind '${session.runtimeKind}' in session event test.`);
};

export const getSessionMessages = (sessionsRef: SessionsRef, externalSessionId = "session-1") =>
  sessionMessagesToArray(getSession(sessionsRef, externalSessionId));

export type SessionEventAdapter = {
  subscribeEvents: (
    session: PolicyBoundSessionRef,
    listener: (event: AgentEvent) => void,
  ) => Promise<EventUnsubscribe>;
};

type ObserveSessionOptions = Partial<Omit<SessionTurnContext, "turnMetadata">> & {
  turnMetadata?: SessionTurnMetadata;
  updateSession?: UpdateSession;
  updateSessionTodos?: UpdateSessionTodos;
  eventBatchWindowMs?: number;
  feedback?: ClientFeedback;
};

/** Sends the events of an adapter to the production transcript consumer, as the live stream does. */
export const listenToAgentSessionEvents = async ({
  adapter,
  sessionsRef,
  updateSession = createSessionUpdater(sessionsRef),
  updateSessionTodos = () => {},
  eventBatchWindowMs = 0,
  feedback = createFeedbackFake(),
  turnMetadata = createSessionTurnMetadata(),
  recordTurnActivityTimestamp = () => {},
  recordTurnUserMessageTimestamp = () => {},
  resolveTurnDurationMs = () => undefined,
  clearTurnDuration = () => {},
}: ObserveSessionOptions & {
  adapter: SessionEventAdapter;
  sessionsRef: SessionsRef;
}): Promise<() => void> => {
  sessionsRef.current = createAgentSessionCollection(listAgentSessions(sessionsRef.current));
  const sessionRef = runtimeRefForSession(getSession(sessionsRef));
  const readSession: ReadSession = (identity) => getAgentSession(sessionsRef.current, identity);
  const turnState = createSessionTurnState();
  const consumer = createAgentSessionTranscriptEventConsumer(
    {
      feedback,
      readSession,
      updateSession,
      updateSessionTodos,
      sessionTurnState: {
        ...turnState,
        metadata: turnMetadata,
        timing: {
          ...turnState.timing,
          recordTurnActivityTimestamp,
          recordTurnUserMessageTimestamp: (sessionKey, timestamp) => {
            recordTurnUserMessageTimestamp(sessionKey, timestamp);
            return undefined;
          },
          resolveTurnDurationMs,
          clearTurnDuration,
        },
      },
    },
    { batchWindowMs: eventBatchWindowMs },
  );
  const unsubscribe = await adapter.subscribeEvents(sessionRef, (rawEvent) => {
    const event = agentSessionTranscriptEventSchema.parse({
      ...rawEvent,
      sessionRef: rawEvent.sessionRef ?? {
        ...toAgentSessionIdentity(sessionRef),
        workspaceId: sessionRef.workspaceId,
      },
    });
    if (readSession(event.sessionRef)) {
      updateSession(toAgentSessionIdentity(event.sessionRef), (current) =>
        projectSessionTranscriptActivity(current, event),
      );
    }
    consumer.handle(event);
  });
  return () => {
    try {
      consumer.close();
    } finally {
      unsubscribe();
    }
  };
};

/** Observes the one session of the ref and returns the function that sends it an event. */
export const observeSession = async (
  sessionsRef = createSessionsRef([buildSession()]),
  options: ObserveSessionOptions = {},
) => {
  let handleEvent: ((event: SessionEvent) => void) | undefined;
  const unsubscribe = await listenToAgentSessionEvents({
    adapter: {
      subscribeEvents: async (_sessionRef, handler) => {
        handleEvent = handler;
        return () => {};
      },
    },
    sessionsRef,
    ...options,
  });
  if (!handleEvent) throw new Error("Expected session event handler to be registered");
  return { handleEvent, sessionsRef, unsubscribe };
};

export const getLastSessionMessage = (sessionsRef: SessionsRef, externalSessionId = "session-1") =>
  lastSessionMessageForTest(getSession(sessionsRef, externalSessionId));

export type { AgentSessionState, SessionEvent, SessionEventContext };
export { createSessionTurnMetadata, handleAssistantPart, sessionMessageAt };
