import type {
  WorkspaceProcessList,
  WorkspaceProcessStopRequest,
  WorkspaceProcessStopResult,
} from "@openducktor/contracts";
import { type QueryClient, queryOptions, skipToken } from "@tanstack/react-query";
import { connectionHost } from "../connection/client-connection";

export const workspaceProcessQueryKeys = {
  list: (runnerId: string | null) => ["workspace-processes", runnerId] as const,
};

/**
 * The stop state of each connection. It outlives the view, so a view that opens again shows a
 * pending stop and keeps out-of-date rows disabled.
 *
 * `outdated` holds the time of each mark by process reference. A mark disables a row that the host
 * could not confirm after a stop. Only a host read that started after the mark replaces the row
 * and clears the mark.
 */
export type ProcessActionState = {
  outdated: ReadonlyMap<string, number>;
  pending: ReadonlySet<string>;
};

type ProcessActionStore = { state: ProcessActionState; listeners: Set<() => void> };

const actionStores = new WeakMap<QueryClient, Map<string, ProcessActionStore>>();
let sequence = 0;
const nextSequence = () => (sequence += 1);

const actionStoreFor = (queryClient: QueryClient, runnerId: string): ProcessActionStore => {
  let stores = actionStores.get(queryClient);
  if (!stores) {
    stores = new Map();
    actionStores.set(queryClient, stores);
  }
  let store = stores.get(runnerId);
  if (!store) {
    store = { state: { outdated: new Map(), pending: new Set() }, listeners: new Set() };
    stores.set(runnerId, store);
  }
  return store;
};

const updateActionState = (
  queryClient: QueryClient,
  runnerId: string,
  update: (state: ProcessActionState) => ProcessActionState,
): void => {
  const store = actionStoreFor(queryClient, runnerId);
  const next = update(store.state);
  if (next === store.state) return;
  store.state = next;
  for (const listener of store.listeners) listener();
};

const listsProcess = (list: WorkspaceProcessList | undefined, processRef: string): boolean =>
  list?.groups.some((group) => group.processes.some((row) => row.processRef === processRef)) ??
  false;

/** Subscribes to the stop state of a connection, for `useSyncExternalStore`. */
export const subscribeProcessActionState = (
  queryClient: QueryClient,
  runnerId: string,
  listener: () => void,
) => {
  const store = actionStoreFor(queryClient, runnerId);
  store.listeners.add(listener);
  return () => {
    store.listeners.delete(listener);
  };
};

export const readProcessActionState = (
  queryClient: QueryClient,
  runnerId: string,
): ProcessActionState => actionStoreFor(queryClient, runnerId).state;

/** The processes of the open workspaces. They change without host events, so the view reads them again. */
export const workspaceProcessesQueryOptions = (runnerId: string | null) =>
  queryOptions({
    queryKey: workspaceProcessQueryKeys.list(runnerId),
    queryFn: runnerId
      ? async ({ client, signal }): Promise<WorkspaceProcessList> => {
          const startedAt = nextSequence();
          const list = await connectionHost(client).workspaceProcessesList(runnerId, { signal });
          // This read replaces every row, so the host checked the rows that it keeps.
          updateActionState(client, runnerId, (state) => {
            const kept = new Map(
              [...state.outdated].filter(([, markedAt]) => markedAt > startedAt),
            );
            return kept.size === state.outdated.size ? state : { ...state, outdated: kept };
          });
          return list;
        }
      : skipToken,
    staleTime: 0,
    retry: false,
  });

const withoutProcesses = (
  list: WorkspaceProcessList | undefined,
  processRefs: ReadonlySet<string>,
): WorkspaceProcessList | undefined =>
  list && {
    ...list,
    groups: list.groups.map((group) => ({
      ...group,
      processes: group.processes.filter((row) => !processRefs.has(row.processRef)),
    })),
  };

/**
 * What the view does with a stopped process instance. `stale` keeps the last verified row with
 * its actions off until a fresh read checks it.
 */
