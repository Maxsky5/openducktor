import { useRuntimeAvailabilityContext } from "../app-state/app-state-contexts";
import { checkoutRuntimeRef } from "../sessions/agent-orchestrator/support/session-runtime-ref";
import {
  defaultRuntimeProfileId,
  resolveRuntimeProfileId,
  type AgentRuntimePreviewModelsInput,
  type AgentRuntimes,
  RUNTIME_DESCRIPTORS_BY_KIND,
  type RuntimeKind,
  type RuntimeProfileId,
} from "@openducktor/contracts";
import {
  type AgentModelCatalog,
  type AgentModelSelection,
  type AgentRuntimeCatalog,
  sessionModelDescriptor,
} from "@openducktor/core";
import {
  type QueryClient,
  type QueryKey,
  type UseQueryResult,
  useQueries,
  useQueryClient,
} from "@tanstack/react-query";
import { useCallback, useMemo, useSyncExternalStore } from "react";
import { isRuntimeProfileEnabled } from "../lib/runtime-profile-eligibility";
import { sortRuntimeProfiles } from "../lib/runtime-profile-labels";
import {
  readRuntimeProfileReadiness,
  type RuntimeReadinessSnapshot,
} from "../lib/runtime-readiness";
import {
  readableCheckout,
  type WorkspaceCheckoutRef,
  type WorkspaceRunnerRef,
} from "../workspaces/workspace-runner";
import {
  useOptionalHostRuntimeStatus,
  useHostRuntimeProfiles,
  useHostRuntimeStatusContext,
} from "../sessions/session-contexts";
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
    | {
        readonly enabled: boolean;
        readonly state: string;
        readonly configuredExecutablePath?: string;
      }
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
 * Derives enabled catalog profile targets for `allowedKinds`. Falls back to default profiles only
 * when no matching host profile entries are present. A disabled profile stays out of the result,
 * even when every matching profile is disabled.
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
  const matching = list.filter((profile) => !profile.removed && allowed.has(profile.runtimeKind));
  if (matching.length === 0) {
    return allowedKinds.map((runtimeKind) => ({
      runtimeKind,
      runtimeProfileId: defaultRuntimeProfileId(runtimeKind),
    }));
  }
  const fromHost = matching.filter((profile) =>
    isRuntimeProfileEnabled(profile.status, profile.runtimeKind, allowed),
  );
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
};

/** The live catalogs shared by workspace drafts and the runner's favorites. */
export function useWorkspaceModelCatalogs(checkout: WorkspaceRunnerRef | null) {
  const runtime = useRuntimeAvailabilityContext(checkout?.runnerId);
  const hostProfiles = useHostRuntimeProfiles(checkout?.runnerId);
  const runtimeKinds = useMemo(
    () => runtime.availableRuntimeDefinitions.map(({ kind }) => kind),
    [runtime.availableRuntimeDefinitions],
  );
  const runtimeProfiles = useMemo(
    () => (checkout ? deriveActiveRuntimeProfileTargets(hostProfiles, runtimeKinds) : []),
    [checkout, hostProfiles, runtimeKinds],
  );
  const { resources } = useRuntimeModelCatalogs({
    checkout,
    runtimeProfiles,
    enabledRuntimeKinds: runtimeKinds,
    loadRuntimeCatalog: runtime.loadRepoRuntimeCatalog,
  });
  return { runtime, hostProfiles, runtimeProfiles, runtimeKinds, resources };
}

