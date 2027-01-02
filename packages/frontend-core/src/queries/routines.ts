import type {
  Routine,
  RoutineRef,
  RoutineRun,
  RoutineSchedule,
  RoutineSchedulePreview,
} from "@openducktor/contracts";
import { type QueryClient, queryOptions } from "@tanstack/react-query";
import { connectionHost, connectionOf } from "../connection/client-connection";
import { observeHostStream } from "./observe-host-stream";
import { customAgentRolesQueryOptions } from "./workspace-sessions";

export const routineQueryKeys = {
  all: ["routines"] as const,
  list: ["routines", "list"] as const,
  workspaceRuns: (workspaceId: string) => ["routines", "runs", workspaceId] as const,
  runs: ({ workspaceId, routineId }: RoutineRef) =>
    [...routineQueryKeys.workspaceRuns(workspaceId), routineId] as const,
  histories: ["routines", "history"] as const,
  history: (workspaceId: string | null) => [...routineQueryKeys.histories, workspaceId] as const,
  schedulePreview: (schedule: RoutineSchedule | null) =>
    ["routine-schedule-preview", schedule] as const,
};

/** The Routines of all open workspaces. Host events keep the list current. */
export const routinesQueryOptions = () =>
  queryOptions<Routine[]>({
    queryKey: routineQueryKeys.list,
    queryFn: ({ client, signal }) => connectionHost(client).routinesList({ signal }),
    staleTime: Number.POSITIVE_INFINITY,
  });

/** The newest runs of one Routine, newest first. Host events keep the list current. */
export const routineRunsQueryOptions = (ref: RoutineRef) =>
  queryOptions<RoutineRun[]>({
    queryKey: routineQueryKeys.runs(ref),
    queryFn: ({ client, signal }) => connectionHost(client).routineRunsList(ref, { signal }),
    staleTime: Number.POSITIVE_INFINITY,
  });

/** The newest runs of all Routines, of one workspace or of every open one. Host events keep it current. */
export const routineHistoryQueryOptions = (workspaceId: string | null) =>
  queryOptions<RoutineRun[]>({
    queryKey: routineQueryKeys.history(workspaceId),
    queryFn: ({ client, signal }) =>
      connectionHost(client).routineHistoryList({ workspaceId }, { signal }),
    staleTime: Number.POSITIVE_INFINITY,
  });

/** Reads what the Routines page and the details of a Routine show, before they open. */
export const preloadRoutines = (client: QueryClient): void => {
  void client.prefetchQuery(routinesQueryOptions());
  void client.prefetchQuery(routineHistoryQueryOptions(null));
  void client.prefetchQuery({ ...customAgentRolesQueryOptions(), staleTime: Infinity });
};

/** The text and the next due time of a schedule that is not saved. The time passes, so no cache. */
export const routineSchedulePreviewQueryOptions = (schedule: RoutineSchedule | null) =>
  queryOptions<RoutineSchedulePreview>({
    queryKey: routineQueryKeys.schedulePreview(schedule),
    queryFn: ({ client, signal }) => {
      if (!schedule) throw new Error("Complete the schedule before its preview.");
      return connectionHost(client).routineSchedulePreview({ schedule }, { signal });
    },
    enabled: schedule !== null,
    staleTime: 0,
    gcTime: 0,
  });

/**
 * Reads the Routines and their history again. A workspace that opens or closes sends no Routine
 * event, so its caller uses this too.
 */
export const refreshRoutineList = async (client: QueryClient): Promise<void> => {
  await Promise.all([
    client.invalidateQueries({ queryKey: routineQueryKeys.list }),
    client.invalidateQueries({ queryKey: routineQueryKeys.histories }),
  ]);
};

/** Reads the Routines of a workspace again, such as after an archive changed a session link. */
export const refreshWorkspaceRoutines = async (
  client: QueryClient,
  workspaceId: string,
  routineId?: string,
): Promise<void> => {
  await Promise.all([
    refreshRoutineList(client),
    client.invalidateQueries({
      queryKey:
        routineId === undefined
          ? routineQueryKeys.workspaceRuns(workspaceId)
          : routineQueryKeys.runs({ workspaceId, routineId }),
    }),
  ]);
};

/**
 * Shows a Routine that the host answered, and reads the list again. The answer can be older than
 * the last run of the list.
 */
export const showSavedRoutine = (client: QueryClient, saved: Routine): void => {
  client.setQueryData(
    routinesQueryOptions().queryKey,
    (routines) => routines && [...routines.filter(({ id }) => id !== saved.id), saved],
  );
  void client.invalidateQueries({ queryKey: routineQueryKeys.list });
};

/** Shows a run that the host started in every list at once, and reads them again. */
export const showStartedRun = (client: QueryClient, ref: RoutineRef, run: RoutineRun): void => {
  const { workspaceId, routineId } = ref;
  client.setQueryData(routinesQueryOptions().queryKey, (routines) =>
    routines?.map((routine) => (routine.id === routineId ? { ...routine, lastRun: run } : routine)),
  );
  for (const { queryKey } of [
    routineRunsQueryOptions(ref),
    routineHistoryQueryOptions(workspaceId),
    routineHistoryQueryOptions(null),
  ])
    client.setQueryData(
      queryKey,
      (runs) => runs && [run, ...runs.filter(({ id }) => id !== run.id)],
    );
  void refreshWorkspaceRoutines(client, workspaceId, routineId);
};

/**
 * Keeps the Routine reads of a query client current from the host event stream. A reconnect that
 * missed events reads them all again. Returns the unsubscribe.
 */
export const observeRoutineChanges = (client: QueryClient): (() => void) => {
  const connection = connectionOf(client);
  return observeHostStream(connection, {
    subscribe: connection.host.subscribeRoutineChanges,
    onEvent: ({ workspaceId, routineId }) =>
      refreshWorkspaceRoutines(client, workspaceId, routineId),
    onMissedEvents: () => client.invalidateQueries({ queryKey: routineQueryKeys.all }),
    warning: { id: "routine-changes", title: "Routines may be out of date" },
  });
};
