import {
  type MachineAlert,
  type MachineResources,
  RUNNER_RESOURCES_CAPABILITY,
  type RunnersListResult,
} from "@openducktor/contracts";
import {
  type QueryClient,
  queryOptions,
  useQueries,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { useCallback, useMemo, useSyncExternalStore } from "react";
import { connectionHost } from "../connection/client-connection";
import { useHostCapability } from "../connection/use-host-capability";
import { errorMessage } from "../lib/errors";
import { useRunners } from "./runners";

/** A visible view reads this often. */
export const VISIBLE_RESOURCES_REFRESH_MS = 2_000;
/** The alert mark reads this often while no view shows the resources. */
export const AMBIENT_RESOURCES_REFRESH_MS = 10_000;
/** The runner can add one second, so a value on screen is never older than five seconds. */
const VALUE_LIFETIME_MS = 4_000;

/** One read. A failed one has no value that gets old, so its reason shows until the next read ends. */
type RunnerResourcesRead =
  | { status: "read"; expiresAtMs: number; resources: MachineResources }
  | { status: "failed"; reason: string; last: MachineResources | undefined };

/**
 * `last` holds the resources of the last good read, for the rows of a view. Its alerts have no
 * value, and a view shows no other value of it.
 */
export type RunnerResourcesState =
  /** The host has no resources, or the runner is not online. A view shows nothing. */
  | { kind: "none" }
  | { kind: "runner_update_required" }
  | { kind: "loading"; last: MachineResources | undefined }
  | { kind: "failed"; reason: string; last: MachineResources | undefined }
  | { kind: "ready"; resources: MachineResources };

const ALL_RESOURCES_KEY = ["runner-resources"] as const;
const runnerResourcesQueryKey = (runnerId: string) => [...ALL_RESOURCES_KEY, runnerId] as const;

const lastResourcesOf = (read: RunnerResourcesRead | undefined): MachineResources | undefined =>
  read?.status === "read" ? read.resources : read?.last;

/**
 * The alerts without the values that change on each read. So a reader of the alerts renders again
 * only when a problem starts or ends.
 */
const withoutValues = (alerts: readonly MachineAlert[]): MachineAlert[] =>
  alerts.map((alert) => ({ ...alert, freeBytes: null }));

/** Undefined when no read was good, so a reader does not take it for a machine without problems. */
const lastAlertsOf = (read: RunnerResourcesRead): MachineAlert[] | undefined => {
  const resources = lastResourcesOf(read);
  return resources && withoutValues(resources.alerts);
};

const resultData = <Data>(results: readonly { data: Data }[]): Data[] =>
  results.map(({ data }) => data);

/** The resources change without host events, so each view reads them again. */
const runnerResourcesQueryOptions = (runnerId: string) =>
  queryOptions({
    queryKey: runnerResourcesQueryKey(runnerId),
    queryFn: async ({ client, queryKey, signal }): Promise<RunnerResourcesRead> => {
      const expiresAtMs = Date.now() + VALUE_LIFETIME_MS;
      try {
        const resources = await connectionHost(client).runnerResourcesRead(runnerId, { signal });
        return { status: "read", expiresAtMs, resources };
      } catch (cause) {
        if (signal.aborted) throw cause;
        const last = lastResourcesOf(client.getQueryData<RunnerResourcesRead>(queryKey));
        return { status: "failed", reason: errorMessage(cause), last };
      }
    },
    staleTime: 0,
    retry: false,
    refetchOnWindowFocus: true,
  });

/**
 * Watches the last known alerts of these runners. It starts no read. A runner without a good read
 * since it came online has no entry. The result changes only when a problem starts or ends.
 */
export const useLastRunnerAlerts = (
  runners: readonly { runnerId: string }[],
): ReadonlyMap<string, MachineAlert[]> => {
  // Stable while each `data` is, because TanStack Query shares the structure of equal results.
  const alerts = useQueries({
    queries: runners.map(({ runnerId }) => ({
      ...runnerResourcesQueryOptions(runnerId),
      enabled: false,
      select: lastAlertsOf,
    })),
    combine: resultData,
  });
  return useMemo(
    () =>
      new Map(
        runners.flatMap(({ runnerId }, index) => {
          const known = alerts[index];
          return known ? [[runnerId, known] as const] : [];
        }),
      ),
    [runners, alerts],
  );
};

/**
 * Reads the watched machines again now, as when the pointer reaches the button of a view. A machine
 * needs half a second to measure its CPU, so the view opens with its values.
 */
export const useResourcesRefresh = (): (() => void) => {
  const client = useQueryClient();
  return useCallback(
    () =>
      void client.refetchQueries(
        { queryKey: ALL_RESOURCES_KEY, type: "active" },
        { cancelRefetch: false },
      ),
    [client],
  );
};

/**
 * A runner that leaves its connection takes its measures and its alerts with it. A new runner
 * instance starts without the values of the one before.
 */
export const dropDisconnectedResources = (
  client: QueryClient,
  previous: RunnersListResult | undefined,
  next: RunnersListResult,
): void => {
  const current = new Map(
    next.runners.map((row) => [row.runnerId, row.status === "online" ? row.instanceId : null]),
  );
  for (const { runnerId, status, instanceId } of previous?.runners ?? []) {
    if (status !== "online" || current.get(runnerId) === instanceId) continue;
    client
      .getQueryCache()
      .find({ queryKey: runnerResourcesQueryKey(runnerId) })
      ?.reset();
  }
};

/** True until `expiresAtMs`. The component renders again at that time. */
const useIsCurrent = (expiresAtMs: number): boolean => {
  const subscribe = useCallback(
    (onExpired: () => void) => {
      // A timer can fire just before its time, and the value must be expired then.
      const timer = setTimeout(onExpired, Math.max(0, expiresAtMs - Date.now()) + 20);
      return () => clearTimeout(timer);
    },
    [expiresAtMs],
  );
  const read = () => Date.now() < expiresAtMs;
  return useSyncExternalStore(subscribe, read, read);
};

/**
 * The resources of the machine of a runner. A visible view needs no `refreshMs`. False is for a view
 * that is out of sight. Views of one runner share one query, and it reads only while the app is
 * visible.
 */
export const useRunnerResources = (
  runnerId: string,
  refreshMs: number | false = VISIBLE_RESOURCES_REFRESH_MS,
): RunnerResourcesState => {
  const supported = useHostCapability(RUNNER_RESOURCES_CAPABILITY);
  const runner = useRunners().data?.runners.find((row) => row.runnerId === runnerId);
  const online = runner?.status === "online";
  const readable = supported && online && runner.capabilities.includes(RUNNER_RESOURCES_CAPABILITY);
  const { data } = useQuery({
    ...runnerResourcesQueryOptions(runnerId),
    enabled: readable && refreshMs !== false,
    refetchInterval: readable && refreshMs,
  });
  const isCurrent = useIsCurrent(data?.status === "read" ? data.expiresAtMs : 0);
  if (!supported || !online) return { kind: "none" };
  if (!readable) return { kind: "runner_update_required" };
  if (data?.status === "read" && isCurrent) return { kind: "ready", resources: data.resources };
  const known = lastResourcesOf(data);
  const last = known && { ...known, alerts: withoutValues(known.alerts) };
  return data?.status === "failed"
    ? { kind: "failed", reason: data.reason, last }
    : { kind: "loading", last };
};
