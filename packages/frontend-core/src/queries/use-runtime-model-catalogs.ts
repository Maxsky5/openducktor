import {
  defaultRuntimeProfileId,
  resolveRuntimeProfileId,
  type AgentRuntimePreviewModelsInput,
  type AgentRuntimes,
  RUNTIME_DESCRIPTORS_BY_KIND,
  type RuntimeKind,
  type RuntimeProfileId,
} from "@openducktor/contracts";
import type { AgentModelCatalog, AgentRuntimeCatalog } from "@openducktor/core";
import {
  type QueryClient,
  type UseQueryResult,
  useQueries,
  useQueryClient,
} from "@tanstack/react-query";
import { useCallback, useMemo } from "react";
import { sortRuntimeProfiles } from "../lib/runtime-profile-labels";
import {
  readRuntimeProfileReadiness,
  type RuntimeReadinessSnapshot,
} from "../lib/runtime-readiness";
import { normalizeWorkingDirectory } from "../lib/working-directory";
import { useHostRuntimeStatusContext } from "../sessions/session-contexts";
import {
  catalogQueryOptions,
  RUNTIME_CATALOG_STALE_TIME_MS,
  runtimeCatalogQueryKeys,
  type CachedRuntimeCatalog,
  type RuntimeCatalogRef,
  resolveRuntimeModelCatalogSurface,
  retryCatalogRead,
  retryRuntimeCatalog,
  runtimeCatalogQueryOptions,
  skippedRuntimeCatalogQueryOptions,
} from "./runtime-catalog";
import { skippedQueryOptions, SKIPPED_QUERY_KEY_SEGMENT } from "./skipped-query";
import { useRuntimeCatalogQuery } from "./use-runtime-catalog-query";

/** The model catalog of one runtime profile, as a view shows it. */
export type RuntimeModelCatalogResource = {
  catalog: AgentModelCatalog | null;
  /** No catalog is shown yet, and a read runs or waits for the runtime to become ready. */
  isLoading: boolean;
  isEnabled: boolean;
  error: string | null;
  /** Why a live read cannot run, such as a runtime that failed to start. */
  unavailableReason: string | null;
  retry: () => Promise<void>;
};

export type RuntimeModelCatalogQueryResource = RuntimeModelCatalogResource & {
  runtimeKind: RuntimeKind;
  runtimeProfileId: RuntimeProfileId;
};

export type RuntimeCatalogProfileTarget = {
  readonly runtimeKind: RuntimeKind;
  readonly runtimeProfileId: RuntimeProfileId;
  readonly executablePath?: string | undefined;
};

export type ActiveCatalogProfileLike = {
  readonly id: RuntimeProfileId;
  readonly runtimeKind: RuntimeKind;
  readonly removed?: boolean | undefined;
  readonly status?:
    | { readonly state: string; readonly configuredExecutablePath?: string }
    | null
    | undefined;
};

export const findRuntimeCatalogResource = (
  resources: readonly RuntimeModelCatalogQueryResource[],
  runtimeKind: RuntimeKind,
  runtimeProfileId?: RuntimeProfileId,
): RuntimeModelCatalogQueryResource | undefined => {
  const targetProfileId = resolveRuntimeProfileId(runtimeKind, runtimeProfileId);
  return (
    resources.find((candidate) => candidate.runtimeProfileId === targetProfileId) ??
    (runtimeProfileId === undefined
      ? resources.find((candidate) => candidate.runtimeKind === runtimeKind)
      : undefined)
  );
};

/**
 * Derives active non-disabled catalog profile targets for `allowedKinds`, falling back to
 * default profiles when no matching host profile entries are present.
 */
