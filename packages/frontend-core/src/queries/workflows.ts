import {
  type WorkspaceRef,
  type TaskCard,
  type WorkspaceWorkflowContext,
} from "@openducktor/contracts";
import {
  compileWorkflowCatalog,
  requireCatalogWorkflow,
  resolveWorkflowTaskCards,
  workflowReferenceKey,
  type CatalogWorkflow,
  type CompiledWorkflowCatalog,
  type ResolvedTaskCard,
} from "@openducktor/workflows";
import {
  queryOptions,
  QueryObserver,
  type FetchQueryOptions,
  type QueryClient,
  type QueryKey,
  type QueryState,
} from "@tanstack/react-query";
import { skippedQueryOptions } from "./skipped-query";
import { workspaceScopeValue } from "./workspace-scope";
import { connectionHost } from "../connection/client-connection";

export const workflowQueryKeys = {
  all: ["workflows"] as const,
  catalog: ["workflows", "catalog"] as const,
  workspaces: ["workflows", "workspace"] as const,
  workspace: (scope: WorkspaceRef, runnerId?: string) =>
    [
      "workflows",
      "workspace",
      workspaceScopeValue(scope),
      ...(runnerId ? [runnerId] : []),
    ] as const,
  skipped: ["workflows", "skipped"] as const,
};

/** The host catalog. Each definition compiles once per catalog read. */
export const workflowCatalogQueryOptions = () =>
  queryOptions({
    queryKey: workflowQueryKeys.catalog,
    queryFn: async ({ client, signal }) => {
      try {
        return compileWorkflowCatalog(await connectionHost(client).workflowCatalogGet(signal));
      } catch (cause) {
        throw new Error(
          `Workflow catalog could not load. Check the host connection and version, then restart the host and refresh tasks. ${cause instanceof Error ? cause.message : String(cause)}`,
          { cause },
        );
      }
    },
    staleTime: Infinity,
  });

/** The board, workflows, and creation workflows of one workspace. The host checks the inventory. */
export type WorkspaceWorkflows = {
  readonly catalog: CompiledWorkflowCatalog;
  readonly context: WorkspaceWorkflowContext;
  readonly workflows: readonly CatalogWorkflow[];
  /** The latest version of each enabled workflow. The default comes first. */
  readonly newTaskWorkflows: readonly CatalogWorkflow[];
  /** The default workflow for new tasks. */
  readonly newTaskWorkflow: CatalogWorkflow;
};

export const workspaceWorkflows = (
  catalog: CompiledWorkflowCatalog,
  context: WorkspaceWorkflowContext,
): WorkspaceWorkflows => {
  if (catalog.hostInstanceId !== context.hostInstanceId)
    throw new Error(
      `Workflow catalog belongs to host "${catalog.hostInstanceId}", but the board belongs to "${context.hostInstanceId}". Reconnect before continuing.`,
    );
  return {
    catalog,
    context,
    workflows: context.workflows.map((reference) => requireCatalogWorkflow(catalog, reference)),
    newTaskWorkflows: context.newTaskWorkflows.map((reference) =>
      requireCatalogWorkflow(catalog, reference),
    ),
    newTaskWorkflow: requireCatalogWorkflow(catalog, context.newTaskWorkflow),
  };
};

const contextReferences = (context: WorkspaceWorkflowContext) => [
  ...context.workflows,
  ...context.newTaskWorkflows,
  context.newTaskWorkflow,
];

/**
 * Starts a new read of a query. A read that is in progress may predate a host change, so it stops
 * and its waiters receive the new read.
 */
const fetchAgain = <T, K extends QueryKey>(
  queryClient: QueryClient,
  options: FetchQueryOptions<T, Error, T, K>,
): Promise<T> => {
  const defaulted = queryClient.defaultQueryOptions(options);
  return queryClient
    .getQueryCache()
    .build(queryClient, defaulted)
    .fetch(defaulted, { cancelRefetch: true });
};

/**
 * Waits for a read that other queries and views share. TanStack Query cancels a read when its last
 * observer leaves, and then a query that waits for it never ends. This observer keeps the read when
 * a view closes. A recovery still cancels it.
 */
const fetchShared = async <T, K extends QueryKey>(
  queryClient: QueryClient,
  options: FetchQueryOptions<T, Error, T, K> & { queryKey: K },
): Promise<T> => {
  const release = new QueryObserver(queryClient, { ...options, enabled: false }).subscribe(
    () => {},
  );
  try {
    return await queryClient.fetchQuery(options);
  } finally {
    release();
  }
};

/**
 * The host resolves and checks the board; the client checks it against the same catalog read.
 * Versions never change, so a cached catalog serves every version that it holds. A context that
 * names a version that the cached catalog lacks, such as a new publication, reads the catalog
 * again once.
 */
