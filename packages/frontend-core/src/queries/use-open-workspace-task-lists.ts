import type { WorkspaceRecord, WorkspaceRef } from "@openducktor/contracts";
import { useQueries } from "@tanstack/react-query";
import { useMemo } from "react";
import { hasTaskBoard } from "../workspaces/workspace-functions";
import { repoTaskDataQueryOptions } from "./tasks";

/**
 * Keeps the task list of every open workspace cached, so a workspace switch shows it at once.
 * The task stream keeps these lists current. Returns the identities of the open workspaces
 * for the task stream. No project has no task board, so the stream leaves it out.
 */
export function useOpenWorkspaceTaskLists({
  openWorkspaces,
  activeWorkspaceId,
}: {
  openWorkspaces: readonly Pick<WorkspaceRecord, "workspaceId">[];
  activeWorkspaceId: string | null;
}): readonly WorkspaceRef[] {
  // The active workspace stays open until the next one becomes active, also after it closes.
  const openWorkspaceRefs = useMemo(() => {
    const scopes = new Map(
      openWorkspaces.map((workspace) => [
        workspace.workspaceId,
        { workspaceId: workspace.workspaceId },
      ]),
    );
    if (activeWorkspaceId) scopes.set(activeWorkspaceId, { workspaceId: activeWorkspaceId });
    return [...scopes.values()].filter(hasTaskBoard);
  }, [activeWorkspaceId, openWorkspaces]);

  // Disabled observers do not read, so they do not join the reads of the active queries.
  useQueries({
    queries: openWorkspaceRefs.map((workspace) => ({
      ...repoTaskDataQueryOptions(workspace),
      enabled: false,
    })),
    combine: ignoreQueryResults,
  });

  return openWorkspaceRefs;
}

// The observers only keep the lists cached, so a list change does not render the caller.
const ignoreQueryResults = (): null => null;
