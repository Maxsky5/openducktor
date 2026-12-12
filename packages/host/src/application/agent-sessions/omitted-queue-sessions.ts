import type {
  AgentMessageQueueSnapshot,
  AgentSessionLiveEnvelope,
  RunnerWorkspaceRef,
} from "@openducktor/contracts";
import { agentSessionRefKey } from "@openducktor/core";

/** A complete workspace snapshot ends live ownership for any omitted queue session. */
export const omittedQueueSessions = (
  envelope: AgentSessionLiveEnvelope,
  listQueues: (scope: RunnerWorkspaceRef) => AgentMessageQueueSnapshot[],
): AgentSessionLiveEnvelope[] => {
  if (envelope.type !== "snapshot") return [];
  const live = new Set(envelope.sessions.map((session) => agentSessionRefKey(session.ref)));
  return listQueues(envelope)
    .filter(({ target }) => !live.has(agentSessionRefKey(target)))
    .map(
      ({
        target: { runnerId, workspaceId, runtimeKind, workingDirectory, externalSessionId },
      }) => ({
        type: "session_removed",
        ref: { runnerId, workspaceId, runtimeKind, workingDirectory, externalSessionId },
      }),
    );
};
