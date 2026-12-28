import type { HandoffNativeSession } from "@openducktor/contracts";
import type { AgentChatDraftPersistence } from "../send/agent-chat-draft-scope";
import type { AgentChatDraftSessionIdentity } from "../../drafts/agent-chat-draft-storage";
import type { AgentChatDraftStore } from "../../drafts/agent-chat-draft-store";
import { agentSessionIdentityKey, toAgentSessionIdentity } from "../../lib/agent-session-identity";
import type { AgentSessionIdentity } from "../../types/agent-orchestrator";
import type { WorkflowRoleId as AgentRole } from "@openducktor/workflows";
import { createScopedChatDraftPersistence } from "./scoped-chat-draft-persistence";

export type AgentStudioChatDraftScope = {
  taskId: string;
  role: AgentRole | null;
  session: AgentSessionIdentity | null;
};

const NEW_SESSION_DRAFT_SCOPE = "new";

/** A task chat keeps its draft on the first session across runtime handoffs. */
export const taskDraftSession = (
  selected: AgentSessionIdentity,
  first?: HandoffNativeSession,
): AgentSessionIdentity =>
  first ? toAgentSessionIdentity({ ...first, runnerId: selected.runnerId }) : selected;

const sessionScopeKey = (session: AgentSessionIdentity | null): string =>
  session ? agentSessionIdentityKey(session) : NEW_SESSION_DRAFT_SCOPE;

export const agentStudioChatDraftScopeKey = (
  workspaceId: string | null,
  { taskId, role, session }: AgentStudioChatDraftScope,
): string => [workspaceId ?? "", taskId, role, sessionScopeKey(session)].join(":");

const toPersistenceIdentity = (
  workspaceId: string | null,
  session: AgentSessionIdentity | null,
): AgentChatDraftSessionIdentity | null => {
  if (!workspaceId || !session) {
    return null;
  }

  return {
    workspaceId,
    runnerId: session.runnerId,
    externalSessionId: session.externalSessionId,
    runtimeKind: session.runtimeKind,
    workingDirectory: session.workingDirectory,
  };
};

export const createAgentStudioChatDraftPersistence = ({
  drafts,
  workspaceId,
  taskId,
  session,
}: {
  drafts: AgentChatDraftStore;
  workspaceId: string | null;
  taskId: string;
  session: AgentSessionIdentity | null;
}): AgentChatDraftPersistence | null => {
  const identity = toPersistenceIdentity(workspaceId, session);
  if (!identity) {
    return null;
  }

  return createScopedChatDraftPersistence(drafts, identity, taskId);
};
