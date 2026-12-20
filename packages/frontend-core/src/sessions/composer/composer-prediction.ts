import { useCallback, useMemo, useSyncExternalStore } from "react";
import { useClientConnection } from "../../connection/client-connection-react";
import { agentSessionIdentityKey } from "../../lib/agent-session-identity";
import { perConnection } from "../../lib/per-connection";
import type { AgentSessionIdentity } from "../../types/agent-orchestrator";
import { useAgentSessionField } from "../session-store-hooks";

/** The predicted next prompt that the composer of a session offers on this connection. */
export type ComposerPredictionModel = {
  text: string;
  /** Hides the prediction of this turn on this connection, across navigation and remounts. */
  suppress: () => void;
};

/**
 * The suppressed turn of each session on one connection. A new turn gets a new turn ID, so its
 * prediction shows again. The store keeps one entry for each session and is never persisted.
 */
const suppressionsOf = perConnection(() => {
  const turns = new Map<string, string>();
  const listeners = new Set<() => void>();
  return {
    read: (sessionKey: string): string | null => turns.get(sessionKey) ?? null,
    suppress: (sessionKey: string, turnId: string) => {
      if (turns.get(sessionKey) === turnId) return;
      turns.set(sessionKey, turnId);
      for (const listener of listeners) listener();
    },
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
});

/**
 * The prediction of a session, or null when it has none or this connection dismissed the turn of
 * the prediction.
 */
export function useSessionComposerPrediction(
  identity: AgentSessionIdentity | null,
): ComposerPredictionModel | null {
  const store = suppressionsOf(useClientConnection());
  const prediction = useAgentSessionField(identity, "composerPrediction");
  const sessionKey = identity ? agentSessionIdentityKey(identity) : null;
  const read = useCallback(
    () => (sessionKey === null ? null : store.read(sessionKey)),
    [sessionKey, store],
  );
  const suppressedTurnId = useSyncExternalStore(store.subscribe, read, read);
  return useMemo(() => {
    if (sessionKey === null || !prediction || prediction.turnId === suppressedTurnId) return null;
    const { turnId, text } = prediction;
    return { text, suppress: () => store.suppress(sessionKey, turnId) };
  }, [prediction, sessionKey, store, suppressedTurnId]);
}
