import type { ChatCitationOwner } from "@openducktor/frontend-core/citations/chat-citation-storage";
import { toAgentSessionIdentity } from "@openducktor/frontend-core/lib/agent-session-identity";
import type { AgentSessionIdentity } from "@openducktor/frontend-core/types/agent-orchestrator";
import type { SessionTarget } from "../session-target";

/**
 * The citation owner of a session: the same chat as the composer draft. A task chat keeps the
 * draft of the first session of a runtime handoff, so `taskAnchor` is that session. A session
 * without a task or a chat has no owner.
 */
export const chatCitationOwnerOf = (
  target: Pick<SessionTarget, "owner" | "workspace" | "identity">,
  taskAnchor: AgentSessionIdentity | undefined,
): ChatCitationOwner | null => {
  const { workspaceId } = target.workspace;
  if (target.owner.kind === "chat") {
    return { workspaceId, workspaceSessionId: target.owner.record.id };
  }
  if (target.owner.kind === "task") {
    return { workspaceId, ...toAgentSessionIdentity(taskAnchor ?? target.identity) };
  }
  return null;
};
