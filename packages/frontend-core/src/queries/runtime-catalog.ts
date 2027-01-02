import type { HostClient } from "@openducktor/host-client";
import {
  resolveRuntimeProfileId,
  runtimeKindSchema,
  type RepoRuntimeRef,
  type RuntimeKind,
  type RuntimeProfileId,
} from "@openducktor/contracts";
import type {
  AgentFileSearchResult,
  AgentModelCatalog,
  AgentRuntimeCatalog,
  AgentRuntimeCatalogSurface,
  RuntimeWorkingDirectoryRef,
} from "@openducktor/core";
import { type QueryKey, type QueryClient, queryOptions } from "@tanstack/react-query";
import { errorMessage } from "../lib/errors";
import { type CatalogOwner, readWithModelSettings, withModelChoices } from "./model-settings-reads";
import { normalizeWorkingDirectory } from "../lib/working-directory";
import { SKIPPED_QUERY_KEY_SEGMENT, skippedQueryOptions } from "./skipped-query";

/** The catalog of a runtime profile in a folder. A No project draft has no folder yet. */
export type RuntimeCatalogRef = Omit<RuntimeWorkingDirectoryRef, "workingDirectory"> & {
  workingDirectory?: string | undefined;
  runtimeProfileId?: RuntimeProfileId | undefined;
};

type RuntimeFolderRef = RuntimeCatalogRef & { workingDirectory: string };

const catalogDirectoryKey = (workingDirectory: string | undefined) =>
  workingDirectory === undefined ? null : normalizeWorkingDirectory(workingDirectory);

export const RUNTIME_CATALOG_STALE_TIME_MS = 30 * 60_000;
const RUNTIME_FILE_SEARCH_STALE_TIME_MS = 15_000;

const runtimeCatalogKey = ["runtime-catalog"] as const;

export const runtimeCatalogQueryKeys = {
  all: runtimeCatalogKey,
  skipped: [...runtimeCatalogKey, SKIPPED_QUERY_KEY_SEGMENT] as const,
  allCatalogs: [...runtimeCatalogKey, "catalog"] as const,
  // Exact key for one runtime profile working directory read.
  catalog: ({
    runnerId,
    workspaceId,
    runtimeKind,
    runtimeProfileId,
    workingDirectory,
  }: RuntimeCatalogRef) =>
    [
      ...runtimeCatalogQueryKeys.repoCatalogScope(workspaceId),
      runnerId,
      runtimeKind,
      resolveRuntimeProfileId(runtimeKind, runtimeProfileId),
      catalogDirectoryKey(workingDirectory),
    ] as const,
  preview: (
    runnerId: string,
    repoPath: string,
    runtimeKind: RuntimeKind,
    runtimeProfileId: RuntimeProfileId,
    executablePath: string,
  ) =>
    [
      "workspace-model-preview",
      runnerId,
      repoPath,
      runtimeKind,
      runtimeProfileId,
      executablePath,
    ] as const,
  matchesModelCatalog: (key: QueryKey, runnerId: string, profile: RuntimeProfileId) =>
    (key[0] === "workspace-model-preview" && key[1] === runnerId && key[4] === profile) ||
    (key[3] === runnerId && runtimeCatalogQueryKeys.matchesCatalogRuntimeProfile(key, profile)),
  /** The runner and the runtime of a live or a preview catalog key. */
  catalogOwner: (key: QueryKey): CatalogOwner | null => {
    const isPreview = key[0] === "workspace-model-preview";
    if (!isPreview && (key[0] !== runtimeCatalogKey[0] || key[1] !== "catalog")) return null;
    const [runnerId, kind] = isPreview ? [key[1], key[3]] : [key[3], key[4]];
    const runtimeKind = runtimeKindSchema.safeParse(kind);
    return runnerId && runtimeKind.success
      ? { runnerId: String(runnerId), runtimeKind: runtimeKind.data }
      : null;
  },
  /** True for a catalog key of this runtime kind in any workspace or directory. */
  matchesCatalogRuntimeKind: (key: QueryKey, runtimeKind: RuntimeKind): boolean =>
    key[0] === runtimeCatalogKey[0] && key[1] === "catalog" && key[4] === runtimeKind,
  /** True for a catalog key of this runtime profile in any workspace or directory. */
  matchesCatalogRuntimeProfile: (key: QueryKey, runtimeProfileId: RuntimeProfileId): boolean =>
    key[0] === runtimeCatalogKey[0] && key[1] === "catalog" && key[5] === runtimeProfileId,
  /** Prefix key of the catalogs of one workspace on every runner. */
  repoCatalogScope: (workspaceId: string) =>
    [...runtimeCatalogQueryKeys.all, "catalog", workspaceId] as const,
  // Prefix key for invalidation. Omit workingDirectory to cover all directories of the profile.
  runtimeCatalogScope: ({
    runnerId,
    workspaceId,
    runtimeKind,
    runtimeProfileId,
    workingDirectory,
  }: RepoRuntimeRef & {
    runtimeProfileId?: RuntimeProfileId | undefined;
    workingDirectory?: string | undefined;
  }) =>
    [
      ...runtimeCatalogQueryKeys.repoCatalogScope(workspaceId),
      runnerId,
      runtimeKind,
      ...(runtimeProfileId !== undefined || workingDirectory !== undefined
        ? [resolveRuntimeProfileId(runtimeKind, runtimeProfileId)]
        : []),
      ...(workingDirectory !== undefined ? [normalizeWorkingDirectory(workingDirectory)] : []),
    ] as const,
  repoFileSearch: (
    { runnerId, workspaceId, runtimeKind, runtimeProfileId, workingDirectory }: RuntimeFolderRef,
    query: string,
  ) =>
    [
      ...runtimeCatalogQueryKeys.all,
      "file-search",
      workspaceId,
      runnerId,
      runtimeKind,
      resolveRuntimeProfileId(runtimeKind, runtimeProfileId),
      normalizeWorkingDirectory(workingDirectory),
      query,
    ] as const,
};

