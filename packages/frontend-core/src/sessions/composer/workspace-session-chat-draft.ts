import type { AgentChatDraftPersistence } from "../send/agent-chat-draft-scope";
import type { AgentChatDraftStore } from "../../drafts/agent-chat-draft-store";
import { createScopedChatDraftPersistence } from "./scoped-chat-draft-persistence";

export const createWorkspaceSessionChatDraftPersistence = (
  drafts: AgentChatDraftStore,
  workspaceId: string,
  workspaceSessionId: string,
): AgentChatDraftPersistence =>
  createScopedChatDraftPersistence(drafts, { workspaceId, workspaceSessionId }, null);