export type WorkspaceProcessStopOutcome =
  | { kind: "removed"; result: Exclude<WorkspaceProcessStopResult, { issue: unknown }> }
  | { kind: "stale"; result: Extract<WorkspaceProcessStopResult, { issue: unknown }> }
  | { kind: "unchanged"; result: Extract<WorkspaceProcessStopResult, { issue: unknown }> }
  | { kind: "lost"; error: unknown };

export type WorkspaceProcessStopOutcomes = {
  processRef: string;
  outcome: WorkspaceProcessStopOutcome;
}[];

const outcomeOf = (result: WorkspaceProcessStopResult): WorkspaceProcessStopOutcome => {
  switch (result.kind) {
    case "stopped":
    case "already_exited":
      return { kind: "removed", result };
    case "out_of_date":
    case "unconfirmed":
      return { kind: "stale", result };
    case "pending":
    case "still_running":
      return { kind: "unchanged", result };
  }
};

/**
 * Sends one stop request for processes that stop together, and updates every cached scope that
 * shows them. Reads that started before the outcome are cancelled, so they cannot restore an old
 * row.
 */
export const stopWorkspaceProcesses = async (
  queryClient: QueryClient,
  request: WorkspaceProcessStopRequest,
): Promise<WorkspaceProcessStopOutcomes> => {
  const { runnerId } = request;
  try {
    return await sendStop(queryClient, request);
  } finally {
    updateActionState(queryClient, runnerId, (state) => {
      const pending = new Set(state.pending);
      for (const processRef of request.processRefs) pending.delete(processRef);
      return { ...state, pending };
    });
  }
};

const sendStop = async (
  queryClient: QueryClient,
  request: WorkspaceProcessStopRequest,
): Promise<WorkspaceProcessStopOutcomes> => {
  const { runnerId, processRefs } = request;
  // Marks the rows that the cached list shows now.
  const markOutdated = (refs: readonly string[]) => {
    const markedAt = nextSequence();
    const list = queryClient.getQueryData<WorkspaceProcessList>(
      workspaceProcessQueryKeys.list(runnerId),
    );
    const listed = refs.filter((processRef) => listsProcess(list, processRef));
    if (listed.length === 0) return;
    updateActionState(queryClient, runnerId, (state) => {
      const outdated = new Map(state.outdated);
      for (const processRef of listed) outdated.set(processRef, markedAt);
      return { ...state, outdated };
    });
  };
  updateActionState(queryClient, runnerId, (state) => ({
    ...state,
    pending: new Set([...state.pending, ...processRefs]),
  }));
  let results: { processRef: string; result: WorkspaceProcessStopResult }[];
  try {
    ({ results } = await connectionHost(queryClient).workspaceProcessStop(request));
  } catch (error) {
    // The host may have accepted the request before the reply was lost.
    markOutdated(processRefs);
    await queryClient.cancelQueries({ queryKey: workspaceProcessQueryKeys.list(runnerId) });
    void queryClient.invalidateQueries({ queryKey: workspaceProcessQueryKeys.list(runnerId) });
    return processRefs.map((processRef) => ({ processRef, outcome: { kind: "lost", error } }));
  }
  const outcomes = results.map(({ processRef, result }) => ({
    processRef,
    outcome: outcomeOf(result),
  }));
  const refsOf = (kind: WorkspaceProcessStopOutcome["kind"]) =>
    outcomes.filter(({ outcome }) => outcome.kind === kind).map(({ processRef }) => processRef);
  const removed = new Set(refsOf("removed"));
  markOutdated(refsOf("stale"));
  await queryClient.cancelQueries({ queryKey: workspaceProcessQueryKeys.list(runnerId) });
  if (removed.size > 0) {
    queryClient.setQueryData<WorkspaceProcessList>(
      workspaceProcessQueryKeys.list(runnerId),
      (list) => withoutProcesses(list, removed),
    );
    updateActionState(queryClient, runnerId, (state) => ({
      ...state,
      outdated: new Map([...state.outdated].filter(([ref]) => !removed.has(ref))),
    }));
  }
  void queryClient.invalidateQueries({ queryKey: workspaceProcessQueryKeys.list(runnerId) });
  return outcomes;
};