export const deriveActiveRuntimeProfileTargets = (
  profiles:
    | readonly ActiveCatalogProfileLike[]
    | Record<string, ActiveCatalogProfileLike>
    | null
    | undefined,
  allowedKinds: readonly RuntimeKind[],
  options?: { readonly includeExecutablePath?: boolean | undefined },
): RuntimeCatalogProfileTarget[] => {
  const allowed = new Set(allowedKinds);
  const list = Array.isArray(profiles) ? profiles : Object.values(profiles ?? {});
  const fromHost = list.filter(
    (profile) =>
      !profile.removed && allowed.has(profile.runtimeKind) && profile.status?.state !== "disabled",
  );
  if (fromHost.length > 0) {
    return sortRuntimeProfiles(fromHost, allowedKinds).map((profile): RuntimeCatalogProfileTarget =>
      options?.includeExecutablePath
        ? {
            runtimeKind: profile.runtimeKind,
            runtimeProfileId: profile.id,
            executablePath: profile.status?.configuredExecutablePath,
          }
        : {
            runtimeKind: profile.runtimeKind,
            runtimeProfileId: profile.id,
          },
    );
  }
  return allowedKinds.map((runtimeKind) => ({
    runtimeKind,
    runtimeProfileId: defaultRuntimeProfileId(runtimeKind),
  }));
};

type CatalogQueryScope = {
  repoPath: string | null;
  workingDirectory?: string | undefined;
  /** Profile targets to query. When omitted, defaults to one default profile per `runtimeKinds`. */
  runtimeProfiles?: readonly RuntimeCatalogProfileTarget[] | undefined;
  enabledProfileIds?: readonly RuntimeProfileId[] | undefined;
  runtimeKinds?: readonly RuntimeKind[] | undefined;
  enabledRuntimeKinds?: readonly RuntimeKind[] | undefined;
};

type LiveCatalogSource = {
  loadRuntimeCatalog: (runtimeRef: RuntimeCatalogRef) => Promise<AgentRuntimeCatalog>;
  loadPreviewModels?: never;
  agentRuntimes?: never;
};

type PreviewCatalogSource = {
  loadRuntimeCatalog?: never;
  loadPreviewModels: (input: AgentRuntimePreviewModelsInput) => Promise<AgentRuntimeCatalog>;
  agentRuntimes: AgentRuntimes;
};

type UseRuntimeModelCatalogsArgs = CatalogQueryScope & (LiveCatalogSource | PreviewCatalogSource);

const PREVIEW_READINESS: RuntimeReadinessSnapshot = { state: "ready", message: null };

const sourceQueryOptions = (
  repoPath: string,
  target: RuntimeCatalogProfileTarget,
  source: LiveCatalogSource | PreviewCatalogSource,
  workingDirectory = repoPath,
) => {
  const { runtimeKind, runtimeProfileId } = target;
  if (source.loadPreviewModels) {
    const executablePath =
      target.executablePath ?? source.agentRuntimes[runtimeKind].executablePath;
    return catalogQueryOptions(
      [
        "workspace-model-preview",
        normalizeWorkingDirectory(repoPath),
        runtimeKind,
        runtimeProfileId,
        executablePath,
      ],
      () => {
        const previewInput: AgentRuntimePreviewModelsInput = { repoPath, runtimeKind };
        if (runtimeProfileId !== runtimeKind) {
          previewInput.runtimeProfileId = runtimeProfileId;
        }
        return source.loadPreviewModels(previewInput);
      },
    );
  }
  const ref: RuntimeCatalogRef = {
    repoPath,
    runtimeKind,
    workingDirectory,
  };
  if (runtimeProfileId !== runtimeKind) {
    ref.runtimeProfileId = runtimeProfileId;
  }
  return runtimeCatalogQueryOptions(ref, source.loadRuntimeCatalog);
};

const skippedSourceQueryOptions = (
  target: RuntimeCatalogProfileTarget,
  source: LiveCatalogSource | PreviewCatalogSource,
) => {
  if (source.loadPreviewModels) {
    return skippedQueryOptions<CachedRuntimeCatalog>({
      queryKey: [
        "workspace-model-preview",
        SKIPPED_QUERY_KEY_SEGMENT,
        target.runtimeKind,
        target.runtimeProfileId,
      ],
      staleTime: RUNTIME_CATALOG_STALE_TIME_MS,
    });
  }
  return skippedRuntimeCatalogQueryOptions(target.runtimeProfileId);
};

/**
 * The models of the runtime profile in another folder of the workspace, the root first.
 * The folders of a workspace share its models, so a view in a new folder, such as a task worktree,
 * shows their names at once while its own catalog loads.
 */
