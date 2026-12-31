import type { AgentEnginePort } from "@openducktor/core";
import { errorMessage } from "../../../lib/errors";
import type { AgentSessionIdentity } from "../../../types/agent-orchestrator";
import { settleUserStopMessages } from "../agent-tool-messages";
import type { UpdateSession } from "../events/session-event-types";
import { now } from "../support/core";
import { type ReadSessionSnapshot, requireWorkspaceId } from "../support/session-invariants";
import { USER_STOPPED_NOTICE } from "../support/session-notice-messages";
import { toRuntimeSessionRef } from "../support/session-runtime-ref";
import type { WaitingSends } from "../support/waiting-sends";
import type { RefreshStoppedWorkflowSession } from "./workflow-session-operation-policy";

export type StopAgentSessionDependencies = {
  workspaceId: string | null;
  adapter: Pick<AgentEnginePort, "stopSession">;
  readSessionSnapshot: ReadSessionSnapshot;
  updateSession: UpdateSession;
  clearSessionTurnState: (session: AgentSessionIdentity) => void;
  refreshStoppedWorkflowSession: RefreshStoppedWorkflowSession;
  waitingSends: Pick<WaitingSends, "cancelAll">;
};

export const createStopAgentSession = ({
  workspaceId,
  adapter,
  readSessionSnapshot,
  updateSession,
  clearSessionTurnState,
  refreshStoppedWorkflowSession,
  waitingSends,
}: StopAgentSessionDependencies) => {
  return async (identity: AgentSessionIdentity): Promise<void> => {
    // The host cannot stop a message that it does not have. The composer gets it back.
    const tookMessagesBack = waitingSends.cancelAll(identity);
    const session = readSessionSnapshot(identity);
    if (!session) {
      return;
    }
    // Only the messages that came back showed the session as running, so the host has no turn.
    if (tookMessagesBack && session.status !== "running") return;
    const externalSessionId = session.externalSessionId;
    const stopWorkspaceId = requireWorkspaceId(workspaceId);

    const stopRequestedAt = now();
    updateSession(session, (current) => ({
      ...current,
      stopRequestedAt,
    }));

    try {
      await adapter.stopSession(toRuntimeSessionRef(stopWorkspaceId, session));
    } catch (error) {
      const stoppedSession =
        updateSession(session, (current) =>
          current.stopRequestedAt === stopRequestedAt
            ? {
                ...current,
                stopRequestedAt: null,
              }
            : current,
        ) ?? readSessionSnapshot(session);
      if (stoppedSession?.status === "stopped") {
        await refreshStoppedWorkflowSession(stoppedSession);
      }
      throw new Error(`Failed to stop session '${externalSessionId}': ${errorMessage(error)}`);
    }

    const stoppedAt = now();
    const nextStoppedSession = updateSession(session, (current) => {
      if (current.executionEpisodeId !== session.executionEpisodeId) {
        return current.stopRequestedAt === stopRequestedAt
          ? { ...current, stopRequestedAt: null }
          : current;
      }
      const shouldAppendUserStoppedNotice = Boolean(current.stopRequestedAt);
      return {
        ...current,
        status: "stopped",
        runtimeStatusMessage: null,
        messages: shouldAppendUserStoppedNotice
          ? settleUserStopMessages(current, stoppedAt, USER_STOPPED_NOTICE)
          : current.messages,
        stopRequestedAt: null,
        pendingApprovals: [],
        pendingQuestions: [],
      };
    });

    if (nextStoppedSession?.status === "stopped") {
      clearSessionTurnState(session);
      await refreshStoppedWorkflowSession(nextStoppedSession);
    }
  };
};
