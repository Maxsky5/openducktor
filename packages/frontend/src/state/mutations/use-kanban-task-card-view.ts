import type { KanbanTaskCardView, SettingsSnapshot } from "@openducktor/contracts";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback } from "react";
import { toast } from "sonner";
import { errorMessage } from "@openducktor/frontend-core/lib/errors";
import { settingsSnapshotQueryOptions } from "@openducktor/frontend-core/queries/workspace";
import { useHostClient } from "@openducktor/frontend-core/connection/client-connection-react";

const KANBAN_TASK_CARD_VIEW_MUTATION_KEY = ["settings", "kanban-task-card-view"] as const;

type KanbanTaskCardViewState = {
  taskCardView: KanbanTaskCardView | null;
  isPending: boolean;
  changeTaskCardView: (taskCardView: KanbanTaskCardView) => void;
};

export function useKanbanTaskCardView(): KanbanTaskCardViewState {
  const queryClient = useQueryClient();
  const hostClient = useHostClient();
  const settingsOptions = settingsSnapshotQueryOptions();
  const settingsQuery = useQuery({
    ...settingsOptions,
    select: ({ kanban }) => kanban.taskCardView,
  });
  const mutation = useMutation<KanbanTaskCardView, Error, KanbanTaskCardView>({
    mutationKey: KANBAN_TASK_CARD_VIEW_MUTATION_KEY,
    scope: { id: KANBAN_TASK_CARD_VIEW_MUTATION_KEY[1] },
    mutationFn: (taskCardView) => hostClient.workspaceUpdateKanbanTaskCardView(taskCardView),
    onMutate: async () => {
      await queryClient.cancelQueries({ queryKey: settingsOptions.queryKey });
    },
    onSuccess: (taskCardView) => {
      queryClient.setQueryData<SettingsSnapshot>(settingsOptions.queryKey, (current) =>
        current ? { ...current, kanban: { ...current.kanban, taskCardView } } : current,
      );
    },
    onError: (error) => {
      toast.error("Failed to save task card view", { description: errorMessage(error) });
    },
  });
  const { isPending, mutate } = mutation;

  const changeTaskCardView = useCallback(
    (taskCardView: KanbanTaskCardView): void => {
      if (!settingsQuery.data || isPending) {
        return;
      }
      mutate(taskCardView);
    },
    [isPending, mutate, settingsQuery.data],
  );

  return {
    taskCardView: (isPending ? mutation.variables : null) ?? settingsQuery.data ?? null,
    isPending,
    changeTaskCardView,
  };
}
