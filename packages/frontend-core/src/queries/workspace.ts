import {
  type AgentModelDefault,
  type AgentModelFavorite,
  type ChatSettings,
  chatSettingsSchema,
  type EffectiveRepoConfig,
  type RepoConfig,
  type SettingsSnapshot,
  type WorkspaceCatalog,
  type WorkspaceRecord,
  checkoutForRunner,
} from "@openducktor/contracts";
import { type QueryClient, type QueryFilters, queryOptions } from "@tanstack/react-query";
import { normalizeTargetBranch } from "../lib/target-branch";
import type { RepoAgentDefaultInput, RepoSettingsInput } from "../types/session-slices";
import { connectionHost } from "../connection/client-connection";
import { runtimeCatalogQueryKeys } from "./runtime-catalog";
import { SETTINGS_SNAPSHOT_STALE_TIME_MS, workspaceQueryKeys } from "./workspace-keys";
import { skippedQueryOptions } from "./skipped-query";

type WorkspaceRecordUpdate =
  | WorkspaceRecord[]
  | ((current: WorkspaceRecord[] | undefined) => WorkspaceRecord[]);

const REPO_CONFIG_STALE_TIME_MS = 10 * 60_000;
const WORKSPACE_LIST_STALE_TIME_MS = 5 * 60_000;

export { workspaceQueryKeys };

type RepoConfigQueryKey =
  | ReturnType<typeof workspaceQueryKeys.repoConfig>
  | ReturnType<typeof workspaceQueryKeys.skippedRepoConfig>;

const toRepoAgentDefaultInput = (
  value: AgentModelDefault | undefined,
): RepoAgentDefaultInput | null => {
  if (!value) {
    return null;
  }
  const input: RepoAgentDefaultInput = {
    runtimeKind: value.runtimeKind,
    providerId: value.providerId,
    modelId: value.modelId,
    variant: value.variant ?? "",
    profileId: value.profileId ?? "",
  };
  if (value.runtimeProfileId) {
    input.runtimeProfileId = value.runtimeProfileId;
  }
  if (value.speed) {
    input.speed = value.speed;
  }
  return input;
};

export const toRepoSettingsInput = (config: RepoConfig): RepoSettingsInput => ({
  defaultModel: toRepoAgentDefaultInput(config.defaultModel),
  worktreeBasePath: checkoutForRunner(config)?.worktreeBasePath ?? "",
  branchPrefix: config.branchPrefix,
  defaultTargetBranch: normalizeTargetBranch(config.defaultTargetBranch),
  beforeWorktreeRemovalHooks: config.hooks.beforeWorktreeRemoval,
  actions: config.actions,
  worktreeCopyPaths: config.worktreeCopyPaths ?? [],
  agentDefaults: {
    spec: toRepoAgentDefaultInput(config.agentDefaults.spec),
    planner: toRepoAgentDefaultInput(config.agentDefaults.planner),
    build: toRepoAgentDefaultInput(config.agentDefaults.build),
    qa: toRepoAgentDefaultInput(config.agentDefaults.qa),
    ...Object.fromEntries(
      Object.entries(config.agentDefaults).map(([role, entry]) => [
        role,
        toRepoAgentDefaultInput(entry),
      ]),
    ),
  },
});

export const settingsSnapshotQueryOptions = (runnerId?: string | null) =>
  queryOptions({
    queryKey: workspaceQueryKeys.settingsSnapshot(runnerId),
    queryFn: ({ client }) =>
      connectionHost(client).workspaceGetSettingsSnapshot(runnerId ?? undefined),
    staleTime: SETTINGS_SNAPSHOT_STALE_TIME_MS,
  });

export const readChatSettingsFromSnapshot = (snapshot: SettingsSnapshot): ChatSettings =>
  chatSettingsSchema.parse(snapshot.chat);

export const repoConfigQueryOptions = (workspaceId: string, runnerId?: string | null) =>
  queryOptions<EffectiveRepoConfig, Error, EffectiveRepoConfig, RepoConfigQueryKey>({
    queryKey: workspaceQueryKeys.repoConfig(workspaceId, runnerId),
    queryFn: ({ client }) =>
      connectionHost(client).workspaceGetRepoConfig(workspaceId, runnerId ?? null),
    staleTime: REPO_CONFIG_STALE_TIME_MS,
    gcTime: Number.POSITIVE_INFINITY,
  });

export const repoConfigQueryOptionsOrSkip = (
  workspaceId: string | null,
  runnerId?: string | null,
) =>
  workspaceId === null
    ? skippedQueryOptions<EffectiveRepoConfig, RepoConfigQueryKey>({
        queryKey: workspaceQueryKeys.skippedRepoConfig(),
        staleTime: REPO_CONFIG_STALE_TIME_MS,
      })
    : repoConfigQueryOptions(workspaceId, runnerId);

export const workspaceListQueryOptions = () =>
  queryOptions({
    queryKey: workspaceQueryKeys.list(),
    queryFn: ({ client }): Promise<WorkspaceRecord[]> => connectionHost(client).workspaceList(),
    staleTime: WORKSPACE_LIST_STALE_TIME_MS,
  });

export const workspaceCatalogQueryOptions = () =>
  queryOptions({
    queryKey: workspaceQueryKeys.catalog(),
    queryFn: ({ client }): Promise<WorkspaceCatalog> =>
      connectionHost(client).workspaceCatalogGet(),
    staleTime: WORKSPACE_LIST_STALE_TIME_MS,
  });

export const loadSettingsSnapshotFromQuery = (
  queryClient: QueryClient,
): Promise<SettingsSnapshot> => queryClient.ensureQueryData(settingsSnapshotQueryOptions());

