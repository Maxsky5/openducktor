import { requireSelectedRunner } from "@openducktor/frontend-core/queries/runners";
import type { SettingsSnapshot, WorkspaceRef } from "@openducktor/contracts";
import { useQueryClient } from "@tanstack/react-query";
import { useCallback, useState } from "react";
import { useWorkspaceState } from "@/state/app-state-provider";
import { platformQueryOptions } from "@openducktor/frontend-core/queries/system";
import { repoTaskDataQueryOptions } from "@openducktor/frontend-core/queries/tasks";

export const useOnboardingWorkspaceCompletion = ({
  settingsSnapshot,
  onComplete,
}: {
  settingsSnapshot: SettingsSnapshot | undefined;
  onComplete: () => void;
}) => {
  const queryClient = useQueryClient();
  const workspaceState = useWorkspaceState();
  const [completionWorkspaceId, setCompletionWorkspaceId] = useState<string | null>(null);

  const completeWorkspace = useCallback(
    async (scope: WorkspaceRef): Promise<void> => {
      if (!settingsSnapshot) {
        throw new Error("Settings must be loaded before opening the first workspace.");
      }
      setCompletionWorkspaceId(scope.workspaceId);

      const destinationQueries: Promise<unknown>[] = [
        queryClient.fetchQuery(repoTaskDataQueryOptions(scope)),
      ];
      if (settingsSnapshot.appearance.horizontalScrollbarVisibility === "system") {
        destinationQueries.push(
          requireSelectedRunner(queryClient).then((id) =>
            queryClient.fetchQuery(platformQueryOptions(id)),
          ),
        );
      }

      // Query keeps failed reads as errors for Kanban to report after the workspace already exists.
      await Promise.allSettled(destinationQueries);
      onComplete();
    },
    [onComplete, queryClient, settingsSnapshot],
  );

  return {
    workspaceState,
    completeWorkspace,
    isFinalizing: completionWorkspaceId !== null,
  };
};
