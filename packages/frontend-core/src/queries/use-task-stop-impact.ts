import type { TaskRemovalPreview, TaskStopImpactOperation } from "@openducktor/contracts";
import { useQuery } from "@tanstack/react-query";
import { useActiveWorkspaceContext } from "../app-state/app-state-contexts";
import { errorMessage } from "../lib/errors";
import { taskStopImpactQueryOptions } from "./task-stop-impact";

export type TaskStopImpactState = {
  stoppableSessionCount: number | null;
  /** The existing task worktrees that the action removes, or null when the host omits it. */
  removedWorktreeCount: number | null;
  /** The files that the action deletes in task folders that Git no longer tracks. */
  leftoverFileCount: number;
  isLoading: boolean;
  error: string | null;
  /** Reads the session count again, for example after a failed read. */
  retry: () => void;
};

type UseTaskStopImpactArgs = {
  taskIds: string[];
  /** The operation to preview. Null reads nothing. */
  preview: TaskRemovalPreview<TaskStopImpactOperation> | null;
  enabled: boolean;
};

export function useTaskStopImpact({
  taskIds,
  preview,
  enabled,
}: UseTaskStopImpactArgs): TaskStopImpactState {
  const { activeWorkspace } = useActiveWorkspaceContext();
  const shouldRead = enabled && preview !== null && activeWorkspace !== null && taskIds.length > 0;
  const query = useQuery({
    ...taskStopImpactQueryOptions({
      workspaceId: activeWorkspace?.workspaceId ?? "disabled",
      taskIds,
      preview,
    }),
    enabled: shouldRead,
  });
  const retry = () => {
    void query.refetch();
  };
  if (!shouldRead) {
    // A closing confirmation keeps its last count, so its exit shows no change.
    return {
      stoppableSessionCount: query.data?.stoppableSessionCount ?? null,
      removedWorktreeCount: query.data?.removedWorktreeCount ?? null,
      leftoverFileCount: query.data?.leftoverFileCount ?? 0,
      isLoading: false,
      error: null,
      retry,
    };
  }
  if (query.isError) {
    return {
      stoppableSessionCount: null,
      removedWorktreeCount: null,
      leftoverFileCount: 0,
      // A retry of a failed read runs while the error stays.
      isLoading: query.fetchStatus !== "idle",
      error: errorMessage(query.error),
      retry,
    };
  }
  return {
    stoppableSessionCount: query.data?.stoppableSessionCount ?? null,
    removedWorktreeCount: query.data?.removedWorktreeCount ?? null,
    leftoverFileCount: query.data?.leftoverFileCount ?? 0,
    // Cached data can stay on screen during a new read. Block Confirm until it ends, also when it
    // waits for the host connection.
    isLoading: query.isPending || query.fetchStatus !== "idle",
    error: null,
    retry,
  };
}
