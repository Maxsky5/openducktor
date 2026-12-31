import { useSyncExternalStore } from "react";
import { useClientConnection } from "../connection/client-connection-react";
import { taskDraftSession } from "../sessions/composer/agent-studio-chat-draft";
import type { SideChatRow } from "../sessions/side-chat-model";
import type { AgentChatDraftIdentity } from "./agent-chat-draft-storage";

export type SavedChatDraftScope = {
  identity: AgentChatDraftIdentity;
  taskId: string | null;
};

export function sideChatDraftScope({
  sideChat,
  identity,
  links,
}: SideChatRow): SavedChatDraftScope {
  const { workspaceId } = sideChat.parent;
  return sideChat.kind === "workspace_session"
    ? {
        identity: {
          workspaceId,
          workspaceSessionId: sideChat.record.id,
          sourceRunnerId: sideChat.record.runnerId,
        },
        taskId: null,
      }
    : {
        identity: { ...taskDraftSession(identity, links?.[0]?.from), workspaceId },
        taskId: sideChat.parent.taskId,
      };
}

export function useSavedChatDraft({ identity, taskId }: SavedChatDraftScope) {
  const {
    drafts: { chat },
  } = useClientConnection();
  const read = () => chat.hydrate(identity, taskId);
  return useSyncExternalStore(
    (listener) => {
      const changed = chat.subscribeChanged(identity, listener);
      const cleared = chat.subscribeCleared(identity, listener);
      return () => {
        changed();
        cleared();
      };
    },
    read,
    read,
  );
}
