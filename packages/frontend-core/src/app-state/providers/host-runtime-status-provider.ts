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
import {
  hostRuntimeStatusQueryKeys,
  hostRuntimeStatusQueryOptions,
} from "../../queries/host-runtime-status";
import { toProfileById, toStatusByProfileId } from "../../lib/runtime-profile-labels";
import type { HostRuntimeStatusMap, HostStatusSnapshot } from "../../types/diagnostics";
import type { RunnerRuntimeStatus as Status } from "../../types/session-slices";
import { HostRuntimeStatusContext } from "../../sessions/session-contexts";
import { createStore, type StoreApi } from "zustand/vanilla";
import { useHostConnection } from "../../connection/client-connection-react";
import { useRunnerSelection } from "../../queries/runners";
import { runnerUnavailable } from "../../connection/runner-selection";
import { isConnectionControlEvent } from "../../recovery/connection-control-events";

/** The status of a runner without an owner. Its last profiles still name its runtimes and models. */
const inactive = (reason: string | null, last?: HostStatusSnapshot): Status => ({
  snapshot: null,
  statusByKind: {},
  profilesById: toProfileById(last),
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

type StatusDirectory = StoreApi<ReadonlyMap<string, Status>>;

const setStatus = (directory: StatusDirectory, runnerId: string, status: Status | null): void => {
  const next = new Map(directory.getState());
  if (status) next.set(runnerId, status);
  else next.delete(runnerId);
  directory.setState(next, true);
};

/** Each online runner owns a separate baseline and runtime event stream. */
export function HostRuntimeStatusProvider({ children }: PropsWithChildren): ReactElement {
  const { runnerId, list, reason, isPending } = useRunnerSelection();
  const queryClient = useQueryClient();
  const [directory] = useState<StatusDirectory>(() => createStore(() => new Map()));
  const current = useSyncExternalStore(directory.subscribe, directory.getState, directory.getState);
  const value = useMemo(() => {
    const values = new Map<string, Status>();
    for (const runner of list?.runners ?? []) {
      const error = runnerUnavailable(runner);
      const last = queryClient.getQueryData<HostStatusSnapshot>(
        hostRuntimeStatusQueryKeys.snapshot(runner.runnerId),
      );
      const owned = error ? undefined : current.get(runner.runnerId);
      values.set(runner.runnerId, owned ?? inactive(error, last));
    }
    const missing = inactive(isPending ? null : (reason ?? "Select a registered runner."));
    const forRunner = (id: string) => values.get(id) ?? missing;
    return { ...(runnerId ? forRunner(runnerId) : missing), forRunner };
  }, [current, runnerId, list, isPending, reason, queryClient]);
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
  directory: StatusDirectory;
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
    (): Status => ({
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

  useLayoutEffect(() => setStatus(directory, runnerId, value), [directory, runnerId, value]);
  useLayoutEffect(() => () => setStatus(directory, runnerId, null), [directory, runnerId]);
  return null;
}

const toStatusByKind = (snapshot: HostStatusSnapshot | undefined): HostRuntimeStatusMap => {
  const statusByKind: HostRuntimeStatusMap = {};
  for (const status of snapshot?.runtimes ?? []) {
    statusByKind[status.kind] = status;
  }
  return statusByKind;
};
