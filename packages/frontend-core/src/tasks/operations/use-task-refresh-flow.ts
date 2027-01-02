import { useCallback, useState } from "react";
import { useClientConnection } from "../../connection/client-connection-react";
import type { TaskRefreshOptions } from "../../app-state/app-state-contexts";
import {
  createTaskRefreshController,
  type TaskRefreshController,
  type TaskToastDedupeRef,
} from "./task-refresh-controller";
import { hasTaskBoard } from "../../workspaces/workspace-functions";
import type { UseTaskReadFlowResult } from "./use-task-read-flow";

type UseTaskRefreshFlowArgs = {
  activeWorkspaceId: string | null;
  refreshTaskData: UseTaskReadFlowResult["refreshTaskData"];
  lastTaskRefreshToastRef: TaskToastDedupeRef;
  lastTaskLoadErrorToastRef: TaskToastDedupeRef;
};

export type TaskRefreshFlow = {
  isManualLoadingTasks: boolean;
  resetManualLoading: () => void;
  refreshTasksWithOptions: (options?: TaskRefreshOptions) => Promise<void>;
  refreshTasks: () => Promise<void>;
};

export function useTaskRefreshFlow({
  activeWorkspaceId,
  refreshTaskData,
  lastTaskRefreshToastRef,
  lastTaskLoadErrorToastRef,
}: UseTaskRefreshFlowArgs): TaskRefreshFlow {
  const [isManualLoadingTasks, setIsManualLoadingTasks] = useState(false);
  const { feedback } = useClientConnection();
  const [refreshController] = useState<TaskRefreshController>(() =>
    createTaskRefreshController({
      setIsManualLoading: setIsManualLoadingTasks,
      feedback,
      lastTaskRefreshToastRef,
      lastTaskLoadErrorToastRef,
    }),
  );

  const refreshTasksWithOptions = useCallback(
    async (options?: TaskRefreshOptions): Promise<void> => {
      if (!activeWorkspaceId || !hasTaskBoard({ workspaceId: activeWorkspaceId })) {
        return;
      }

      await refreshController.refresh({
        workspaceId: activeWorkspaceId,
        trigger: options?.trigger ?? "manual",
        refreshTaskData,
      });
    },
    [activeWorkspaceId, refreshController, refreshTaskData],
  );

  const refreshTasks = useCallback(async (): Promise<void> => {
    await refreshTasksWithOptions({ trigger: "manual" });
  }, [refreshTasksWithOptions]);

  return {
    isManualLoadingTasks,
    resetManualLoading: refreshController.resetManualLoading,
    refreshTasksWithOptions,
    refreshTasks,
  };
}
