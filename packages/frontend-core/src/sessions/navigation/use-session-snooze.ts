import { REMOTE_SESSION_SNOOZE_CAPABILITY, type AgentChatRef } from "@openducktor/contracts";
import { useMemo } from "react";
import { useClientConnection } from "../../connection/client-connection-react";
import { useHostCapability } from "../../connection/use-host-capability";
import { errorMessage } from "../../lib/errors";

/**
 * Snooze and wake commands. A row moves only when the host change event arrives, so a command
 * result changes no cache. Without host support, clients offer no snooze action.
 */
export function useSessionSnooze() {
  const supported = useHostCapability(REMOTE_SESSION_SNOOZE_CAPABILITY);
  const { host, feedback } = useClientConnection();
  return useMemo(() => {
    /** Rejects with the host reason, so a dialog can show it beside its fields. */
    const set = (chat: AgentChatRef, wakeAt: number | null): Promise<void> =>
      host.client.sessionSnoozeSet({ chat, wakeAt });
    const report = (message: string) => (cause: unknown) =>
      feedback.show("error", message, { description: errorMessage(cause) });
    return {
      supported,
      set,
      snooze: (chat: AgentChatRef, wakeAt: number | null): Promise<void> =>
        set(chat, wakeAt).catch(report("Could not snooze the session")),
      wake: (chat: AgentChatRef): Promise<void> =>
        host.client.sessionSnoozeWake({ chat }).catch(report("Could not wake the session")),
    };
  }, [feedback, host, supported]);
}
