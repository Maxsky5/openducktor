import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  createElement,
  type PropsWithChildren,
  type ReactElement,
  useEffect,
  useMemo,
  useState,
  useSyncExternalStore,
  Fragment,
  useLayoutEffect,
} from "react";
import {
  createHostRuntimeStatusOwner,
  type HostRuntimeStatusOwnerPorts,
} from "../../runtime/host-runtime-status-owner";
import { hostRuntimeStatusQueryOptions } from "../../queries/host-runtime-status";
import { toProfileById, toStatusByProfileId } from "../../lib/runtime-profile-labels";
import type { HostRuntimeStatusMap, HostStatusSnapshot } from "../../types/diagnostics";
import type { HostRuntimeStatusContextValue } from "../../types/session-slices";
import { HostRuntimeStatusContext } from "../../sessions/session-contexts";
import { useHostConnection } from "../../connection/client-connection-react";
import { useRunnerSelection } from "../../queries/runners";
import { runnerUnavailable } from "../../connection/runner-selection";
import { isConnectionControlEvent } from "../../recovery/connection-control-events";

type Status = HostRuntimeStatusContextValue;
const inactive = (reason: string | null): Status => ({
  snapshot: null,
  statusByKind: {},
  profilesById: {},
  statusByProfileId: {},
  isCurrent: false,
  isRefreshing: false,
  readError: reason,
  streamError: null,
  isLoading: reason === null,
  refresh: async () => {},
  runtimeEvents: {
    subscribeEvents: () => () => {},
    getStreamHealth: () => ({ error: reason, epoch: 0 }),
  },
});

const createStatusDirectory = () => {
  let values = new Map<string, Status>();
  const listeners = new Set<() => void>();
  const set = (id: string, status: Status | null) => {
    values = new Map(values);
    if (status) values.set(id, status);
    else values.delete(id);
    for (const listener of listeners) listener();
  };
  return {
    set,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    read: () => values,
  };
};

/** Each online runner owns a separate baseline and runtime event stream. */
export function HostRuntimeStatusProvider({ children }: PropsWithChildren): ReactElement {
  const { runnerId, list, reason, isPending } = useRunnerSelection();
  const [directory] = useState(createStatusDirectory);
  const current = useSyncExternalStore(directory.subscribe, directory.read, directory.read);
  const value = useMemo(() => {
    const values = new Map<string, Status>();
    for (const runner of list?.runners ?? []) {
      const error = runnerUnavailable(runner);
      values.set(
        runner.runnerId,
        error ? inactive(error) : (current.get(runner.runnerId) ?? inactive(null)),
      );
    }
    const missing = inactive(isPending ? null : (reason ?? "Select a registered runner."));
    const forRunner = (id: string) => values.get(id) ?? missing;
    return { ...(runnerId ? forRunner(runnerId) : missing), forRunner };
  }, [current, runnerId, list, isPending, reason]);
  return createElement(
    Fragment,
    null,
    list?.runners
      .filter((runner) => runner.status === "online")
      .map((runner) =>
        createElement(RunnerStatusOwner, {
          key: JSON.stringify([runner.runnerId, runner.instanceId]),
          runnerId: runner.runnerId,
          directory,
        }),
      ),
    createElement(HostRuntimeStatusContext.Provider, { value }, children),
  );
}

function RunnerStatusOwner({
  runnerId,
  directory,
}: {
  runnerId: string;
  directory: ReturnType<typeof createStatusDirectory>;
}): null {
  const queryClient = useQueryClient();
  const host = useHostConnection();
  const [ports] = useState<HostRuntimeStatusOwnerPorts>(() => ({
    subscribeRuntimeChanges: (listener) =>
      host.subscribeRuntimeChanges((event) => {
        if (isConnectionControlEvent(event) || event.runnerId === runnerId) return listener(event);
      }),
    runtimeStatus: () => host.client.runtimeStatus(runnerId),
  }));
  const [owner] = useState(() => createHostRuntimeStatusOwner({ runnerId, ports, queryClient }));
  useEffect(() => {
    owner.start();
    return owner.stop;
  }, [owner]);
  const connection = useSyncExternalStore(
    owner.subscribeConnection,
    owner.getConnection,
    owner.getConnection,
  );
  const snapshotQuery = useQuery({
    ...hostRuntimeStatusQueryOptions(runnerId, ports.runtimeStatus),
    enabled: false,
  });
  const snapshot = snapshotQuery.data;
  const readError = connection.readError;

  const value = useMemo(
    (): HostRuntimeStatusContextValue => ({
      snapshot: snapshot ?? null,
      statusByKind: toStatusByKind(snapshot),
      statusByProfileId: toStatusByProfileId(snapshot),
      profilesById: toProfileById(snapshot),
      isCurrent: connection.streamError === null && connection.hasBaseline && readError === null,
      isLoading:
        readError === null &&
        connection.streamError === null &&
        (!connection.hasBaseline || snapshot === undefined),
      readError,
      streamError: connection.streamError,
      isRefreshing: connection.isRefreshing,
      refresh: owner.refresh,
      runtimeEvents: owner,
    }),
    [connection, owner, readError, snapshot],
  );

  useLayoutEffect(() => directory.set(runnerId, value), [directory, runnerId, value]);
  useLayoutEffect(() => () => directory.set(runnerId, null), [directory, runnerId]);
  return null;
}

const toStatusByKind = (snapshot: HostStatusSnapshot | undefined): HostRuntimeStatusMap => {
  const statusByKind: HostRuntimeStatusMap = {};
  for (const status of snapshot?.runtimes ?? []) {
    statusByKind[status.kind] = status;
  }
  return statusByKind;
};