const workspaceModelSurface = (
  queryClient: QueryClient,
  runtimeRef: RuntimeCatalogRef,
): CachedRuntimeCatalog["models"] => {
  const { repoPath, runtimeKind, runtimeProfileId } = runtimeRef;
  const rootRef: RuntimeCatalogRef = {
    repoPath,
    runtimeKind,
    workingDirectory: repoPath,
  };
  if (runtimeProfileId) {
    rootRef.runtimeProfileId = runtimeProfileId;
  }
  const root = queryClient.getQueryData<CachedRuntimeCatalog>(
    runtimeCatalogQueryKeys.catalog(rootRef),
  );
  if (root?.models?.status === "available") return root.models;
  const folders = queryClient.getQueriesData<CachedRuntimeCatalog>({
    queryKey: runtimeCatalogQueryKeys.runtimeCatalogScope({
      repoPath,
      runtimeKind,
      runtimeProfileId: resolveRuntimeProfileId(runtimeKind, runtimeProfileId),
    }),
  });
  return folders.find(([, data]) => data?.models?.status === "available")?.[1]?.models;
};

/**
 * Reads the model catalog of one runtime profile directory, with the same loading and error rules
 * as `useRuntimeModelCatalogs`. Until the directory has a catalog, it shows the models of that
 * profile in another folder of the workspace.
 */
export function useRuntimeModelCatalogQuery({
  runtimeRef,
  loadRuntimeCatalog,
  enabled = true,
}: {
  runtimeRef: RuntimeCatalogRef | null;
  loadRuntimeCatalog: LiveCatalogSource["loadRuntimeCatalog"];
  enabled?: boolean;
}): RuntimeModelCatalogResource {
  const queryClient = useQueryClient();
  const runtimeStatus = useHostRuntimeStatusContext();
  const query = useRuntimeCatalogQuery({ runtimeRef, loadRuntimeCatalog, enabled });
  const runtimeKind = runtimeRef?.runtimeKind ?? null;
  const runtimeProfileId = runtimeRef?.runtimeProfileId;
  const readiness = useMemo(
    () =>
      runtimeKind
        ? readRuntimeProfileReadiness(
            runtimeStatus,
            RUNTIME_DESCRIPTORS_BY_KIND[runtimeKind],
            runtimeProfileId,
          )
        : null,
    [runtimeKind, runtimeProfileId, runtimeStatus],
  );
  const retry = useCallback(async (): Promise<void> => {
    if (runtimeRef === null) {
      throw new Error("A runtime is required to retry the model catalog.");
    }
    await retryRuntimeCatalog({ queryClient, runtimeRef, loadRuntimeCatalog });
  }, [loadRuntimeCatalog, queryClient, runtimeRef]);
  const isEnabled = enabled && runtimeRef !== null;
  const shownQuery = useMemo(() => {
    if (query.data?.models || runtimeRef === null) return query;
    const models = workspaceModelSurface(queryClient, runtimeRef);
    return models ? { ...query, data: { ...query.data, models } } : query;
  }, [query, queryClient, runtimeRef]);
  return useMemo(
    () => toRuntimeModelCatalogResource({ query: shownQuery, readiness, isEnabled, retry }),
    [isEnabled, shownQuery, readiness, retry],
  );
}