/** After a failed model read, the cache keeps the last models it had. */
export type CachedModelSurface =
  | { status: "available"; catalog: AgentModelCatalog }
  | { status: "failed"; message: string; lastCatalog?: AgentModelCatalog };

export type CachedRuntimeCatalog = Omit<AgentRuntimeCatalog, "models"> & {
  models?: CachedModelSurface | undefined;
  /** The first read still runs, and it waits for MCP servers. Only their prompts are missing. */
  mcpPromptsPending?: true | undefined;
};

/** True when a catalog read returned a surface that failed, such as models that did not load. */
export const hasFailedCatalogSurface = (catalog: CachedRuntimeCatalog | undefined): boolean =>
  [catalog?.models, catalog?.slashCommands, catalog?.skills, catalog?.subagents].some(
    (surface) => surface?.status === "failed",
  );

/** A partial catalog is always stale, so each new view reads the complete one. */
export const runtimeCatalogStaleTime = (query: {
  readonly state: { readonly data: CachedRuntimeCatalog | undefined };
}): number => (query.state.data?.mcpPromptsPending ? 0 : RUNTIME_CATALOG_STALE_TIME_MS);

/**
 * Shows a partial catalog while the first read of its folder runs. The answer of that read replaces
 * it. A complete catalog never changes here.
 */
export const showPartialRuntimeCatalog = (
  queryClient: QueryClient,
  runtimeRef: RuntimeCatalogRef,
  catalog: AgentRuntimeCatalog,
): void => {
  const queryKey = runtimeCatalogQueryKeys.catalog(runtimeRef);
  const state = queryClient.getQueryState<CachedRuntimeCatalog>(queryKey);
  if (state?.fetchStatus !== "fetching" || state.data !== undefined) return;
  queryClient.setQueryData<CachedRuntimeCatalog>(queryKey, { ...catalog, mcpPromptsPending: true });
};

/**
 * Reads the catalog of one folder again after a report of a live session. A read that shows a
 * partial catalog continues, like each first read, so a session that starts does not delay it.
 */
export const invalidateReportedRuntimeCatalog = (
  queryClient: QueryClient,
  runtimeRef: Parameters<typeof runtimeCatalogQueryKeys.runtimeCatalogScope>[0],
): Promise<void> => {
  const filters = { queryKey: runtimeCatalogQueryKeys.runtimeCatalogScope(runtimeRef) };
  const state = queryClient.getQueryState<CachedRuntimeCatalog>(filters.queryKey);
  return state?.data?.mcpPromptsPending
    ? queryClient.invalidateQueries(filters, { cancelRefetch: false })
    : queryClient.invalidateQueries(filters);
};

/** The folder in the query key of a preview without a repository. */
const HOME_FOLDER = "";

/** The models of a runner without a repository, which previews them in its home folder. */
export const runnerPreviewQueryOptions = (
  host: Pick<HostClient, "agentRuntimePreviewModels">,
  runnerId: string,
  runtimeKind: RuntimeKind,
  runtimeProfileId: RuntimeProfileId,
  executablePath = "",
) =>
  catalogQueryOptions(
    runtimeCatalogQueryKeys.preview(
      runnerId,
      HOME_FOLDER,
      runtimeKind,
      runtimeProfileId,
      executablePath,
    ),
    () =>
      host.agentRuntimePreviewModels({
        runnerId,
        runtimeKind,
        ...(runtimeProfileId !== runtimeKind && { runtimeProfileId }),
      }),
  );

/** Previews need a time limit because they have no workspace close event. */
export const catalogQueryOptions = (
  queryKey: QueryKey,
  loadCatalog: () => Promise<AgentRuntimeCatalog>,
) =>
  queryOptions<CachedRuntimeCatalog, Error, CachedRuntimeCatalog, QueryKey>({
    queryKey,
    queryFn: ({ client }): Promise<CachedRuntimeCatalog> => {
      const owner = runtimeCatalogQueryKeys.catalogOwner(queryKey);
      return readWithModelSettings<CachedRuntimeCatalog>(
        client,
        async () =>
          withLastModels(client.getQueryData<CachedRuntimeCatalog>(queryKey), await loadCatalog()),
        (catalog, settings) =>
          owner ? withModelChoices(client, catalog, settings, owner) : catalog,
      );
    },
    staleTime: runtimeCatalogStaleTime,
    gcTime: 60 * 60_000,
    retry: false,
  });

