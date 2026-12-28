import { SKIPPED_QUERY_KEY_SEGMENT } from "./skipped-query";

export const SETTINGS_SNAPSHOT_STALE_TIME_MS = 15 * 60_000;

export const workspaceQueryKeys = {
  all: ["workspace"] as const,
  settings: () => [...workspaceQueryKeys.all, "settings"] as const,
  settingsSnapshot: (runnerId?: string | null) =>
    [...workspaceQueryKeys.settings(), "snapshot", ...(runnerId ? [runnerId] : [])] as const,
  repoConfig: (workspaceId: string, runnerId?: string | null) =>
    [
      ...workspaceQueryKeys.all,
      "repo-config",
      workspaceId,
      ...(runnerId ? [runnerId] : []),
    ] as const,
  skippedRepoConfig: () =>
    [...workspaceQueryKeys.all, "repo-config", SKIPPED_QUERY_KEY_SEGMENT, null] as const,
  list: () => [...workspaceQueryKeys.all, "list"] as const,
  catalog: () => [...workspaceQueryKeys.all, "catalog"] as const,
};
