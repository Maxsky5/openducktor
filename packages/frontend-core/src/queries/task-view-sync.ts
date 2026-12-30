import {
  workspaceScopeKey,
  workspaceScopeValue,
  queryWorkspaceScope,
  queryMatchesWorkspace,
} from "./workspace-scope";
import {
  TASK_CLOSED_STATE,
  type ExternalTaskSyncEvent,
  type TaskArtifactChange,
  workflowArtifactId,
  type TaskEventCursor,
  type WorkspaceRef,
} from "@openducktor/contracts";
import { CancelledError, type Query, type QueryClient } from "@tanstack/react-query";
import { z } from "zod";
import { connectionHost } from "../connection/client-connection";
import {
  documentQueryKeys,
  fetchFreshTaskDocumentFromQuery,
  resetDocumentSaveOwners,
  recordDocumentVersion,
  recordDocumentCommit,
  type TaskDocumentReader,
} from "./documents";
import {
  artifactQueryKeys,
  refreshArtifactQueries,
  removeArtifactQueries,
  resetArtifactSaveOwners,
} from "./artifacts";
import { type RepoTaskData, invalidateRepoTaskQueries, taskQueryKeys } from "./tasks";
import {
  invalidateSessionDirectory,
  invalidateTaskSessionDirectoryEntries,
} from "./session-directory";
import {
  createBoardChanges,
  createIdChanges,
  type TaskQueryChange,
  type TaskQueryChanges,
} from "./task-query-changes";
import type { ResolvedTaskCard as TaskCard } from "@openducktor/workflows";
import {
  staleBoardForHiddenVersions,
  resolveTaskCards,
  refreshWorkflowMetadata,
  workflowQueryKeys,
} from "./workflows";

const queryKeyStringSchema = z.string();

export type TaskViewSyncPorts = {
  listTasks: (workspace: WorkspaceRef, signal: AbortSignal) => Promise<TaskCard[]>;
  loadFreshDocument: TaskDocumentReader;
};

export type TaskViewSync = {
  /** Stop the reads that a new task snapshot replaces before it enters the workspace queue. */
  cancelSnapshotReads: () => void;
  loadWorkspace: (workspace: WorkspaceRef, options?: { forceFresh?: boolean }) => Promise<void>;
  refreshManually: (workspace: WorkspaceRef) => Promise<void>;
  /** Read the lists of every open workspace again. Other cached lists read when a view needs them. */
  refreshAfterTaskRetentionChange: (openWorkspaces: readonly WorkspaceRef[]) => Promise<void>;
  refreshDocumentsForTasks: (workspace: WorkspaceRef, taskIds: string[]) => Promise<void>;
  reconcileExternalEvent: (event: ExternalTaskSyncEvent, cursor: TaskEventCursor) => Promise<void>;
  /** Read the task list of every open workspace again. One failed workspace does not stop the others. */
  reconcileStreamSnapshot: (openWorkspaces: readonly WorkspaceRef[]) => Promise<TaskSnapshotResult>;
  /** Drop the cached task lists and artifacts of a workspace that closed. */
  releaseWorkspace: (workspace: WorkspaceRef) => Promise<void>;
};

/** A workspace that a release superseded during the snapshot appears in neither map. */
export type TaskSnapshotResult = {
  /** The task IDs of each open workspace whose task read succeeded. */
  taskIdsByRepo: ReadonlyMap<WorkspaceRef, string[]>;
  /** The cause for each open workspace whose task or document read failed. Its query keeps it. */
  failures: ReadonlyMap<WorkspaceRef, unknown>;
};

type CachedDocument = {
  queryKey: readonly unknown[];
  code: string;
  taskId: string;
};

/** A task list read, with the workspace epoch when the read was requested. */
type ListRequest = { workspace: WorkspaceRef; workspaceEpoch: number };

type PendingPatch =
  | { kind: "board"; changes: TaskQueryChanges<TaskCard[]> }
  | { kind: "ids"; changes: TaskQueryChanges<string[]> };

// A list that misses changes outside the task stream waits for a full read.
const incompleteLists = new WeakSet<Query>();

