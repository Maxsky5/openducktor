import { createAgentSessionFixture } from "../../../test-support/shared-test-fixtures";
import { TEST_RUNNER_ID } from "../../../test-support/runner-fixture";
import type { AgentSessionIdentity, AgentSessionState } from "../../../types/agent-orchestrator";
import {
  createAgentSessionCollection,
  getAgentSession,
  replaceAgentSession,
} from "../../agent-session-collection";
import type { UpdateSession } from "../events/session-event-types";
import { createSessionHistoryReadGeneration } from "./session-history-read-generation";

export const sessionTarget = {
  runnerId: TEST_RUNNER_ID,
  externalSessionId: "external-1",
  runtimeKind: "opencode",
  workingDirectory: "/repo/worktree",
} satisfies AgentSessionIdentity;

export const historyReadGeneration = createSessionHistoryReadGeneration();

export const unexpectedLoadSessionHistoryPage = async (): Promise<never> => {
  throw new Error("Unexpected loadSessionHistoryPage");
};

export const createSession = (): AgentSessionState =>
  createAgentSessionFixture({
    runnerId: TEST_RUNNER_ID,
    externalSessionId: sessionTarget.externalSessionId,
    sessionAssociation: {
      kind: "workflow",
      workspaceId: "workspace-1",
      taskId: "task-1",
      role: "build",
    },
    runtimeKind: "opencode",
    status: "running",
    startedAt: "2026-06-12T08:00:00.000Z",
    workingDirectory: sessionTarget.workingDirectory,
    historyLoadState: "not_requested",
  });

export const createHistoryLoadHarness = (initialSession: AgentSessionState = createSession()) => {
  let sessionCollection = createAgentSessionCollection([initialSession]);
  const updateSession: UpdateSession = (identity, updater) => {
    const current = getAgentSession(sessionCollection, identity);
    if (!current) {
      return null;
    }
    const nextSession = updater(current);
    sessionCollection = replaceAgentSession(sessionCollection, nextSession);
    return nextSession;
  };

  const readSessionSnapshot = (identity: AgentSessionIdentity) =>
    getAgentSession(sessionCollection, identity);

  return {
    readSessionSnapshot,
    updateSession,
    /** The loader arguments of a read that no test here is about. */
    loadArgs: {
      readSessionSnapshot,
      updateSession,
      identity: sessionTarget,
      isStaleRepoOperation: () => false,
      historyReadGeneration,
    },
    get session() {
      const session = getAgentSession(sessionCollection, initialSession);
      if (!session) {
        throw new Error(`Expected session '${initialSession.externalSessionId}' to exist.`);
      }
      return session;
    },
  };
};