type CatalogQueryScope = {
  /**
   * The checkout of the workspace, a stable object such as `useWorkspaceCheckout` gives. Its
   * repository folder is the default working directory. An offline runner gives no folder, so its
   * last known models show.
   */
  checkout: WorkspaceRunnerRef | null;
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
  checkout: WorkspaceCheckoutRef,
  target: RuntimeCatalogProfileTarget,
  source: LiveCatalogSource | PreviewCatalogSource,
  workingDirectory = checkout.repoPath,
) => {
  const { runnerId } = checkout;
  const { runtimeKind, runtimeProfileId } = target;
  if (source.loadPreviewModels) {
    const executablePath =
      target.executablePath ?? source.agentRuntimes[runtimeKind].executablePath;
    return catalogQueryOptions(
      runtimeCatalogQueryKeys.preview(
        runnerId,
        checkout.repoPath,
        runtimeKind,
        runtimeProfileId,
        executablePath,
      ),
      () => {
        const previewInput: AgentRuntimePreviewModelsInput = {
          runnerId,
          repoPath: checkout.repoPath,
          runtimeKind,
        };
        if (runtimeProfileId !== runtimeKind) {
          previewInput.runtimeProfileId = runtimeProfileId;
        }
        return source.loadPreviewModels(previewInput);
      },
    );
  }
  return runtimeCatalogQueryOptions(
    checkoutRuntimeRef(checkout, {
      runtimeKind,
      runtimeProfileId: runtimeProfileId !== runtimeKind ? runtimeProfileId : undefined,
      workingDirectory,
    }),
    source.loadRuntimeCatalog,
  );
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

const availableModels = (
  catalogs: readonly [QueryKey, CachedRuntimeCatalog | undefined][],
): CachedRuntimeCatalog["models"] =>
  catalogs.find(([, data]) => data?.models?.status === "available")?.[1]?.models;

/**
 * The models of the runtime profile in another folder on the same runner, first in a folder of the
 * same workspace. Those folders mostly have the same models, so a view in a new folder, such as a
 * task worktree or a session of another workspace, shows their names at once while its own catalog
 * loads.
 */
const runnerModelSurface = (
  queryClient: QueryClient,
  runtimeRef: Omit<RuntimeCatalogRef, "workingDirectory">,
): CachedRuntimeCatalog["models"] => {
  const { runnerId, workspaceId, runtimeKind, runtimeProfileId } = runtimeRef;
  const folders = queryClient.getQueriesData<CachedRuntimeCatalog>({
    queryKey: runtimeCatalogQueryKeys.runtimeCatalogScope({
      runnerId,
      workspaceId,
      runtimeKind,
      runtimeProfileId: resolveRuntimeProfileId(runtimeKind, runtimeProfileId),
    }),
  });
  const inWorkspace = availableModels(folders);
  if (inWorkspace) return inWorkspace;
  const profileId = resolveRuntimeProfileId(runtimeKind, runtimeProfileId);
  return availableModels(
    queryClient.getQueriesData<CachedRuntimeCatalog>({
      queryKey: runtimeCatalogQueryKeys.allCatalogs,
      predicate: ({ queryKey }) =>
        runtimeCatalogQueryKeys.matchesModelCatalog(queryKey, runnerId, profileId),
    }),
  );
};

/**
 * The fresh models of the runtime profile in another folder on the same runner, first in a folder
 * of the same workspace, when they list `model`. A read of the folder itself always wins, also one
 * that runs or failed.
 */
const freshRunnerModels = (
  queryClient: QueryClient,
  runtimeRef: RuntimeCatalogRef,
  model: Pick<AgentModelSelection, "providerId" | "modelId">,
): CachedRuntimeCatalog["models"] => {
  const { runnerId, workspaceId, runtimeKind, runtimeProfileId } = runtimeRef;
  const own = queryClient
    .getQueryCache()
    .find<CachedRuntimeCatalog, Error>({ queryKey: runtimeCatalogQueryKeys.catalog(runtimeRef) });
  if (own) {
    const { data, error, fetchStatus } = own.state;
    const isFresh = !own.isStaleByTime(RUNTIME_CATALOG_STALE_TIME_MS);
    const hasFailed = error !== null || data?.models?.status === "failed";
    if (isFresh || hasFailed || fetchStatus !== "idle") return undefined;
  }
  const profileId = resolveRuntimeProfileId(runtimeKind, runtimeProfileId);
  const workspaceScope = runtimeCatalogQueryKeys.repoCatalogScope(workspaceId);
  const modelsIn = (queryKey: QueryKey): CachedRuntimeCatalog["models"] =>
    queryClient
      .getQueriesData<CachedRuntimeCatalog>({
        queryKey,
        predicate: (query) =>
          runtimeCatalogQueryKeys.matchesModelCatalog(query.queryKey, runnerId, profileId) &&
          !query.isStaleByTime(RUNTIME_CATALOG_STALE_TIME_MS),
      })
      .map(([, catalog]) => catalog?.models)
      .find(
        (models) =>
          models?.status === "available" && sessionModelDescriptor(models.catalog, model) !== null,
      );
  return modelsIn(workspaceScope) ?? modelsIn(runtimeCatalogQueryKeys.allCatalogs);
};

/**
 * Reads the model catalog of one runtime profile directory, with the same loading and error rules
 * as `useRuntimeModelCatalogs`. Until the directory has a catalog, it shows the models of that
 * profile in another folder on the same runner.
 *
 * A catalog read can start a runtime process with every MCP server of the user. A view that only
 * describes one model passes it as `describedModel`. The hook then starts no read when a fresh
 * catalog of that profile on the runner lists the model.
 */
export function useRuntimeModelCatalogQuery({
  runtimeRef,
  loadRuntimeCatalog,
  enabled = true,
  describedModel = null,
}: {
  runtimeRef: RuntimeCatalogRef | null;
  loadRuntimeCatalog: LiveCatalogSource["loadRuntimeCatalog"];
  enabled?: boolean;
  describedModel?: Pick<AgentModelSelection, "providerId" | "modelId"> | null;
}): RuntimeModelCatalogResource {
  const queryClient = useQueryClient();
  const runtimeStatus = useHostRuntimeStatusContext(runtimeRef?.runnerId);
  const isDescribing = describedModel !== null;
  const subscribeToCatalogs = useCallback(
    (onChange: () => void) =>
      isDescribing ? queryClient.getQueryCache().subscribe(onChange) : () => {},
    [isDescribing, queryClient],
  );
  const readKnownModels = () =>
    describedModel && runtimeRef
      ? freshRunnerModels(queryClient, runtimeRef, describedModel)
      : undefined;
  const knownModels = useSyncExternalStore(subscribeToCatalogs, readKnownModels, readKnownModels);
  const query = useRuntimeCatalogQuery({
    runtimeRef,
    loadRuntimeCatalog,
    enabled: enabled && !knownModels,
  });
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
    if (knownModels) return { data: { models: knownModels }, error: null, isFetching: false };
    if (query.data?.models || runtimeRef === null) return query;
    const models = runnerModelSurface(queryClient, runtimeRef);
    return models ? { ...query, data: { ...query.data, models } } : query;
  }, [knownModels, query, queryClient, runtimeRef]);
  return useMemo(
    () => toRuntimeModelCatalogResource({ query: shownQuery, readiness, isEnabled, retry }),
    [isEnabled, shownQuery, readiness, retry],
  );
}

