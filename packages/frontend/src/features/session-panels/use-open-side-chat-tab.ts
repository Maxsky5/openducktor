import { useCallback } from "react";
import type { SessionAddress } from "@openducktor/contracts";
import { useSessionPanelLayoutStore } from "./session-panel-layout-store";
import { openChildPanelTab, sideChatEntry, type SessionPanelOwner } from "./session-panel-layout";

export function useOpenSideChatTab() {
  const store = useSessionPanelLayoutStore();
  return useCallback(
    (parent: SessionAddress, id: string) => {
      const owner: SessionPanelOwner =
        parent.kind === "task"
          ? { kind: "task", workspaceId: parent.workspaceId, taskId: parent.taskId }
          : { kind: "chat", workspaceId: parent.workspaceId, sessionId: parent.workspaceSessionId };
      store.update(owner, (layout) =>
        openChildPanelTab(
          layout,
          owner.kind,
          parent.kind === "task" ? parent.role : "chat",
          sideChatEntry(id),
        ),
      );
      store.setRightOpen(owner, true);
    },
    [store],
  );
}
