import type { WorkspaceRecord } from "@openducktor/contracts";
import { useMemo } from "react";
import { hasTaskBoard } from "@openducktor/frontend-core/workspaces/workspace-functions";
import { useWorkspaceState } from "@/state/app-state-provider";

/** The open workspaces with a task board. */
export const useBoardWorkspaces = (): WorkspaceRecord[] => {
  const { workspaces } = useWorkspaceState();
  return useMemo(() => workspaces.filter(hasTaskBoard), [workspaces]);
};
