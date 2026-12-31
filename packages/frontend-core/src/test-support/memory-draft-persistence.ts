import { createAgentChatDraftStore } from "../drafts/agent-chat-draft-store";
import { createMemoryClientStorage } from "../platform/client-storage";
import { createScopedChatDraftPersistence } from "../sessions/composer/scoped-chat-draft-persistence";
import type { AgentChatDraftPersistence } from "../sessions/send/agent-chat-draft-scope";

/** The draft of a chat without a saved draft, in a store of its own. */
export const createMemoryDraftPersistence = (): AgentChatDraftPersistence => {
  const drafts = createAgentChatDraftStore({ storage: createMemoryClientStorage() });
  return createScopedChatDraftPersistence(
    drafts,
    drafts.openMemoryDraft("workspace-1", "chat"),
    null,
  );
};