/** Closed cards can expire during a pause even if the host sends no task event. */
export const canReplayTaskBoard = (client: QueryClient, query: Query): boolean => {
  const scope = queryWorkspaceScope(query);
  if (
    !scope ||
    query.queryKey.length !== 3 ||
    query.queryKey[1] !== "repo-data" ||
    incompleteLists.has(query)
  )
    return false;
  const data = client.getQueryData<RepoTaskData>(taskQueryKeys.repoData(scope));
  return data !== undefined && data.tasks.every((card) => card.status !== TASK_CLOSED_STATE);
};

export const createTaskViewSync = ({
  queryClient,
  ports,
}: {
  queryClient: QueryClient;
  ports: TaskViewSyncPorts;
}): TaskViewSync => {
  const repoRefreshes = new Map<string, Promise<unknown>>();
  // The stream still needs the list after the last board observer unmounts.
  let listReads = new AbortController();
  // Each release of a workspace advances its epoch and supersedes the reads requested before it.
  const workspaceEpochs = new Map<string, number>();
  const workspaceEpochOf = (workspace: WorkspaceRef): number =>
    workspaceEpochs.get(workspaceScopeKey(workspace)) ?? 0;
  const listRequest = (workspace: WorkspaceRef): ListRequest => ({
    workspace: workspaceScopeValue(workspace),
    workspaceEpoch: workspaceEpochOf(workspace),
  });
  const isSuperseded = ({ workspace, workspaceEpoch }: ListRequest): boolean =>
    workspaceEpochOf(workspace) !== workspaceEpoch;

  const recordCardVersion = (entry: CachedDocument, card: TaskCard): void => {
    const summary = card.artifactSummary[entry.code];
    const committedAt = summary?.present ? summary.updatedAt : card.updatedAt;
    if (committedAt) recordDocumentVersion(queryClient, entry.queryKey, committedAt);
  };

  const fetchTasks = async (request: ListRequest): Promise<TaskCard[]> => {
    // A closed workspace keeps no list, also when older work for it runs late.
    if (isSuperseded(request)) throw new CancelledError();
    const { workspace } = request;
    const queryKey = taskQueryKeys.repoData(workspace);
    const taskData = await queryClient.fetchQuery({
      queryKey,
      queryFn: async () => ({ tasks: await ports.listTasks(workspace, listReads.signal) }),
      staleTime: 0,
    });
    const cardById = new Map(taskData.tasks.map((card) => [card.id, card]));
    for (const entry of cachedDocuments(queryClient, workspace)) {
      const card = cardById.get(entry.taskId);
      if (card) recordCardVersion(entry, card);
    }
    return taskData.tasks;
  };

  // Wait for the first full board read before applying events to it.
  const waitingPatches = new Map<Query, PendingPatch>();
  const applyPatch = (query: Query, patch: PendingPatch): void => {
    if (queryClient.getQueryCache().find({ queryKey: query.queryKey, exact: true }) !== query)
      return;
    if (patch.kind === "board") {
      queryClient.setQueryData<RepoTaskData>(query.queryKey, (data) =>
        data === undefined ? undefined : { tasks: patch.changes.apply(data.tasks) },
      );
    } else {
      queryClient.setQueryData<string[]>(query.queryKey, (data) =>
        data === undefined ? undefined : patch.changes.apply(data),
      );
    }
  };
  queryClient.getQueryCache().subscribe((event) => {
    if (event.type === "updated" && event.action.type === "success")
      incompleteLists.delete(event.query);
    if (event.type === "removed" || (event.type === "updated" && event.action.type === "error"))
      waitingPatches.delete(event.query);
    if (
      event.type !== "updated" ||
      event.query.state.status !== "success" ||
      event.query.state.fetchStatus !== "idle"
    )
      return;
    const patch = waitingPatches.get(event.query);
    if (!patch) return;
    waitingPatches.delete(event.query);
    applyPatch(event.query, patch);
  });

  const patchQuery = async (
    queryKey: readonly unknown[],
    kind: PendingPatch["kind"],
    change: TaskQueryChange,
  ): Promise<void> => {
    const query = queryClient.getQueryCache().find({ queryKey, exact: true });
    if (!query) return;
    const awaitsRead = query.state.data === undefined || incompleteLists.has(query);
    if (awaitsRead && query.state.fetchStatus !== "fetching") return;
    const pending = awaitsRead ? waitingPatches.get(query) : undefined;
    const patch: PendingPatch =
      pending ??
      (kind === "board"
        ? { kind: "board", changes: createBoardChanges() }
        : { kind: "ids", changes: createIdChanges() });
    patch.changes.merge(change);
    if (awaitsRead) {
      waitingPatches.set(query, patch);
      return;
    }
    await queryClient.cancelQueries({ queryKey, exact: true }, { silent: true });
    applyPatch(query, patch);
  };

  const refreshDocument = (workspace: WorkspaceRef, entry: CachedDocument) =>
    fetchFreshTaskDocumentFromQuery(
      queryClient,
      workspace,
      entry.taskId,
      entry.code,
      ports.loadFreshDocument,
    );

  const updateDocuments = async (
    workspace: WorkspaceRef,
    cards: TaskCard[],
    removed = new Set<string>(),
    eventTime = Date.now(),
    previousCards: TaskCard[] = [],
    commit?: { cursor: TaskEventCursor; artifactChanges: TaskArtifactChange[] },
  ): Promise<void> => {
    const cardById = new Map(cards.map((card) => [card.id, card]));
    await Promise.all(
      cachedDocuments(queryClient, workspace).map(async (entry) => {
        const card = cardById.get(entry.taskId);
        if (!card || removed.has(entry.taskId)) return;
        const query = queryClient.getQueryCache().find({ queryKey: entry.queryKey, exact: true });
        const summary = card.artifactSummary[entry.code];
        // The workflow declares no artifact with this code.
        if (summary === undefined) return;
        const previousCard = previousCards.find((card) => card.id === entry.taskId);
        const previousSummary = previousCard?.artifactSummary[entry.code];
        const written =
          commit?.artifactChanges.some(
            (change) =>
              change.taskId === entry.taskId &&
              change.artifactIds.includes(workflowArtifactId(entry.taskId, entry.code)),
          ) === true;
        const changed =
          written ||
          (previousSummary !== undefined &&
            (previousSummary.present !== summary.present ||
              previousSummary.updatedAt !== summary.updatedAt));
        if (commit && !recordDocumentCommit(queryClient, entry.queryKey, commit.cursor, changed))
          return;
        let current = queryClient.getQueryData<{ markdown: string; updatedAt: string | null }>(
          entry.queryKey,
        );
        if (current?.updatedAt && Date.parse(current.updatedAt) > eventTime) return;
        recordCardVersion(entry, card);
        if (!summary.present) {
          if (current === undefined || current.markdown !== "" || current.updatedAt !== null) {
            queryClient.setQueryData(entry.queryKey, { markdown: "", updatedAt: null });
          }
          return;
        }
        if (current === undefined) {
          if (
            !written &&
            previousSummary?.present === summary.present &&
            previousSummary.updatedAt === summary.updatedAt
          ) {
            return;
          }
          if (!previousCard && query?.state.fetchStatus === "fetching") {
            // Without a board baseline, let the first read establish its section version.
            let pendingRead = query.promise;
            while (pendingRead) {
              try {
                await pendingRead;
                break;
              } catch (error) {
                if (
                  queryClient.getQueryCache().find({ queryKey: entry.queryKey, exact: true }) !==
                  query
                )
                  return;
                if (!(error instanceof CancelledError)) throw error;
                // Follow an existing reload without starting a request or reusing the cancelled one.
                const replacement = query.promise;
                if (replacement && replacement !== pendingRead) {
                  pendingRead = replacement;
                  continue;
                }
                if (query.state.data === undefined) throw error;
                break;
              }
            }
            if (
              queryClient.getQueryCache().find({ queryKey: entry.queryKey, exact: true }) !== query
            )
              return;
            current = queryClient.getQueryData(entry.queryKey);
          }
        }
        const cachedAt = current?.updatedAt ?? null;
        if (cachedAt !== null && Date.parse(cachedAt) > eventTime) return;
        const changedAt = summary.updatedAt ?? null;
        if (
          !written &&
          (cachedAt === changedAt ||
            (cachedAt !== null &&
              (changedAt === null || Date.parse(changedAt) <= Date.parse(cachedAt))))
        )
          return;
        await queryClient.cancelQueries(
          { queryKey: entry.queryKey, exact: true },
          { silent: true, revert: false },
        );
        if (queryClient.getQueryCache().find({ queryKey: entry.queryKey, exact: true }) !== query)
          return;
        await queryClient.invalidateQueries({
          queryKey: entry.queryKey,
          exact: true,
          refetchType: "none",
        });
        if (query?.isActive()) await refreshDocument(workspace, entry);
      }),
    );
  };

  /** The cached documents of a repository, or only those of the given tasks. */
  const documentsOf = (workspace: WorkspaceRef, taskIds?: string[]): CachedDocument[] => {
    const taskIdSet = taskIds ? new Set(taskIds) : null;
    return cachedDocuments(queryClient, workspace).filter(
      (entry) => !taskIdSet || taskIdSet.has(entry.taskId),
    );
  };

  const cancelDocuments = async (workspace: WorkspaceRef, taskIds?: string[]): Promise<void> => {
    await Promise.all(
      documentsOf(workspace, taskIds).map((entry) =>
        queryClient.cancelQueries({ queryKey: entry.queryKey, exact: true }, { silent: true }),
      ),
    );
  };

  const cancelRepoTaskQueries = (workspace: WorkspaceRef): Promise<void> => {
    const filters = { queryKey: taskQueryKeys.repoDataPrefix(workspace), exact: false };
    for (const query of queryClient.getQueryCache().findAll(filters)) {
      waitingPatches.delete(query);
      if (query.queryKey[3] === "unfiltered") incompleteLists.add(query);
    }
    return queryClient.cancelQueries(filters, { silent: true });
  };

  const removeDocuments = (workspace: WorkspaceRef, taskIds?: string[]): void => {
    for (const entry of documentsOf(workspace, taskIds)) {
      queryClient.removeQueries({ queryKey: entry.queryKey, exact: true });
    }
  };

  const invalidateDocuments = async (workspace: WorkspaceRef): Promise<void> => {
    await Promise.all(
      documentsOf(workspace).map((entry) =>
        queryClient.invalidateQueries({
          queryKey: entry.queryKey,
          exact: true,
          refetchType: "none",
        }),
      ),
    );
  };

  const refreshUnfilteredTasks = async (workspace: WorkspaceRef): Promise<void> => {
    const queryKey = taskQueryKeys.unfilteredRepoData(workspace);
    const query = queryClient.getQueryCache().find({ queryKey, exact: true });
    if (!query) return;
    incompleteLists.add(query);
    await queryClient.cancelQueries({ queryKey, exact: true }, { silent: true });
    await queryClient.invalidateQueries(
      { queryKey, exact: true, refetchType: "active" },
      { throwOnError: true },
    );
  };

  const runForRepo = <Result>(
    workspace: WorkspaceRef,
    operation: () => Promise<Result>,
  ): Promise<Result> => {
    const previous = repoRefreshes.get(workspaceScopeKey(workspace)) ?? Promise.resolve();
    let current!: Promise<Result>;
    current = previous.then(operation, operation).finally(() => {
      if (repoRefreshes.get(workspaceScopeKey(workspace)) === current) {
        repoRefreshes.delete(workspaceScopeKey(workspace));
      }
    });
    repoRefreshes.set(workspaceScopeKey(workspace), current);
    return current;
  };

  /** Queue work that reads a task list. A release after this call supersedes the read. */
  const runListRead = <Result>(
    workspace: WorkspaceRef,
    operation: (request: ListRequest) => Promise<Result>,
  ): Promise<Result> => {
    const request = listRequest(workspace);
    return runForRepo(workspace, () => operation(request));
  };

  const refreshTasks = async (request: ListRequest): Promise<TaskCard[]> => {
    await cancelRepoTaskQueries(request.workspace);
    await invalidateRepoTaskQueries(queryClient, request.workspace);
    return fetchTasks(request);
  };

  /**
   * Replace a list that misses changes made outside the task stream, such as during a stream gap
   * or a retention change. When the read fails, the list keeps its failure until a full read.
   */
  const replaceIncompleteList = async (request: ListRequest): Promise<TaskCard[]> => {
    try {
      return await refreshTasks(request);
    } catch (error) {
      const query = queryClient
        .getQueryCache()
        .find({ queryKey: taskQueryKeys.repoData(request.workspace), exact: true });
      // A superseded read failed because of the release. A later list is not incomplete.
      if (query && !isSuperseded(request)) incompleteLists.add(query);
      throw error;
    }
  };

  const observedDocumentsOf = (workspace: WorkspaceRef): CachedDocument[] =>
    cachedDocuments(queryClient, workspace).filter(
      (entry) =>
        queryClient.getQueryCache().find({ queryKey: entry.queryKey, exact: true })?.isActive() ===
        true,
    );

  /** Read the task list and the observed documents of an open workspace after a stream gap. */
  const reloadRepo = (request: ListRequest, observedDocuments: CachedDocument[]) =>
    runForRepo(request.workspace, async () => {
      await cancelDocuments(request.workspace);
      await invalidateDocuments(request.workspace);
      const tasks = await replaceIncompleteList(request);
      const taskIds = tasks.map((task) => task.id);
      // Read each observed view even if another read fails.
      const documentReads = await Promise.allSettled([
        ...observedDocuments.map((entry) => refreshDocument(request.workspace, entry)),
        refreshUnfilteredTasks(request.workspace),
        refreshArtifactQueries(queryClient, request.workspace),
      ]);
      const documentFailure = documentReads.find((read) => read.status === "rejected");
      return { taskIds, documentFailure };
    });

  /** Mark the cached views of a workspace that is not open stale. Observed views read again. */
  const markRepoStale = (workspace: WorkspaceRef): Promise<void> =>
    runForRepo(workspace, async () => {
      await Promise.all([cancelDocuments(workspace), cancelRepoTaskQueries(workspace)]);
      await Promise.all([
        invalidateRepoTaskQueries(queryClient, workspace),
        invalidateDocuments(workspace),
        refreshUnfilteredTasks(workspace),
        refreshArtifactQueries(queryClient, workspace),
      ]);
      await queryClient.refetchQueries({
        queryKey: taskQueryKeys.repoData(workspace),
        exact: true,
        type: "active",
      });
    });

  return {
    cancelSnapshotReads: () => {
      // These reads can wait for the connection that needs the replacement snapshot.
      void queryClient.cancelQueries(
        {
          fetchStatus: "fetching",
          predicate: ({ queryKey: [root] }) =>
            root === taskQueryKeys.all[0] ||
            root === documentQueryKeys.all[0] ||
            root === artifactQueryKeys.all[0] ||
            root === workflowQueryKeys.all[0],
        },
        { silent: true },
      );
      listReads.abort();
      listReads = new AbortController();
    },
    loadWorkspace: (workspace, options) =>
      runListRead(workspace, async (request) => {
        const state = queryClient.getQueryState(taskQueryKeys.repoData(workspace));
        if (options?.forceFresh || state?.status !== "success") {
          await fetchTasks(request);
        }
      }),
    refreshManually: (workspace) =>
      runListRead(workspace, async (request) => {
        await refreshTasks(request);
        await refreshUnfilteredTasks(workspace);
      }),
    refreshAfterTaskRetentionChange: async (openWorkspaces) => {
      const openRepos = new Set(openWorkspaces.map(workspaceScopeKey));
      const repos = new Map<string, WorkspaceRef>(
        [
          ...openWorkspaces,
          ...cachedWorkspaces(
            queryClient.getQueryCache().findAll({ queryKey: taskQueryKeys.all, exact: false }),
          ),
        ].map((scope) => [workspaceScopeKey(scope), scope]),
      );
      await Promise.all(
        [...repos.values()].map((workspace) =>
          openRepos.has(workspaceScopeKey(workspace))
            ? runListRead(workspace, async (request) => {
                try {
                  await replaceIncompleteList(request);
                  await refreshUnfilteredTasks(request.workspace);
                } catch {
                  // TanStack Query keeps the failure for the views of this workspace to report.
                }
              })
            : runForRepo(workspace, async () => {
                await cancelRepoTaskQueries(workspace);
                await invalidateRepoTaskQueries(queryClient, workspace);
              }),
        ),
      );
    },
    refreshDocumentsForTasks: (workspace, taskIds) =>
      runForRepo(workspace, async () => {
        const data = queryClient.getQueryData<RepoTaskData>(taskQueryKeys.repoData(workspace));
        const taskIdSet = new Set(taskIds);
        await updateDocuments(
          workspace,
          data?.tasks.filter((card) => taskIdSet.has(card.id)) ?? [],
        );
      }),
    reconcileExternalEvent: async (event, cursor) => {
      const { taskIds, removedTaskIds } = toEventChanges(event);
      // Session chips show task titles, and a deleted task makes its sessions not available.
      void invalidateTaskSessionDirectoryEntries(queryClient, event.workspaceId, [
        ...taskIds,
        ...removedTaskIds,
      ]);
      if (!event.boardChanges) return;
      const scope = workspaceScopeValue(event);
      await runForRepo(scope, async () => {
        const { doneVisibleDays } = event.boardChanges!;
        const previousCards =
          queryClient.getQueryData<RepoTaskData>(taskQueryKeys.repoData(scope))?.tasks ?? [];
        const removed = new Set(removedTaskIds);
        // A removed task that no list holds was closed, so it changes no column.
        const removedCards = [
          ...previousCards,
          ...(queryClient.getQueryData<RepoTaskData>(taskQueryKeys.unfilteredRepoData(scope))
            ?.tasks ?? []),
        ].filter((card) => removed.has(card.id));
        await staleBoardForHiddenVersions(queryClient, scope, [
          ...event.boardChanges!.cards,
          ...removedCards,
        ]);
        const cards = await resolveTaskCards(
          queryClient,
          { workspaceId: event.workspaceId },
          event.boardChanges!.cards,
        );
        const change: TaskQueryChange = {
          cards,
          taskIds,
          removedTaskIds,
          cutoff:
            doneVisibleDays === 0
              ? Infinity
              : Date.parse(event.emittedAt) - doneVisibleDays * 86400000,
        };
        await patchQuery(taskQueryKeys.repoData(scope), "board", change);
        await patchQuery(taskQueryKeys.ids(scope), "ids", change);
        await patchQuery(taskQueryKeys.unfilteredRepoData(scope), "board", {
          ...change,
          cutoff: -Infinity,
        });
        await cancelDocuments(scope, removedTaskIds);
        removeDocuments(scope, removedTaskIds);
        await removeArtifactQueries(queryClient, scope, removedTaskIds);
        await refreshArtifactQueries(
          queryClient,
          scope,
          event.boardChanges!.artifactChanges,
          cards.map((card) => card.id),
          cursor,
        );
        await updateDocuments(scope, cards, removed, Date.parse(event.emittedAt), previousCards, {
          cursor,
          artifactChanges: event.boardChanges!.artifactChanges,
        });
      });
    },
    reconcileStreamSnapshot: async (openWorkspaces) => {
      waitingPatches.clear();
      void invalidateSessionDirectory(queryClient);
      // Take the request and the observed documents of each workspace before the first await.
      const openRepos = openWorkspaces.map((workspace) => ({
        request: listRequest(workspace),
        observedDocuments: observedDocumentsOf(workspace),
      }));
      const taskQueries = queryClient
        .getQueryCache()
        .findAll({ queryKey: taskQueryKeys.all, exact: false });
      const documentQueries = queryClient
        .getQueryCache()
        .findAll({ queryKey: documentQueryKeys.all, exact: false });
      // A gap makes pending saves uncertain even for tasks absent from the board.
      // Reset their owners before recovery yields. Missing cards do not prove deletion.
      resetDocumentSaveOwners(documentQueries);
      resetArtifactSaveOwners(queryClient);
      const artifactQueries = queryClient
        .getQueryCache()
        .findAll({ queryKey: artifactQueryKeys.all });
      const openWorkspaceKeys = new Set(openWorkspaces.map(workspaceScopeKey));
      const otherRepos = new Set(
        [
          ...cachedWorkspaces(taskQueries),
          ...cachedWorkspaces(documentQueries),
          ...cachedWorkspaces(artifactQueries),
        ].filter((workspace) => !openWorkspaceKeys.has(workspaceScopeKey(workspace))),
      );
      // On first connect the snapshot can arrive before any workspace or workflow read. The
      // first board read loads its workflow metadata when the workspace becomes available.
      if (
        openRepos.length > 0 ||
        queryClient.getQueryCache().find({ queryKey: workflowQueryKeys.all, exact: false })
      ) {
        await refreshWorkflowMetadata(queryClient);
      }
      const [results] = await Promise.all([
        Promise.allSettled(
          openRepos.map(({ request, observedDocuments }) => reloadRepo(request, observedDocuments)),
        ),
        ...[...otherRepos].map(markRepoStale),
      ]);
      const taskIdsByRepo = new Map<WorkspaceRef, string[]>();
      const failures = new Map<WorkspaceRef, unknown>();
      openRepos.forEach(({ request }, index) => {
        // A release during the snapshot superseded this workspace. Its result does not matter.
        if (isSuperseded(request)) return;
        const result = results[index]!;
        if (result.status === "rejected") {
          failures.set(request.workspace, result.reason);
          return;
        }
        const { taskIds, documentFailure } = result.value;
        taskIdsByRepo.set(request.workspace, taskIds);
        if (documentFailure) failures.set(request.workspace, documentFailure.reason);
      });
      return { taskIdsByRepo, failures };
    },
    releaseWorkspace: async (workspace) => {
      workspaceEpochs.set(workspaceScopeKey(workspace), workspaceEpochOf(workspace) + 1);
      // Cancel before removal so late reads cannot restore workspace data.
      const cancelled = Promise.all([
        cancelRepoTaskQueries(workspace),
        cancelDocuments(workspace),
        queryClient.cancelQueries({
          queryKey: workflowQueryKeys.workspace(workspace),
          exact: true,
        }),
        removeArtifactQueries(queryClient, workspace),
      ]);
      queryClient.removeQueries({ queryKey: taskQueryKeys.repoDataPrefix(workspace) });
      removeDocuments(workspace);
      queryClient.removeQueries({ queryKey: workflowQueryKeys.workspace(workspace), exact: true });
      await cancelled;
    },
  };
};

