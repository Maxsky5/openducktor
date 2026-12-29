import { promptSettingsOf, type PromptSettings } from "@openducktor/workflows";
import type { QueryClient } from "@tanstack/react-query";
import { loadRepoConfigFromQuery, loadSettingsSnapshotFromQuery } from "./workspace";

/** The saved prompt layers of the global settings and of the repository of a workspace. */
export const loadPromptSettings = async (
  workspaceId: string,
  queryClient: QueryClient,
  runnerId?: string | null,
): Promise<PromptSettings> => {
  const [repoConfig, snapshot] = await Promise.all([
    loadRepoConfigFromQuery(queryClient, workspaceId, runnerId),
    loadSettingsSnapshotFromQuery(queryClient),
  ]);

  return promptSettingsOf(snapshot, repoConfig);
};
