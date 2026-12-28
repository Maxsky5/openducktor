import type { AgentSessionContextUsage, AgentSessionLiveRef } from "@openducktor/contracts";
import { liveSessionRefKey } from "../../application/agent-sessions/live-session-ref";

export type OpenCodeEarlyContext = ReturnType<typeof createOpenCodeEarlyContext>;

/**
 * The context usage that arrives before the first snapshot of its session. That snapshot takes it.
 * A read names the full reference. A runtime signal names only the external ID, which sessions of
 * two directories can share.
 */
export const createOpenCodeEarlyContext = () => {
  const signaled = new Map<string, AgentSessionContextUsage>();
  const loaded = new Map<string, { externalSessionId: string; usage: AgentSessionContextUsage }>();
  return {
    get: (ref: AgentSessionLiveRef): AgentSessionContextUsage | null =>
      loaded.get(liveSessionRefKey(ref))?.usage ?? signaled.get(ref.externalSessionId) ?? null,
    load: (ref: AgentSessionLiveRef, usage: AgentSessionContextUsage): void => {
      loaded.set(liveSessionRefKey(ref), { externalSessionId: ref.externalSessionId, usage });
    },
    /** A signal is newer than each earlier read of the session. Null means no usage. */
    signal: (externalSessionId: string, usage: AgentSessionContextUsage | null): void => {
      for (const [key, entry] of loaded)
        if (entry.externalSessionId === externalSessionId) loaded.delete(key);
      if (usage) signaled.set(externalSessionId, usage);
      else signaled.delete(externalSessionId);
    },
    /** The session has a snapshot now, or the runtime removed it. */
    remove: (ref: AgentSessionLiveRef): void => {
      loaded.delete(liveSessionRefKey(ref));
      signaled.delete(ref.externalSessionId);
    },
    clear: (): void => {
      loaded.clear();
      signaled.clear();
    },
  };
};