const productionTaskViewSyncs = new WeakMap<QueryClient, TaskViewSync>();

export const getProductionTaskViewSync = (queryClient: QueryClient): TaskViewSync => {
  const existing = productionTaskViewSyncs.get(queryClient);
  if (existing) {
    return existing;
  }
  const host = connectionHost(queryClient);
  const taskViewSync = createTaskViewSync({
    queryClient,
    ports: {
      listTasks: (scope, signal) =>
        resolveTaskCards(queryClient, scope, host.tasksList(scope, signal)),
      loadFreshDocument: (workspace, taskId, code) =>
        host.workflowArtifactGet(workspace, taskId, code),
    },
  });
  productionTaskViewSyncs.set(queryClient, taskViewSync);
  return taskViewSync;
};

const toEventChanges = (event: ExternalTaskSyncEvent) =>
  event.kind === "external_task_created"
    ? { taskIds: [event.taskId], removedTaskIds: [] }
    : { taskIds: event.taskIds, removedTaskIds: event.removedTaskIds };

const cachedWorkspaces = (queries: Query[]): WorkspaceRef[] =>
  queries.flatMap((query) => {
    const scope = queryWorkspaceScope(query);
    return scope ? [scope] : [];
  });

const cachedDocuments = (queryClient: QueryClient, workspace: WorkspaceRef): CachedDocument[] =>
  queryClient
    .getQueryCache()
    .findAll({ queryKey: documentQueryKeys.all, exact: false })
    .flatMap<CachedDocument>((query) => {
      const [, code, _cachedWorkspace, taskId] = query.queryKey;
      const codeResult = queryKeyStringSchema.safeParse(code);
      const taskIdResult = queryKeyStringSchema.safeParse(taskId);
      if (
        !queryMatchesWorkspace(query, workspace) ||
        !codeResult.success ||
        !taskIdResult.success
      ) {
        return [];
      }
      return [{ queryKey: query.queryKey, code: codeResult.data, taskId: taskIdResult.data }];
    });
