import { EMPTY_PROMPT_SETTINGS } from "@openducktor/workflows";
import { AgentRuntimeTestAdapter } from "../../../test-support/agent-runtime-test-adapter";
import type { AgentEnginePort } from "@openducktor/core";
import { createAgentMessageQueuesStore } from "../../agent-message-queues-store";
import {
  type AgentSessionCollection,
  createAgentSessionCollection,
  getAgentSession,
  listAgentSessions,
  replaceAgentSessionByIdentity,
} from "../../agent-session-collection";
import { createFeedbackFake } from "../../../test-support/feedback-fake";
import { createSessionMessagesFixture } from "../../../test-support/session-message-test-helpers";
import {
  type AgentSessionFixtureOverrides,
  createAgentSessionFixture,
} from "../../../test-support/shared-test-fixtures";
import type { AgentSessionState } from "../../../types/agent-orchestrator";
import { closeProjectedBackgroundQuestions } from "../session-read-model/agent-session-live-projection";
import { createSessionTurnState } from "../support/session-turn-state";
import { createTaskCardFixture } from "../test-utils";
import { createOpenCodeAgentEngineTestAdapter } from "./opencode-agent-engine.test-support";
import { createAgentSessionActions } from "./session-actions";
import { TEST_RUNNER_ID } from "../../../test-support/runner-fixture";

type BuildSessionOverrides = AgentSessionFixtureOverrides;

export const buildSession = (overrides: BuildSessionOverrides = {}): AgentSessionState => {
  return createAgentSessionFixture(
    {
      runnerId: TEST_RUNNER_ID,
      runtimeKind: "opencode",
      externalSessionId: "session-1",
      sessionAssociation: {
        kind: "workflow",
        workspaceId: "workspace-1",
        taskId: "task-1",
        role: "build",
      },

      status: "running",
      runtimeStatusMessage: null,
      startedAt: "2026-02-22T08:00:00.000Z",
      workingDirectory: "/tmp/repo/worktree",
      messages: createSessionMessagesFixture("session-1"),
      pendingApprovals: [],
      pendingQuestions: [],
      selectedModel: null,
      historyLoadState: "not_requested",
    },
    overrides,
  );
};

export const getSession = (
  sessionsRef: { current: AgentSessionCollection },
  externalSessionId = "session-1",
): AgentSessionState => {
  const session =
    listAgentSessions(sessionsRef.current).find(
      (entry) => entry.externalSessionId === externalSessionId,
    ) ?? null;
  if (!session) {
    throw new Error(`Expected session ${externalSessionId}`);
  }
  return session;
};

export const createSessionsRef = (sessions: AgentSessionState[] = []) => ({
  current: createAgentSessionCollection(sessions),
});

export const createSessionTurnStateFixture = () => {
  const sessionTurnState = createSessionTurnState();

  return {
    assistantTurnTiming: sessionTurnState.timing,
    turnMetadata: sessionTurnState.metadata,
    clearSessionTurnState: sessionTurnState.clearSession,
    sessionTurnState,
  };
};

type SessionActionDependencies = Parameters<typeof createAgentSessionActions>[0];
export type SessionActionTestOverrides = Omit<Partial<SessionActionDependencies>, "adapter"> & {
  adapter?: AgentEnginePort | AgentRuntimeTestAdapter;
  sessionsRef?: { current: AgentSessionCollection };
};

export const createSessionActions = (overrides: SessionActionTestOverrides = {}) => {
  const {
    adapter: adapterOverride,
    sessionsRef: overrideSessionsRef,
    ...actionOverrides
  } = overrides;
  const adapterCandidate = adapterOverride ?? new AgentRuntimeTestAdapter();
  const adapter =
    adapterCandidate instanceof AgentRuntimeTestAdapter
      ? createOpenCodeAgentEngineTestAdapter(adapterCandidate)
      : adapterCandidate;
  const sessionsRef = overrideSessionsRef ?? createSessionsRef();
  sessionsRef.current = createAgentSessionCollection(listAgentSessions(sessionsRef.current));
  const sessionTurnState = createSessionTurnStateFixture();

  const dependencies: SessionActionDependencies = {
    feedback: createFeedbackFake(),
    workspaceId: "workspace-1",
    adapter,
    messageQueues: createAgentMessageQueuesStore(),
    readSessionSnapshot: (identity) => getAgentSession(sessionsRef.current, identity),
    taskRef: { current: [createTaskCardFixture({ id: "task-1" })] },
    repoEpochRef: { current: 1 },
    currentWorkspaceIdRef: { current: "workspace-1" },

    sessionTurnState: sessionTurnState.sessionTurnState,
    updateSession: (identity, updater) => {
      const current = getAgentSession(sessionsRef.current, identity);
      if (!current) {
        return null;
      }
      const nextSession = updater(current);
      sessionsRef.current = replaceAgentSessionByIdentity(
        sessionsRef.current,
        identity,
        nextSession,
      );
      return nextSession;
    },
    closeBackgroundQuestions: (identity, requestIds) => {
      sessionsRef.current = closeProjectedBackgroundQuestions(
        sessionsRef.current,
        identity,
        requestIds,
      );
    },

    loadPromptSettings: async () => EMPTY_PROMPT_SETTINGS,

    liveSessionHost: {
      agentSessionLiveReplyApproval: async () => {},
      agentSessionLiveReplyQuestion: async () => {},
      agentSessionLiveAllowDeniedAction: async () => {},
    },

    refreshTaskData: async () => {},
    invalidateSessionStopQueries: async () => {},
  };

  return createAgentSessionActions({
    ...dependencies,
    ...actionOverrides,
    adapter,
  });
};
