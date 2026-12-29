import type { AgentSessionState } from "../../../types/agent-orchestrator";

export type SessionTurnMetadata = {
  recordModel: (sessionKey: string, model: AgentSessionState["selectedModel"] | undefined) => void;
  readModel: (sessionKey: string) => AgentSessionState["selectedModel"] | undefined;
  recordTurnMessage: (sessionKey: string, messageId: string) => void;
  consumeTurnMessages: (sessionKey: string, messageIds: readonly string[]) => boolean;
  clearSession: (sessionKey: string) => void;
  clearAll: () => void;
};

export const createSessionTurnMetadata = (): SessionTurnMetadata => {
  const modelBySession: Record<string, AgentSessionState["selectedModel"]> = {};
  const turnMessagesBySession = new Map<string, Set<string>>();

  const clearSession = (sessionKey: string): void => {
    delete modelBySession[sessionKey];
    turnMessagesBySession.delete(sessionKey);
  };

  return {
    recordModel: (sessionKey, model) => {
      modelBySession[sessionKey] = model ?? null;
    },
    readModel: (sessionKey) => modelBySession[sessionKey],
    recordTurnMessage: (sessionKey, messageId) => {
      const ids = turnMessagesBySession.get(sessionKey) ?? new Set<string>();
      ids.add(messageId);
      turnMessagesBySession.set(sessionKey, ids);
    },
    consumeTurnMessages: (sessionKey, messageIds) => {
      const ids = turnMessagesBySession.get(sessionKey);
      if (!ids?.size) return messageIds.length === 0;
      let matched = false;
      for (const id of messageIds) matched = ids.delete(id) || matched;
      if (!matched || ids.size > 0) return false;
      turnMessagesBySession.delete(sessionKey);
      return true;
    },
    clearSession,
    clearAll: () => {
      for (const sessionKey of Object.keys(modelBySession)) {
        delete modelBySession[sessionKey];
      }
      turnMessagesBySession.clear();
    },
  };
};
