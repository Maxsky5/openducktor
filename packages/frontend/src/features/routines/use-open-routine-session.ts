import type { RoutineRun } from "@openducktor/contracts";
import { useCallback } from "react";
import { useNavigate } from "react-router";
import { useWorkspaceDialogs } from "@/components/layout/workspace-dialogs-context";
import { focusedElement } from "@/components/ui/open-dialogs";
import { buildSessionNavigationHref } from "@/features/session-navigation/sessions-route";
import { useWorkspaceState } from "@/state";

export type RoutineSessionRef = NonNullable<RoutineRun["session"]>;

/** Opens the session of a run. An archived session opens in Archived sessions. */
export function useOpenRoutineSession(workspaceId: string): (session: RoutineSessionRef) => void {
  const navigate = useNavigate();
  const { openWorkspaceDialog } = useWorkspaceDialogs();
  const { workspaces } = useWorkspaceState();
  return useCallback(
    ({ id, archived }) => {
      const workspace = workspaces.find((entry) => entry.workspaceId === workspaceId);
      if (archived && workspace) {
        openWorkspaceDialog({ kind: "archived_chats", workspace, sessionId: id }, focusedElement());
        return;
      }
      void navigate(
        buildSessionNavigationHref({ kind: "workspace_session", workspaceId, sessionId: id }),
      );
    },
    [navigate, openWorkspaceDialog, workspaceId, workspaces],
  );
}
