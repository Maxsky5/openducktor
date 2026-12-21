import type {
  AgentMessageQueueSnapshot,
  AgentSessionLiveRef,
  RunnerWorkspaceRef,
} from "@openducktor/contracts";
import { agentSessionRefsEqual } from "@openducktor/core";

/** Tells if messages wait in the queue of a session, also in a paused queue. */
export const hasQueuedMessages = (
  listQueues: (scope: RunnerWorkspaceRef) => AgentMessageQueueSnapshot[],
  ref: AgentSessionLiveRef,
): boolean =>
  listQueues(ref).some(
    ({ entries, target }) => entries.length > 0 && agentSessionRefsEqual(target, ref),
  );
