import { useKnownWorkspaceIds } from "@/state/use-known-workspace-ids";
import { type QueryObserverResult, useQueries } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useRef } from "react";
import { useClientConnection } from "@openducktor/frontend-core/connection/client-connection-react";
import { useWorkspaceState } from "@/state/app-state-provider";
import { hasRepository } from "@openducktor/frontend-core/workspaces/workspace-functions";
import { repoTaskIdsQueryOptions } from "@openducktor/frontend-core/queries/tasks";
import { workspaceSessionIdsQueryOptions } from "@openducktor/frontend-core/queries/workspace-sessions";
import { useSessionPanelLayoutStore } from "./session-panel-layout-store";

type WorkspaceLists = {
  taskIds: string[] | null;
  chatIds: string[] | null;
};

/**
 * Removes the saved panel layouts of tasks, chats, and workspaces that no longer exist. It waits
 * until each list that it reads is current.
 */
export function useSessionPanelLayoutPruning(): void {
  const layoutStore = useSessionPanelLayoutStore();
  const { newWorkspaceSessions: drafts } = useClientConnection().drafts;
  const { workspaces, activeWorkspace } = useWorkspaceState();
  // The active workspace stays open until the next workspace becomes active. No project can be
  // active before its first use, when it has no saved lists.
  const openWorkspaces = useMemo(
    () =>
      activeWorkspace &&
      hasRepository(activeWorkspace) &&
      !workspaces.some(({ workspaceId }) => workspaceId === activeWorkspace.workspaceId)
        ? [...workspaces, activeWorkspace]
        : workspaces,
    [activeWorkspace, workspaces],
  );
  // Key combined results by workspace so Query keeps each list stable across workspace reorders.
  const combineCurrentLists = useCallback(
    <T>(lists: QueryObserverResult<T>[]): Record<string, T | null> =>
      Object.fromEntries(
        openWorkspaces.map(({ workspaceId }, index) => {
          const list = lists[index];
          return [workspaceId, list?.isSuccess && !list.isFetching ? list.data : null];
        }),
      ),
    [openWorkspaces],
  );
  // The Kanban task list hides old closed tasks, so pruning reads the IDs of all tasks.
  const taskLists = useQueries({
    queries: openWorkspaces.map((workspace) => repoTaskIdsQueryOptions(workspace)),
    combine: combineCurrentLists<string[]>,
  });
  // The archive display is capped, so it cannot establish which chats still exist.
  const chatLists = useQueries({
    queries: openWorkspaces.map(({ workspaceId }) => workspaceSessionIdsQueryOptions(workspaceId)),
    combine: combineCurrentLists<string[]>,
  });

  const workspaceIds = useKnownWorkspaceIds();
  useEffect(() => {
    if (workspaceIds === null) return;
    layoutStore.prune({ kind: "workspaces", ids: workspaceIds });
  }, [layoutStore, workspaceIds]);

  const previousLists = useRef(new Map<string, WorkspaceLists>());
  useEffect(() => {
    previousLists.current.clear();
  }, [layoutStore]);
  // Each list prunes only when it changes. Other lists can still lack a newly created owner.
  useEffect(() => {
    const nextLists = new Map<string, WorkspaceLists>();
    for (const { workspaceId } of openWorkspaces) {
      const taskIds = taskLists[workspaceId] ?? null;
      const chatIds = chatLists[workspaceId] ?? null;
      const previous = previousLists.current.get(workspaceId);
      if (taskIds !== null && taskIds !== previous?.taskIds) {
        layoutStore.prune({ kind: "tasks", workspaceId, ids: new Set(taskIds) });
      }
      if (chatIds !== null && chatIds !== previous?.chatIds) {
        layoutStore.prune({
          kind: "chats",
          workspaceId,
          ids: new Set(chatIds),
          isDraft: (sessionId) => drafts.hasDraft(workspaceId, sessionId),
        });
      }
      nextLists.set(workspaceId, { taskIds, chatIds });
    }
    previousLists.current = nextLists;
  }, [chatLists, drafts, layoutStore, openWorkspaces, taskLists]);
}
