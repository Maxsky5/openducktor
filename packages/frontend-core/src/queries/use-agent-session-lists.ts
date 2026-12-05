import { z } from "zod";
import {
  type AgentSessionRecord,
  type WorkspaceRef,
  artifactScopeSchema,
  workspaceRefSchema,
} from "@openducktor/contracts";
import {
  type DefaultedQueryObserverOptions,
  notifyManager,
  QueryObserver,
  type QueryClient,
  replaceEqualDeep,
  type UseQueryResult,
} from "@tanstack/react-query";
import {
  useCallback,
  useDeferredValue,
  useLayoutEffect,
  useMemo,
  useRef,
  useSyncExternalStore,
} from "react";
import {
  agentSessionQueryKeys,
  type AgentSessionReadPort,
  agentSessionListQueryOptions,
  normalizeAgentSessionTaskIds,
} from "./agent-sessions";
import { workspaceScopeKey } from "./workspace-scope";

type AgentSessionListQueryResult = UseQueryResult<AgentSessionRecord[], Error>;
const PENDING_LIST: AgentSessionListRead = { status: "pending", data: undefined, error: null };
const LIST_OBSERVERS_PER_FRAME = 64;

export type AgentSessionListsState = {
  data: Record<string, AgentSessionRecord[]>;
  /** Tasks whose lists were read. `data` holds an empty list for each other task. */
  loadedTaskIds: string[];
  error: unknown | null;
  isPending: boolean;
};

export type AgentSessionListTarget = WorkspaceRef & { taskId: string };

const targetGroupsSchema = z.array(
  z.strictObject({ scope: workspaceRefSchema, taskIds: z.array(artifactScopeSchema.shape.taskId) }),
);
type TargetGroup = z.infer<typeof targetGroupsSchema>[number];
const NO_TARGET_GROUPS: readonly TargetGroup[] = [];

/**
 * Read the saved session lists of tasks in one or more repositories.
 *
 * Each list keeps its own shared query. Lists of one repository that read together share one
 * host request. `combine` receives one read per target in normalized target order:
 * repositories in first-seen order, task IDs sorted within each repository.
 */
export function useAgentSessionListQueries<Result>({
  targets,
  enabled,
  queryClient,
  readPort,
  combine,
  deferResults,
}: {
  targets: readonly AgentSessionListTarget[];
  enabled: boolean;
  queryClient: QueryClient;
  readPort?: AgentSessionReadPort | undefined;
  deferResults?: boolean;
  combine: (reads: AgentSessionListRead[], targets: readonly AgentSessionListTarget[]) => Result;
}): Result {
  const targetsKey = useMemo(() => toTargetsKey(targets), [targets]);
  const normalizedGroups = useMemo(
    () => targetGroupsSchema.parse(JSON.parse(targetsKey)),
    [targetsKey],
  );
  const groups = enabled ? normalizedGroups : NO_TARGET_GROUPS;
  const orderedTargets = useMemo(
    () => groups.flatMap(({ scope, taskIds }) => taskIds.map((taskId) => ({ ...scope, taskId }))),
    [groups],
  );
  const lists = useQueryList(queryClient, groups, orderedTargets, readPort);
  const result = useMemo(
    () => (deferResults ? { lists, orderedTargets, queryClient, readPort } : null),
    [deferResults, lists, orderedTargets, queryClient, readPort],
  );
  const deferred = useDeferredValue(result);
  // A deferred result belongs to the same client and ordered list of queries.
  const visibleLists =
    deferResults &&
    deferred?.orderedTargets === orderedTargets &&
    deferred.queryClient === queryClient &&
    deferred.readPort === readPort
      ? deferred.lists
      : lists;
  // An equal result keeps its objects, as with `useQueries`, so a read that changes only its
  // fetch state changes nothing for the reader.
  const previous = useRef<Result | undefined>(undefined);
  const combined = useMemo(
    () => replaceEqualDeep(previous.current, combine(visibleLists, orderedTargets)),
    [combine, orderedTargets, visibleLists],
  );
  useLayoutEffect(() => {
    previous.current = combined;
  }, [combined]);
  return combined;
}

type DefaultedListQueryOptions = DefaultedQueryObserverOptions<
  AgentSessionRecord[],
  Error,
  AgentSessionRecord[],
  AgentSessionRecord[],
  ReturnType<typeof agentSessionQueryKeys.list>
>;

type ListObserver = QueryObserver<
  AgentSessionRecord[],
  Error,
  AgentSessionRecord[],
  AgentSessionRecord[],
  ReturnType<typeof agentSessionQueryKeys.list>
>;

