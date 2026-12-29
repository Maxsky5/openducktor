import { REMOTE_SESSION_SNOOZE_CAPABILITY, type AgentChatRef } from "@openducktor/contracts";
import { use, useMemo } from "react";
import { WorkspaceScopeContext } from "../../app-state/app-state-contexts";
import { useClientConnection } from "../../connection/client-connection-react";
import { useHostCapability } from "../../connection/use-host-capability";
import { errorMessage } from "../../lib/errors";
import { runnersListQueryOptions } from "../../queries/runners";
import { refreshSessionSnoozes } from "../../queries/session-snoozes";
import { onlineWorkspaceRunners } from "../../workspaces/workspace-runner";

/**
 * Snooze and wake commands. A row moves when the host change event arrives. The event streams only
 * through an online runner of the workspace. Without one, the command reads the snoozes again.
 * Without host support, clients offer no snooze action.
 */
export function useSessionSnooze() {
  const supported = useHostCapability(REMOTE_SESSION_SNOOZE_CAPABILITY);
  const { host, feedback, queryClient } = useClientConnection();
  const workspaces = use(WorkspaceScopeContext)?.workspaces;
  return useMemo(() => {
    const refreshWithoutStream = ({ workspaceId }: AgentChatRef) => {
      const workspace = workspaces?.find((entry) => entry.workspaceId === workspaceId);
      const runners = queryClient.getQueryData(runnersListQueryOptions().queryKey)?.runners;
      if (workspace && runners && onlineWorkspaceRunners(workspace, runners).length) return;
      void refreshSessionSnoozes(queryClient, workspaceId);
    };
    /** Rejects with the host reason, so a dialog can show it beside its fields. */
    const set = async (chat: AgentChatRef, wakeAt: number | null): Promise<void> => {
      await host.client.sessionSnoozeSet({ chat, wakeAt });
      refreshWithoutStream(chat);
    };
    const report = (message: string) => (cause: unknown) =>
      feedback.show("error", message, { description: errorMessage(cause) });
    return {
      supported,
      set,
      snooze: (chat: AgentChatRef, wakeAt: number | null): Promise<void> =>
        set(chat, wakeAt).catch(report("Could not snooze session")),
      wake: (chat: AgentChatRef): Promise<void> =>
        host.client
          .sessionSnoozeWake({ chat })
          .then(() => refreshWithoutStream(chat))
          .catch(report("Could not wake session")),
    };
  }, [feedback, host, queryClient, supported, workspaces]);
}