export const runtimeCatalogQueryOptions = (
  runtimeRef: RuntimeCatalogRef,
  loadRuntimeCatalog: (runtimeRef: RuntimeCatalogRef) => Promise<AgentRuntimeCatalog>,
): ReturnType<typeof catalogQueryOptions> => ({
  ...catalogQueryOptions(runtimeCatalogQueryKeys.catalog(runtimeRef), () =>
    loadRuntimeCatalog(runtimeRef),
  ),
  gcTime: Number.POSITIVE_INFINITY,
});

export const skippedRuntimeCatalogQueryOptions = (keySegment?: string) =>
  skippedQueryOptions<CachedRuntimeCatalog>({
    queryKey: keySegment
      ? [...runtimeCatalogQueryKeys.skipped, keySegment]
      : runtimeCatalogQueryKeys.skipped,
    staleTime: RUNTIME_CATALOG_STALE_TIME_MS,
  });

/**
 * Marks the entry stale first: fetchQuery skips the network for a fresh entry.
 * A failed read lands in the query error path.
 */
export const retryCatalogRead = async (
  queryClient: QueryClient,
  options: ReturnType<typeof catalogQueryOptions>,
): Promise<void> => {
  await queryClient.invalidateQueries({
    queryKey: options.queryKey,
    exact: true,
    refetchType: "none",
  });
  await queryClient.fetchQuery(options).catch(() => undefined);
};

export type RetryRuntimeCatalogArgs = {
  queryClient: QueryClient;
  runtimeRef: RuntimeCatalogRef;
  loadRuntimeCatalog: (runtimeRef: RuntimeCatalogRef) => Promise<AgentRuntimeCatalog>;
};

export const retryRuntimeCatalog = ({
  queryClient,
  runtimeRef,
  loadRuntimeCatalog,
}: RetryRuntimeCatalogArgs): Promise<void> =>
  retryCatalogRead(queryClient, runtimeCatalogQueryOptions(runtimeRef, loadRuntimeCatalog));

export type ResolvedRuntimeCatalogSurface<Catalog> = {
  catalog: Catalog | null;
  error: string | null;
};

/**
 * A query error hides retained data, even while a retry runs. Without a query
 * error, a failed surface reports its own message.
 */
export const resolveRuntimeCatalogSurface = <Catalog>(
  surface: AgentRuntimeCatalogSurface<Catalog> | undefined,
  queryError?: Error | null,
): ResolvedRuntimeCatalogSurface<Catalog> => {
  if (queryError !== null && queryError !== undefined) {
    return { catalog: null, error: errorMessage(queryError) };
  }
  if (surface?.status === "available") {
    return { catalog: surface.catalog, error: null };
  }
  if (surface?.status === "failed") {
    return { catalog: null, error: surface.message };
  }
  return { catalog: null, error: null };
};

/** A failed refresh, rejected or with failed models, keeps the last models next to its error. */
export const resolveRuntimeModelCatalogSurface = (
  surface: CachedModelSurface | undefined,
  queryError: Error | null,
): ResolvedRuntimeCatalogSurface<AgentModelCatalog> => {
  const catalog = lastModelCatalog(surface);
  if (queryError !== null) {
    return { catalog, error: errorMessage(queryError) };
  }
  return { catalog, error: surface?.status === "failed" ? surface.message : null };
};

export const repoRuntimeFileSearchQueryOptions = (
  runtimeRef: RuntimeFolderRef,
  query: string,
  loadRepoRuntimeFileSearch: (
    runtimeRef: RuntimeFolderRef,
    query: string,
  ) => Promise<AgentFileSearchResult[]>,
) =>
  queryOptions<AgentFileSearchResult[], Error, AgentFileSearchResult[], QueryKey>({
    queryKey: runtimeCatalogQueryKeys.repoFileSearch(runtimeRef, query),
    queryFn: (): Promise<AgentFileSearchResult[]> => loadRepoRuntimeFileSearch(runtimeRef, query),
    staleTime: RUNTIME_FILE_SEARCH_STALE_TIME_MS,
  });

/**
 * A read that returns failed models keeps the models of the previous read, so a view never hides
 * loaded models. The other surfaces take the new read as it is.
 */
const withLastModels = (
  previous: CachedRuntimeCatalog | undefined,
  read: AgentRuntimeCatalog,
): CachedRuntimeCatalog => {
  const lastCatalog = lastModelCatalog(previous?.models);
  if (read.models?.status !== "failed" || lastCatalog === null) {
    return read;
  }
  return { ...read, models: { ...read.models, lastCatalog } };
};

const lastModelCatalog = (models: CachedModelSurface | undefined): AgentModelCatalog | null => {
  if (models?.status === "available") {
    return models.catalog;
  }
  return models?.lastCatalog ?? null;
};