export const loadRepoConfigFromQuery = (
  queryClient: QueryClient,
  workspaceId: string,
  runnerId?: string | null,
): Promise<EffectiveRepoConfig> =>
  queryClient.ensureQueryData(repoConfigQueryOptions(workspaceId, runnerId));

export const writeWorkspaceListToQuery = (
  queryClient: QueryClient,
  recordsOrUpdater: WorkspaceRecordUpdate,
): void => {
  // A host event can start a read before the result of the command arrives. The default cancel
  // leaves no error on the query.
  void queryClient.cancelQueries({ queryKey: workspaceQueryKeys.list(), exact: true });
  const catalog = queryClient.getQueryData<WorkspaceCatalog>(workspaceQueryKeys.catalog());
  const records = Array.isArray(recordsOrUpdater)
    ? recordsOrUpdater
    : recordsOrUpdater(
        queryClient.getQueryData<WorkspaceRecord[]>(workspaceQueryKeys.list()) ??
          catalog?.openWorkspaces,
      );
  if (catalog) writeWorkspaceCatalogToQuery(queryClient, { ...catalog, openWorkspaces: records });
  else queryClient.setQueryData<WorkspaceRecord[]>(workspaceQueryKeys.list(), records);
};

export const writeWorkspaceCatalogToQuery = (
  queryClient: QueryClient,
  catalog: WorkspaceCatalog,
): void => {
  void queryClient.cancelQueries({ queryKey: workspaceQueryKeys.catalog(), exact: true });
  queryClient.setQueryData<WorkspaceCatalog>(workspaceQueryKeys.catalog(), catalog);
  queryClient.setQueryData<WorkspaceRecord[]>(workspaceQueryKeys.list(), catalog.openWorkspaces);
};

/** The favorites are the same in the settings snapshot of every runner. */
export const writeAgentModelFavoritesToQueries = (
  queryClient: QueryClient,
  agentModelFavorites: AgentModelFavorite[],
): Promise<void> => {
  const queryKey = workspaceQueryKeys.settingsSnapshot();
  queryClient.setQueriesData<SettingsSnapshot>({ queryKey }, (current) =>
    current ? { ...current, agentModelFavorites } : current,
  );
  // A read that already runs can return the previous favorites.
  return queryClient.invalidateQueries({ queryKey, fetchStatus: "fetching" });
};

export const invalidateWorkspaceSettingsSnapshot = async (
  queryClient: QueryClient,
): Promise<void> => {
  const queryKey = workspaceQueryKeys.settingsSnapshot();
  await queryClient.invalidateQueries({ queryKey, exact: true });
  queryClient.removeQueries({ queryKey, type: "inactive" });
  // The caller does not wait for the snapshot of a runner that does not answer.
  void queryClient.invalidateQueries({
    queryKey,
    predicate: (query) => query.queryKey.length > queryKey.length,
  });
};

export const invalidateWorkspaceCaches = async (queryClient: QueryClient): Promise<void> => {
  await queryClient.invalidateQueries({
    queryKey: workspaceQueryKeys.list(),
  });
  await queryClient.invalidateQueries({
    queryKey: workspaceQueryKeys.catalog(),
  });
  await invalidateWorkspaceSettingsSnapshot(queryClient);
};

const queryKeyHasIdentity = (queryKey: readonly unknown[], identity: string): boolean =>
  JSON.stringify(queryKey).includes(JSON.stringify(identity));

const sharedWorkspaceQueryKeys = new Set([
  JSON.stringify(workspaceQueryKeys.list()),
  JSON.stringify(workspaceQueryKeys.catalog()),
]);

export const dropWorkspaceQueries = (queryClient: QueryClient, workspaceId: string): void => {
  dropWorkspaceConfigQueries(queryClient, workspaceId);
  const matchesRemovedWorkspace = (query: { queryKey: readonly unknown[] }): boolean => {
    const serializedKey = JSON.stringify(query.queryKey);
    if (sharedWorkspaceQueryKeys.has(serializedKey)) {
      return false;
    }

    return queryKeyHasIdentity(query.queryKey, workspaceId);
  };
  void queryClient.cancelQueries({ predicate: matchesRemovedWorkspace }, { revert: false });
  queryClient.removeQueries({ predicate: matchesRemovedWorkspace });
};

export const dropWorkspaceConfigQueries = (queryClient: QueryClient, workspaceId: string): void => {
  const filters: QueryFilters[] = [
    { queryKey: runtimeCatalogQueryKeys.repoCatalogScope(workspaceId) },
    { queryKey: workspaceQueryKeys.repoConfig(workspaceId) },
  ];
  for (const filter of filters) {
    void queryClient.cancelQueries(filter, { revert: false });
    queryClient.removeQueries(filter);
  }
};

export const pruneWorkspaceConfigQueries = (
  queryClient: QueryClient,
  openWorkspaces: WorkspaceRecord[],
): void => {
  const filter: QueryFilters = {
    predicate: ({ queryKey }) =>
      (queryKey[0] === runtimeCatalogQueryKeys.all[0] &&
        queryKey[1] === "catalog" &&
        !openWorkspaces.some((workspace) => workspace.workspaceId === queryKey[2])) ||
      (queryKey[0] === workspaceQueryKeys.all[0] &&
        queryKey[1] === "repo-config" &&
        !openWorkspaces.some((workspace) => workspace.workspaceId === queryKey[2])),
  };
  void queryClient.cancelQueries(filter, { revert: false });
  queryClient.removeQueries(filter);
};