// Each mounted reader keeps a listener. Readers with the same query and port share its observer.
const activeObservers = new WeakMap<object, WeakMap<AgentSessionReadPort, ListObserver>>();

function getListObserver(
  queryClient: QueryClient,
  options: DefaultedListQueryOptions,
  readPort: AgentSessionReadPort | undefined,
): ListObserver {
  if (!readPort) return new QueryObserver(queryClient, options);
  const query = queryClient.getQueryCache().get(options.queryHash);
  const active = query && activeObservers.get(query)?.get(readPort);
  return active ?? new QueryObserver(queryClient, options);
}

function subscribeToListObserver(
  observer: ListObserver,
  readPort: AgentSessionReadPort | undefined,
  listener: (result: AgentSessionListQueryResult) => void,
): () => void {
  const stop = observer.subscribe(listener);
  if (!readPort) return stop;

  const query = observer.getCurrentQuery();
  let observersByPort = activeObservers.get(query);
  if (!observersByPort) {
    observersByPort = new WeakMap();
    activeObservers.set(query, observersByPort);
  }
  if (!observersByPort.has(readPort)) observersByPort.set(readPort, observer);

  return () => {
    stop();
    if (!observer.hasListeners() && observersByPort.get(readPort) === observer) {
      observersByPort.delete(readPort);
    }
  };
}

/**
 * A host reply can update many queries at once. Store results by position and copy the list
 * when React reads a new snapshot.
 */
const useQueryList = (
  queryClient: QueryClient,
  groups: readonly TargetGroup[],
  targets: readonly AgentSessionListTarget[],
  readPort: AgentSessionReadPort | undefined,
): AgentSessionListRead[] => {
  const source = useMemo(() => {
    const cache = queryClient.getQueryCache();
    const results = groups.flatMap(({ scope, taskIds }) => {
      const cached = cache.find({ queryKey: agentSessionQueryKeys.repoLists(scope), exact: false });
      if (!cached) return taskIds.map(() => PENDING_LIST);
      return taskIds.map(
        (taskId) =>
          queryClient.getQueryState<AgentSessionRecord[]>(
            agentSessionQueryKeys.list(scope, taskId),
          ) ?? PENDING_LIST,
      );
    });
    let snapshot = results.slice();
    let changed = false;
    const getSnapshot = () => {
      if (changed) {
        changed = false;
        snapshot = results.slice();
      }
      return snapshot;
    };
    const subscribe = (onChange: () => void) => {
      let pendingCount = results.reduce(
        (count, result) => count + Number(result.status === "pending"),
        0,
      );
      let waitingForFirstResult = pendingCount > 0;
      let active = true;
      let scheduled = false;
      let frame: number | undefined;
      let stopWatchingPending: (() => void) | undefined;
      const stops: (() => void)[] = [];
      const notify = () => {
        if (active) onChange();
      };
      const update = (index: number, result: AgentSessionListRead) => {
        const previous = results[index]!;
        if (
          previous.status === result.status &&
          previous.data === result.data &&
          previous.error === result.error
        )
          return;
        pendingCount += Number(result.status === "pending") - Number(previous.status === "pending");
        results[index] = result;
        changed = true;
        if (waitingForFirstResult && pendingCount === 0) {
          waitingForFirstResult = false;
          // The first complete result can replace the loading state before the timer runs.
          queueMicrotask(notify);
        } else if (!scheduled) {
          scheduled = true;
          notifyManager.schedule(() => {
            scheduled = false;
            notify();
          });
        }
      };
      const defaultOptionsAt = (index: number): DefaultedListQueryOptions => {
        const { workspaceId, repoPath, taskId } = targets[index]!;
        return queryClient.defaultQueryOptions(
          agentSessionListQueryOptions({ workspaceId, repoPath }, taskId, readPort),
        );
      };
      let defaultedOptions: DefaultedListQueryOptions[] | undefined;
      const subscribeNext = () => {
        frame = undefined;
        const end = Math.min(stops.length + LIST_OBSERVERS_PER_FRAME, targets.length);
        for (let index = stops.length; index < end; index += 1) {
          const observer = getListObserver(
            queryClient,
            defaultedOptions?.[index] ?? defaultOptionsAt(index),
            readPort,
          );
          stops.push(
            subscribeToListObserver(observer, readPort, (result) => update(index, result)),
          );
          update(index, observer.getCurrentResult());
        }
        if (end < targets.length) {
          frame = requestAnimationFrame(subscribeNext);
        } else {
          defaultedOptions = undefined;
          stopWatchingPending?.();
          stopWatchingPending = undefined;
        }
      };
      const startLargeRead = () => {
        const indices = new Map<string, number>();
        const nextOptions: DefaultedListQueryOptions[] = [];
        stopWatchingPending = cache.subscribe((event) => {
          if (event.type !== "updated" && event.type !== "removed") return;
          const index = indices.get(event.query.queryHash);
          if (index === undefined || index < stops.length) return;
          update(
            index,
            cache.get<AgentSessionRecord[]>(event.query.queryHash)?.state ?? PENDING_LIST,
          );
        });
        // Start missing reads together. The host batches them by workspace while the observers
        // attach across frames. Cache updates reach the reader before its observer attaches.
        for (let index = 0; index < targets.length; index += 1) {
          const options = defaultOptionsAt(index);
          nextOptions.push(options);
          indices.set(options.queryHash, index);
          const current = cache.get<AgentSessionRecord[]>(options.queryHash)?.state;
          if (current) update(index, current);
          if (!current || current.status === "pending") void queryClient.prefetchQuery(options);
        }
        defaultedOptions = nextOptions;
        subscribeNext();
      };
      if (targets.length > LIST_OBSERVERS_PER_FRAME) {
        frame = requestAnimationFrame(() => {
          startLargeRead();
        });
      } else {
        subscribeNext();
      }
      return () => {
        active = false;
        if (frame !== undefined) cancelAnimationFrame(frame);
        stopWatchingPending?.();
        for (const stop of stops) stop();
      };
    };
    return { getSnapshot, subscribe };
  }, [queryClient, groups, targets, readPort]);
  return useSyncExternalStore(source.subscribe, source.getSnapshot);
};

