import { requireSelectedRunner } from "@openducktor/frontend-core/queries/runners";
import type { SettingsSnapshot, WorkspaceRef } from "@openducktor/contracts";
import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { platformQueryOptions } from "@openducktor/frontend-core/queries/system";
import { repoTaskDataQueryOptions } from "@openducktor/frontend-core/queries/tasks";

export const useOnboardingWorkspaceCompletion = ({
  settingsSnapshot,
  onComplete,
}: {
  settingsSnapshot: SettingsSnapshot | undefined;
  onComplete: (scope: WorkspaceRef) => void;
}) => {
  const queryClient = useQueryClient();
  const [completionWorkspaceId, setCompletionWorkspaceId] = useState<string | null>(null);

  const completeWorkspace = async (scope: WorkspaceRef): Promise<void> => {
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
    onComplete(scope);
  };

  return {
    completeWorkspace,
    isFinalizing: completionWorkspaceId !== null,
  };
};
