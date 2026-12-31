import { useMemo } from "react";
import { useClientConnection } from "../../connection/client-connection-react";
import type { AgentChatDraftPersistence } from "../send/agent-chat-draft-scope";
import type { AgentChatDraftStore } from "../../drafts/agent-chat-draft-store";
import { createScopedChatDraftPersistence } from "./scoped-chat-draft-persistence";

export const createWorkspaceSessionChatDraftPersistence = (
  drafts: AgentChatDraftStore,
  workspaceId: string,
  workspaceSessionId: string,
  sourceRunnerId?: string,
): AgentChatDraftPersistence => {
  const persistence = createScopedChatDraftPersistence(
    drafts,
    { workspaceId, workspaceSessionId, ...(sourceRunnerId && { sourceRunnerId }) },
    null,
  );
  // A move changes the editor binding. The persisted draft still belongs to the same chat.
  return sourceRunnerId
    ? { ...persistence, targetKey: JSON.stringify([persistence.targetKey, sourceRunnerId]) }
    : persistence;
};

export const useWorkspaceSessionChatDraftPersistence = (
  workspaceId: string,
  workspaceSessionId: string,
  sourceRunnerId?: string,
): AgentChatDraftPersistence => {
  const { drafts } = useClientConnection();
  return useMemo(
    () =>
      createWorkspaceSessionChatDraftPersistence(
        drafts.chat,
        workspaceId,
        workspaceSessionId,
        sourceRunnerId,
      ),
    [drafts.chat, workspaceId, workspaceSessionId, sourceRunnerId],
  );
};
