import type { AgentChatDraftPersistence } from "../send/agent-chat-draft-scope";
import {
  type AgentChatDraftIdentity,
  toAgentChatDraftStorageKey,
} from "../../drafts/agent-chat-draft-storage";
import type { AgentChatDraftStore } from "../../drafts/agent-chat-draft-store";

/**
 * Wraps one scoped draft store identity with local-write suppression on `subscribeExternalChange`
 * and atomic external draft updates (`updateExternal`).
 */
export const createScopedChatDraftPersistence = (
  drafts: AgentChatDraftStore,
  identity: AgentChatDraftIdentity,
  taskId: string | null,
): AgentChatDraftPersistence => {
  let isLocalSet = false;
  return {
    targetKey: toAgentChatDraftStorageKey(identity),
    hydrate: () => drafts.hydrate(identity, taskId),
    set: (draft) => {
      isLocalSet = true;
      try {
        return drafts.set(identity, taskId, draft);
      } finally {
        isLocalSet = false;
      }
    },
    readVersion: () => drafts.readVersion(identity),
    clear: (options) => drafts.clear(identity, options),
    flush: () => drafts.flush(identity),
    subscribeCleared: (onClear) => drafts.subscribeCleared(identity, onClear),
    subscribeExternalChange: (onChange) =>
      drafts.subscribeChanged(identity, () => {
        if (!isLocalSet) onChange();
      }),
    updateExternal: (updater) => drafts.update(identity, taskId, updater),
  };
};
