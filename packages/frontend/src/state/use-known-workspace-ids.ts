import { useMemo } from "react";
import { knownWorkspaceIds } from "@openducktor/frontend-core/workspaces/workspace-functions";
import { useWorkspacePresence, useWorkspaceState } from "@/state/app-state-provider";

/**
 * The workspaces that can own saved client state, or null while the workspace lists are not
 * current. The open and closed lists refresh apart, so a closed workspace can miss from both.
 */
export const useKnownWorkspaceIds = (): ReadonlySet<string> | null => {
  const { workspaces, closedWorkspaces } = useWorkspaceState();
  const { workspaceRecordsAreCurrent } = useWorkspacePresence();
  return useMemo(
    () =>
      workspaceRecordsAreCurrent
        ? knownWorkspaceIds([...workspaces, ...closedWorkspaces].map((row) => row.workspaceId))
        : null,
    [closedWorkspaces, workspaceRecordsAreCurrent, workspaces],
  );
};