type CatalogRead = Pick<
  UseQueryResult<CachedRuntimeCatalog, Error>,
  "data" | "error" | "isFetching"
>;

// A combined result keeps its identity until a read changes, so the model pickers keep their props.
const catalogReads = (results: UseQueryResult<CachedRuntimeCatalog, Error>[]): CatalogRead[] =>
  results.map(({ data, error, isFetching }) => ({ data, error, isFetching }));

export function useRuntimeModelCatalogs(args: UseRuntimeModelCatalogsArgs) {
  const {
    checkout: runnerWorkspace,
    workingDirectory,
    runtimeKinds,
    enabledRuntimeKinds,
    runtimeProfiles,
    enabledProfileIds,
  } = args;
  const checkout = readableCheckout(runnerWorkspace);
  const runtimeStatus = useOptionalHostRuntimeStatus(runnerWorkspace?.runnerId);
  const source = useMemo<LiveCatalogSource | PreviewCatalogSource>(() => {
    if (args.loadPreviewModels) {
      return { loadPreviewModels: args.loadPreviewModels, agentRuntimes: args.agentRuntimes };
    }
    return { loadRuntimeCatalog: args.loadRuntimeCatalog };
  }, [args.loadPreviewModels, args.agentRuntimes, args.loadRuntimeCatalog]);
  const queryClient = useQueryClient();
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
  const readinessByTarget = useMemo(() => {
    if (!uniqueTargets.length) return [];
    if (!runtimeStatus)
      throw new Error("Runtime catalogs require the host runtime status provider.");
    return uniqueTargets.map((target) =>
      source.loadPreviewModels
        ? PREVIEW_READINESS
        : readRuntimeProfileReadiness(
            runtimeStatus,
            RUNTIME_DESCRIPTORS_BY_KIND[target.runtimeKind],
            target.runtimeProfileId,
          ),
    );
  }, [runtimeStatus, source, uniqueTargets]);
  const catalogQueries = useQueries({
    queries: uniqueTargets.map((target, index) => {
      return {
        ...(checkout
          ? sourceQueryOptions(checkout, target, source, workingDirectory)
          : skippedSourceQueryOptions(target, source)),
        enabled:
          checkout !== null &&
          isTargetEnabled(target) &&
          readinessByTarget[index]?.state === "ready",
      };
    }),
    combine: catalogReads,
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
          if (checkout === null) {
            throw new Error("Choose a repository before retrying its models.");
          }
          await retryCatalogRead(
            queryClient,
            sourceQueryOptions(checkout, target, source, workingDirectory),
          );
        };
        // A worktree shares the models of this runner and profile. An offline runner has no folder.
        const models =
          !query.data?.models &&
          runnerWorkspace &&
          (!checkout || (workingDirectory && workingDirectory !== checkout.repoPath)) &&
          source.loadRuntimeCatalog
            ? runnerModelSurface(queryClient, { ...runnerWorkspace, ...target })
            : undefined;
        return {
          runtimeKind: target.runtimeKind,
          runtimeProfileId: target.runtimeProfileId,
          ...toRuntimeModelCatalogResource({
            query: models ? { ...query, data: { ...query.data, models } } : query,
            readiness: readinessByTarget[index] ?? null,
            isEnabled: runnerWorkspace !== null && isTargetEnabled(target),
            retry,
          }),
        };
      }),
    [
      catalogQueries,
      checkout,
      isTargetEnabled,
      queryClient,
      readinessByTarget,
      runnerWorkspace,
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