export const useAgentSessionLists = ({
  workspaceId,
  repoPath,
  taskIds,
  enabled,
  queryClient,
  readPort,
}: UseAgentSessionListsArgs): AgentSessionListsState => {
  const taskIdsKey = normalizeAgentSessionTaskIds(taskIds).join(TARGET_SEPARATOR);
  const normalizedTaskIds = useMemo(
    () => (taskIdsKey ? taskIdsKey.split(TARGET_SEPARATOR) : []),
    [taskIdsKey],
  );
  const shouldReadLists = enabled && repoPath !== null && workspaceId !== null;
  const targets = useMemo(
    () =>
      repoPath === null || workspaceId === null
        ? []
        : normalizedTaskIds.map((taskId) => ({ workspaceId, repoPath, taskId })),
    [normalizedTaskIds, repoPath, workspaceId],
  );
  const combine = useCallback(
    (reads: AgentSessionListRead[]): AgentSessionListsState => {
      const data = Object.fromEntries(
        normalizedTaskIds.map((taskId, index) => [taskId, reads[index]?.data ?? []]),
      );
      if (!shouldReadLists) {
        return { data, loadedTaskIds: [], error: null, isPending: true };
      }
      const loadedTaskIds = normalizedTaskIds.filter(
        (_taskId, index) => reads[index]?.status === "success",
      );
      const failedRead = reads.find((read) => read.status === "error");
      if (failedRead) {
        return { data, loadedTaskIds, error: failedRead.error, isPending: false };
      }
      return {
        data,
        loadedTaskIds,
        error: null,
        isPending: reads.some((read) => read.status === "pending"),
      };
    },
    [normalizedTaskIds, shouldReadLists],
  );

  return useAgentSessionListQueries({
    targets,
    enabled: shouldReadLists,
    queryClient,
    readPort,
    combine,
  });
};

/** One task's saved session list. */
export type AgentSessionListRead = Pick<AgentSessionListQueryResult, "data" | "error" | "status">;

type UseAgentSessionListsArgs = {
  workspaceId: string | null;
  repoPath: string | null;
  taskIds: string[];
  enabled: boolean;
  queryClient: QueryClient;
  readPort?: AgentSessionReadPort;
};

const TARGET_SEPARATOR = "\u001f";
export const agentSessionListTargetKey = ({
  workspaceId,
  repoPath,
  taskId,
}: AgentSessionListTarget): string => JSON.stringify([workspaceId, repoPath, taskId]);

const toTargetsKey = (targets: readonly AgentSessionListTarget[]): string => {
  const byWorkspace = new Map<string, TargetGroup>();
  for (const target of targets) {
    const { workspaceId, repoPath, taskId } = target;
    const key = workspaceScopeKey(target);
    const entry = byWorkspace.get(key);
    if (entry) entry.taskIds.push(taskId);
    else byWorkspace.set(key, { scope: { workspaceId, repoPath }, taskIds: [taskId] });
  }
  return JSON.stringify(
    Array.from(byWorkspace.values(), ({ scope, taskIds }) => ({
      scope,
      taskIds: normalizeAgentSessionTaskIds(taskIds),
    })),
  );
};
