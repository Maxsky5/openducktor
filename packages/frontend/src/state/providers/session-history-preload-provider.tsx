import type { ReactElement, ReactNode } from "react";
import { SessionHistoryPreloadContext } from "@openducktor/frontend-core/sessions/agent-orchestrator/history/session-history-preload-context";
import { useSessionHistoryPreload } from "@openducktor/frontend-core/sessions/agent-orchestrator/history/use-session-history-preload";

/**
 * Lets the session entries of the app start the history read of a session before it opens. The
 * function stays the same, so its consumers do not render again when the session state changes.
 */
export function SessionHistoryPreloadProvider({ children }: { children: ReactNode }): ReactElement {
  return (
    <SessionHistoryPreloadContext value={useSessionHistoryPreload()}>
      {children}
    </SessionHistoryPreloadContext>
  );
}