export const workspaceWorkflowQueryOptions = (scope: WorkspaceRef, runnerId?: string) =>
  queryOptions<WorkspaceWorkflows, Error, WorkspaceWorkflows, QueryKey>({
    queryKey: workflowQueryKeys.workspace(scope, runnerId),
    queryFn: async ({ client, signal }) => {
      const [cached, context] = await Promise.all([
        // A library change marks the catalog stale, so the next workspace read gets current roles.
        fetchShared(client, workflowCatalogQueryOptions()),
        connectionHost(client).workspaceWorkflowGet(
          runnerId ? { workspaceId: scope.workspaceId, targetRunnerId: runnerId } : scope,
          signal,
        ),
      ]);
      const complete = contextReferences(context).every((reference) =>
        cached.workflows.has(workflowReferenceKey(reference)),
      );
      const catalog = complete ? cached : await fetchAgain(client, workflowCatalogQueryOptions());
      return workspaceWorkflows(catalog, context);
    },
    staleTime: Infinity,
  });

/** The workspace read of a view, or the skipped read of a view without a workspace. */
export const optionalWorkspaceWorkflowQueryOptions = (
  scope: WorkspaceRef | null,
  runnerId?: string,
) =>
  scope
    ? workspaceWorkflowQueryOptions(scope, runnerId)
    : skippedQueryOptions<WorkspaceWorkflows>({
        queryKey: workflowQueryKeys.skipped,
        staleTime: Infinity,
      });

/** Whether the cached workspace has the workflow version of each card. */
const knowsCards = (workspace: WorkspaceWorkflows, cards: readonly TaskCard[]) => {
  const known = new Set(workspace.context.workflows.map(workflowReferenceKey));
  return cards.every((card) => known.has(workflowReferenceKey(card.workflow)));
};

/**
 * Joins task cards to their workflows. A card can name a version that the cached workspace lacks,
 * such as a task that moved to a new version before the library event arrived. Then the workspace
 * and the catalog are read again once. A second miss fails.
 */
export const resolveTaskCards = async (
  queryClient: QueryClient,
  scope: WorkspaceRef,
  cards: readonly TaskCard[] | Promise<readonly TaskCard[]>,
): Promise<ResolvedTaskCard[]> => {
  const [cached, loadedCards] = await Promise.all([
    // An invalidated workspace read refetches here, so recovery never joins an old catalog.
    fetchShared(queryClient, workspaceWorkflowQueryOptions(scope)),
    cards,
  ]);
  const workspace = knowsCards(cached, loadedCards)
    ? cached
    : await fetchAgain(queryClient, workspaceWorkflowQueryOptions(scope));
  return resolveWorkflowTaskCards(workspace.catalog, workspace.context, loadedCards);
};

/**
 * The board has the columns of a version that new tasks cannot use only while a non-closed task
 * uses it. A task event that changes or removes a task of such a version can add or drop columns,
 * so the workspace read goes stale before the cards of the event join their workflows.
 */
export const staleBoardForHiddenVersions = async (
  queryClient: QueryClient,
  scope: WorkspaceRef,
  tasks: readonly Pick<TaskCard, "workflow">[],
): Promise<void> => {
  const workspace = queryClient.getQueryData<WorkspaceWorkflows>(
    workflowQueryKeys.workspace(scope),
  );
  if (!workspace) return;
  const offered = new Set(workspace.context.newTaskWorkflows.map(workflowReferenceKey));
  if (tasks.every(({ workflow }) => offered.has(workflowReferenceKey(workflow)))) return;
  // The join reads the stale workspace once, so observers get that read too.
  await queryClient.invalidateQueries({
    queryKey: workflowQueryKeys.workspace(scope),
    exact: true,
    refetchType: "none",
  });
};

// A task snapshot normally reloads the catalog. During admission it can use the catalog
// just read for that replay, until a library change invalidates or replaces it.
const replayCatalogs = new WeakSet<QueryState>();

export const withWorkflowRecovery = async (
  client: QueryClient,
  restore: () => Promise<void>,
): Promise<void> => {
  if (!client.getQueryState(workflowQueryKeys.catalog)) return restore();
  await loadWorkflowMetadata(client);
  const catalog = client.getQueryState(workflowQueryKeys.catalog);
  if (!catalog) return restore();
  replayCatalogs.add(catalog);
  try {
    await restore();
  } finally {
    replayCatalogs.delete(catalog);
  }
};

export const refreshWorkflowMetadata = async (queryClient: QueryClient): Promise<void> => {
  const state = queryClient.getQueryState(workflowQueryKeys.catalog);
  if (state && replayCatalogs.has(state)) return;
  await loadWorkflowMetadata(queryClient);
};

const loadWorkflowMetadata = async (queryClient: QueryClient) => {
  await queryClient.cancelQueries({ queryKey: workflowQueryKeys.all });
  await queryClient.invalidateQueries({ queryKey: workflowQueryKeys.all, refetchType: "none" });
  // The catalog is stale now, so this reads it again. Workspace reads belong to their task recovery,
  // so one failed board cannot block others.
  await fetchShared(queryClient, workflowCatalogQueryOptions());
};