export function useRuntimeModelCatalogs(args: UseRuntimeModelCatalogsArgs) {
  const {
    repoPath,
    workingDirectory,
    runtimeKinds,
    enabledRuntimeKinds,
    runtimeProfiles,
    enabledProfileIds,
  } = args;
  const runtimeStatus = useHostRuntimeStatusContext();
  const source = useMemo<LiveCatalogSource | PreviewCatalogSource>(() => {
    if (args.loadPreviewModels) {
      return { loadPreviewModels: args.loadPreviewModels, agentRuntimes: args.agentRuntimes };
    }
    return { loadRuntimeCatalog: args.loadRuntimeCatalog };
  }, [args.loadPreviewModels, args.agentRuntimes, args.loadRuntimeCatalog]);
  const queryClient = useQueryClient();
  const hasRepoPath = source.loadPreviewModels ? Boolean(repoPath) : repoPath !== null;
  const uniqueTargets = useMemo<RuntimeCatalogProfileTarget[]>(() => {
    const raw =
      runtimeProfiles ??
      (runtimeKinds ?? []).map((runtimeKind) => ({
        runtimeKind,
        runtimeProfileId: defaultRuntimeProfileId(runtimeKind),
      }));
    const seen = new Set<string>();
    const deduped: RuntimeCatalogProfileTarget[] = [];
    for (const target of raw) {
      if (seen.has(target.runtimeProfileId)) continue;
      seen.add(target.runtimeProfileId);
      deduped.push(target);
    }
    return deduped;
  }, [runtimeKinds, runtimeProfiles]);

  const enabledRuntimeKindSet = useMemo(
    () => new Set(enabledRuntimeKinds ?? []),
    [enabledRuntimeKinds],
  );
  const enabledProfileIdSet = useMemo(
    () => (enabledProfileIds ? new Set(enabledProfileIds) : null),
    [enabledProfileIds],
  );
  const isTargetEnabled = useCallback(
    (target: RuntimeCatalogProfileTarget): boolean =>
      enabledProfileIdSet
        ? enabledProfileIdSet.has(target.runtimeProfileId)
        : enabledRuntimeKindSet.has(target.runtimeKind),
    [enabledProfileIdSet, enabledRuntimeKindSet],
  );

  // A preview read does not use the shared runtime, so only live reads wait for it.
  const readinessByTarget = useMemo(
    () =>
      uniqueTargets.map((target) =>
        source.loadPreviewModels
          ? PREVIEW_READINESS
          : readRuntimeProfileReadiness(
              runtimeStatus,
              RUNTIME_DESCRIPTORS_BY_KIND[target.runtimeKind],
              target.runtimeProfileId,
            ),
      ),
    [runtimeStatus, source, uniqueTargets],
  );
  const catalogQueries = useQueries({
    queries: uniqueTargets.map((target, index) => {
      return {
        ...(repoPath
          ? sourceQueryOptions(repoPath, target, source, workingDirectory)
          : skippedSourceQueryOptions(target, source)),
        enabled:
          hasRepoPath && isTargetEnabled(target) && readinessByTarget[index]?.state === "ready",
      };
    }),
  });

  const resources = useMemo<RuntimeModelCatalogQueryResource[]>(
    () =>
      uniqueTargets.map((target, index) => {
        const query = catalogQueries[index];
        if (!query) {
          throw new Error(
            `Missing model catalog query for runtime profile '${target.runtimeProfileId}'.`,
          );
        }
        const retry = async (): Promise<void> => {
          if (!repoPath && source.loadPreviewModels) {
            throw new Error("Choose a repository before retrying its models.");
          }
          if (repoPath === null) {
            throw new Error("A repository path is required to retry the model catalog.");
          }
          await retryCatalogRead(
            queryClient,
            sourceQueryOptions(repoPath, target, source, workingDirectory),
          );
        };
        return {
          runtimeKind: target.runtimeKind,
          runtimeProfileId: target.runtimeProfileId,
          ...toRuntimeModelCatalogResource({
            query,
            readiness: readinessByTarget[index] ?? null,
            isEnabled: hasRepoPath && isTargetEnabled(target),
            retry,
          }),
        };
      }),
    [
      catalogQueries,
      hasRepoPath,
      isTargetEnabled,
      queryClient,
      readinessByTarget,
      repoPath,
      source,
      uniqueTargets,
      workingDirectory,
    ],
  );

  return { resources } satisfies { resources: RuntimeModelCatalogQueryResource[] };
}

/**
 * Builds what a view shows for one model catalog read. A runtime that is not ready hides an
 * earlier read error, so the view offers no retry that the runtime cannot serve.
 */
const toRuntimeModelCatalogResource = ({
  query,
  readiness,
  isEnabled,
  retry,
}: {
  query: Pick<UseQueryResult<CachedRuntimeCatalog, Error>, "data" | "error" | "isFetching">;
  readiness: RuntimeReadinessSnapshot | null;
  isEnabled: boolean;
  retry: () => Promise<void>;
}): RuntimeModelCatalogResource => {
  const surface = resolveRuntimeModelCatalogSurface(query.data?.models, query.error);
  const isWaitingForRuntime = readiness?.state === "checking";
  return {
    catalog: surface.catalog,
    isLoading: isEnabled && surface.catalog === null && (query.isFetching || isWaitingForRuntime),
    isEnabled,
    error: readiness?.state === "ready" ? surface.error : null,
    unavailableReason: readiness?.state === "blocked" ? readiness.message : null,
    retry,
  };
};
