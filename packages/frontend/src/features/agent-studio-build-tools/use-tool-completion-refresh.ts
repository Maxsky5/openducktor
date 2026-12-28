import { useEffect, useRef } from "react";
import { agentSessionIdentityKey } from "@openducktor/frontend-core/lib/agent-session-identity";
import { forEachSessionMessage } from "@openducktor/frontend-core/sessions/agent-orchestrator/support/messages";
import type { AgentSessionState } from "@openducktor/frontend-core/types/agent-orchestrator";
import { shouldRefreshGitPanelAfterToolCompletion } from "./git-panel-refresh-policy";

type SeenTools = {
  sessionKey: string;
  wasLoading: boolean;
  ids: Set<string>;
};

/**
 * Calls `refresh` once when a tool that can change the Git panel completes. While no session shows,
 * the known tools stay, so a tool that completes meanwhile refreshes when the session returns.
 */
export function useToolCompletionRefresh(
  session: AgentSessionState | null,
  refresh: () => void,
): void {
  const seen = useRef<SeenTools | null>(null);

  useEffect(() => {
    if (!session) return;
    const sessionKey = agentSessionIdentityKey(session);
    const isLoading = session.historyLoadState === "loading";
    if (
      !seen.current ||
      seen.current.sessionKey !== sessionKey ||
      isLoading ||
      seen.current.wasLoading
    ) {
      seen.current = {
        sessionKey,
        wasLoading: isLoading,
        ids: completedToolIds(session),
      };
      return;
    }

    let changedFiles = false;
    forEachSessionMessage(session, (message) => {
      const meta = message.meta;
      if (meta?.kind !== "tool" || meta.status !== "completed") return;
      if (seen.current?.ids.has(message.id)) return;
      seen.current?.ids.add(message.id);
      if (shouldRefreshGitPanelAfterToolCompletion(meta)) changedFiles = true;
    });
    if (changedFiles) refresh();
  }, [session, refresh]);
}

function completedToolIds(session: AgentSessionState): Set<string> {
  const ids = new Set<string>();
  forEachSessionMessage(session, (message) => {
    if (message.meta?.kind === "tool" && message.meta.status === "completed") {
      ids.add(message.id);
    }
  });
  return ids;
}
