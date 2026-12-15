import type {
  HostRuntimeSnapshot,
  RunnersListResult,
  HostRuntimeStatus,
  RuntimeKind,
  RuntimeProfileId,
} from "@openducktor/contracts";
import { matchQuery, type QueryClient } from "@tanstack/react-query";
import { CONNECTION_RECONNECTED_EVENT_KIND } from "../recovery/connection-control-events";
import { errorMessage } from "../lib/errors";
import { runtimeProfilesOfSnapshot } from "../lib/runtime-profile-labels";
import { scheduleTask, type ScheduleTask } from "../lib/scheduling";
import type { RuntimeChangeListener } from "../connection/host-connection";
import {
  applyHostStatusEvent,
  hostRuntimeStatusQueryKeys,
  hostRuntimeStatusQueryOptions,
} from "../queries/host-runtime-status";
import { runnerQueryKeys } from "../queries/runners";
import { invalidateWorkspaceSettingsSnapshot } from "../queries/workspace";
import {
  resetProfileModelCatalogs,
  invalidateRuntimeProfileQueries,
} from "../queries/runtime-query-invalidation";
import type { HostStatusSnapshot } from "../types/diagnostics";
import type { HostRuntimeEventListener, HostRuntimeEvents } from "../types/session-slices";
import { withRuntimeStatusTimeout } from "./host-runtime-status-timeout";

export type HostRuntimeStatusOwnerPorts = {
  subscribeRuntimeChanges: (listener: RuntimeChangeListener) => Promise<() => void>;
  runtimeStatus: () => Promise<HostRuntimeSnapshot>;
};

type HostRuntimeStatusConnection = {
  /** Live runtime updates are unavailable. Cached state is not current. */
  streamError: string | null;
  /** Only a full read clears this error. Live row updates can clear the query error. */
  readError: string | null;
  /** A baseline read succeeded after the last subscription, reconnect, or host change. */
  hasBaseline: boolean;
  isRefreshing: boolean;
};

export type RuntimeGenerationChangeHandler = (
  runtimeKind: RuntimeKind,
  status: HostRuntimeStatus,
  runtimeProfileId?: RuntimeProfileId,
) => void;

/** Owns the one host runtime event subscription. It shares each event and the stream health. */
export type HostRuntimeStatusOwner = HostRuntimeEvents & {
  /** Subscribes to runtime changes, then reads the baseline. */
  start: () => void;
  stop: () => void;
  /** Reads a new baseline. Subscribes again first when live updates failed. */
  refresh: () => Promise<void>;
  getConnection: () => HostRuntimeStatusConnection;
  subscribeConnection: (listener: () => void) => () => void;
};

type ObservedGeneration = { runtimeId: string | null; isReady: boolean };

export const createHostRuntimeStatusOwner = ({
  queryClient,
  ports,
  scheduleTask: scheduler = scheduleTask,
  onRuntimeGenerationChange = invalidateForGeneration(queryClient),
}: {
  queryClient: QueryClient;
  ports: HostRuntimeStatusOwnerPorts;
  scheduleTask?: ScheduleTask;
  onRuntimeGenerationChange?: RuntimeGenerationChangeHandler;
}): HostRuntimeStatusOwner => {
  const options = hostRuntimeStatusQueryOptions(ports.runtimeStatus, scheduler);
  const connectionListeners = new Set<() => void>();
  const eventListeners = new Set<HostRuntimeEventListener>();
  // A change can arrive before the first baseline. Null means its catalogs still need a reset.
  const profileRevisions = new Map<RuntimeProfileId, string | null>();
  let stopRunnerObservation: (() => void) | undefined;
  const observedGenerations = new Map<RuntimeProfileId, ObservedGeneration>();
  let connection: HostRuntimeStatusConnection = {
    streamError: null,
    readError: null,
    hasBaseline: false,
    isRefreshing: false,
  };
  // Each start opens a new session. Late results from an earlier session are ignored.
  let session = 0;
  let isActive = false;
  let unsubscribe: (() => void) | null = null;
  let subscription: Promise<void> | null = null;
  let streamController: AbortController | null = null;
  let observedHostInstanceId: string | null = null;
  // Each baseline read replaces the earlier one. Only the latest read can set the baseline.
  let baselineRead = 0;
  let latestBaseline: Promise<void> | null = null;
  // Each stream failure, lost connection, or recovery starts a new epoch.
  let streamEpoch = 0;
  // The message of a lost host connection until the reconnect.
  let lostConnection: string | null = null;

  const updateConnection = (patch: Partial<HostRuntimeStatusConnection>): void => {
    connection = { ...connection, ...patch };
    for (const listener of connectionListeners) listener();
  };

  // Records a stream failure or recovery, then tells the event listeners.
  const changeStream = (
    streamError: string | null,
    patch: Partial<HostRuntimeStatusConnection> = {},
  ): void => {
    streamEpoch += 1;
    updateConnection({ ...patch, streamError });
    for (const listener of eventListeners) listener.onStreamChange();
  };

  // Reports each profile whose runtime generation or readiness changed since the last observation.
  const observeGenerations = (): void => {
    const snapshot = queryClient.getQueryData<HostStatusSnapshot>(
      hostRuntimeStatusQueryKeys.snapshot,
    );
    // A settings change can exclude models without replacing the runtime. Clear stale choices before the next read.
    const runner = queryClient
      .getQueryData<RunnersListResult>(runnerQueryKeys.list)
      ?.runners.find((item) => item.embedded);
    let profilesChanged = false;
    for (const entry of snapshot?.runtimeProfiles ?? []) {
      const revision = JSON.stringify([snapshot?.hostInstanceId, entry.revision]);
      const previous = profileRevisions.get(entry.id);
      if (previous === revision) continue;
      if (previous !== undefined) {
        // Keep the earlier revision until the runner list identifies the affected cache entries.
        if (!runner) continue;
        profilesChanged = true;
        const generation = observedGenerations.get(entry.id);
        const ready = entry.status?.state === "ready";
        const generationWillRefetch =
          ready &&
          generation !== undefined &&
          (!generation.isReady || generation.runtimeId !== entry.status?.runtimeId);
        resetProfileModelCatalogs(
          queryClient,
          runner.runnerId,
          entry,
          ready && !generationWillRefetch,
        );
      }
      profileRevisions.set(entry.id, revision);
    }
    if (profilesChanged) void invalidateWorkspaceSettingsSnapshot(queryClient);
    for (const entry of runtimeProfilesOfSnapshot(snapshot)) {
      if (!entry.status) continue;
      const status = entry.status;
      const next = { runtimeId: status.runtimeId, isReady: status.state === "ready" };
      const previous = observedGenerations.get(entry.id);
      observedGenerations.set(entry.id, next);
      if (
        previous !== undefined &&
        (previous.runtimeId !== next.runtimeId || previous.isReady !== next.isReady)
      ) {
        onRuntimeGenerationChange(status.kind, status, entry.id);
      }
    }
  };

  // An explicit refresh ends when the latest baseline read settles, not when its own read does.
  const settleBaseline = (readError: string | null): void => {
    updateConnection({ hasBaseline: readError === null, readError, isRefreshing: false });
  };

  const waitForLatestBaseline = async (readSession: number): Promise<void> => {
    let operation = latestBaseline;
    while (operation !== null && readSession === session) {
      await operation;
      if (operation === latestBaseline) return;
      operation = latestBaseline;
    }
  };

  const readBaseline = (readSession: number): Promise<void> => {
    if (readSession !== session) return Promise.resolve();
    const read = ++baselineRead;
    latestBaseline = (async () => {
      const isLatest = () => readSession === session && read === baselineRead;
      // A baseline must start after the current subscription or reconnect.
      await queryClient.cancelQueries({ queryKey: options.queryKey, exact: true });
      if (!isLatest()) return;
      try {
        const snapshot = await queryClient.fetchQuery({ ...options, staleTime: 0 });
        // A canceled read can resolve with cached data. It is not the current baseline.
        if (!isLatest()) return;
        observedHostInstanceId = snapshot.hostInstanceId;
        observeGenerations();
        settleBaseline(null);
      } catch (cause) {
        if (!isLatest()) return;
        settleBaseline(errorMessage(cause));
      }
    })();
    return latestBaseline;
  };

  const createListener =
    (listenerSession: number, signal: AbortSignal): RuntimeChangeListener =>
    (event) => {
      if (listenerSession !== session || signal.aborted) return;
      if ("__openducktorConnectionControl" in event) {
        if (event.kind === CONNECTION_RECONNECTED_EVENT_KIND) {
          lostConnection = null;
          changeStream(null, { hasBaseline: false });
          void readBaseline(listenerSession);
          return waitForLatestBaseline(listenerSession).then(() => {
            if (listenerSession !== session || signal.aborted) return;
            if (
              !connection.hasBaseline ||
              connection.streamError !== null ||
              connection.readError !== null
            )
              throw new Error(
                connection.readError ??
                  connection.streamError ??
                  lostConnection ??
                  "Runtime recovery did not establish current host state.",
              );
          });
        }
        // A stream warning is a lost host connection, not a stream failure. The host connection
        // state shows it, so the status views stay quiet. An open impact review stays blocked. A
        // baseline read in progress can miss later changes, so it does not count.
        lostConnection = event.message ?? "Runtime updates are unavailable.";
        baselineRead += 1;
        changeStream(null, { hasBaseline: false });
        return;
      }
      // A runtime, profile, or MCP bridge change updates the cache. Impact changes concern open reviews only.
      if (
        event.type === "runtime_changed" ||
        event.type === "runtime_profile_changed" ||
        event.type === "mcp_bridge_changed"
      ) {
        queryClient.setQueryData<HostStatusSnapshot>(options.queryKey, (current) =>
          applyHostStatusEvent(current, event),
        );
        if (event.type === "runtime_profile_changed" && !profileRevisions.has(event.profile.id))
          profileRevisions.set(event.profile.id, null);
        observeGenerations();
        if (observedHostInstanceId !== null && observedHostInstanceId !== event.hostInstanceId) {
          // A new host instance replaced the cache with one entry. Read its full state.
          observedHostInstanceId = event.hostInstanceId;
          updateConnection({ hasBaseline: false });
          void readBaseline(listenerSession);
        }
      }
      for (const listener of eventListeners) listener.onEvent(event);
    };

  const subscribe = (): Promise<void> => {
    streamController?.abort();
    unsubscribe?.();
    unsubscribe = null;
    const subscribeSession = session;
    const controller = new AbortController();
    streamController = controller;
    // The new subscription owns the stream state. A connection failure that the transport
    // reports while it subscribes must stay visible, so success does not clear it.
    const isRecovering = connection.streamError !== null;
    if (isRecovering) {
      // A new epoch prevents an earlier read from clearing the failure for event listeners.
      streamEpoch += 1;
      // The cache missed events while the stream failed. It is current again only after the
      // baseline read that follows this subscription, as after a reconnect.
      updateConnection({ streamError: null, hasBaseline: false });
    }
    const subscribeEpoch = streamEpoch;
    subscription = withRuntimeStatusTimeout(
      () =>
        ports
          .subscribeRuntimeChanges(createListener(subscribeSession, controller.signal))
          .then((stop) => {
            if (subscribeSession !== session || controller.signal.aborted) {
              stop();
              return;
            }
            // Keep cleanup even when registration and the deadline finish together.
            unsubscribe = stop;
          }),
      "subscribing to runtime changes",
      controller.signal,
      scheduler,
    ).then(
      () => {
        if (subscribeSession !== session || controller.signal.aborted) return;
        // Event listeners read again only when the new subscription is ready.
        if (isRecovering && streamEpoch === subscribeEpoch) changeStream(null);
      },
      (cause: unknown) => {
        if (subscribeSession !== session || controller.signal.aborted) return;
        controller.abort();
        unsubscribe?.();
        unsubscribe = null;
        changeStream(errorMessage(cause));
      },
    );
    return subscription;
  };

  return {
    start: () => {
      if (isActive) return;
      isActive = true;
      session += 1;
      // The subscription reports a connection that is still lost.
      lostConnection = null;
      const startSession = session;
      stopRunnerObservation = queryClient.getQueryCache().subscribe((event) => {
        if (
          event.type === "updated" &&
          event.action.type === "success" &&
          matchQuery({ queryKey: runnerQueryKeys.list, exact: true }, event.query)
        )
          observeGenerations();
      });
      // Subscribe before the baseline so no change between them is lost.
      void subscribe().then(() => readBaseline(startSession));
    },
    stop: () => {
      isActive = false;
      stopRunnerObservation?.();
      stopRunnerObservation = undefined;
      session += 1;
      streamController?.abort();
      streamController = null;
      unsubscribe?.();
      unsubscribe = null;
      subscription = null;
      void queryClient.cancelQueries({ queryKey: options.queryKey, exact: true });
      if (connection.isRefreshing) updateConnection({ isRefreshing: false });
    },
    refresh: async () => {
      if (!isActive) return;
      const refreshSession = session;
      updateConnection({ isRefreshing: true });
      if (subscription === null || connection.streamError !== null) {
        await subscribe();
      } else {
        await subscription;
      }
      await readBaseline(refreshSession);
    },
    getConnection: () => connection,
    getStreamHealth: () => ({
      error: connection.streamError ?? lostConnection,
      epoch: streamEpoch,
    }),
    subscribeEvents: (listener) => {
      eventListeners.add(listener);
      return () => {
        eventListeners.delete(listener);
      };
    },
    subscribeConnection: (listener) => {
      connectionListeners.add(listener);
      return () => {
        connectionListeners.delete(listener);
      };
    },
  };
};

const invalidateForGeneration =
  (queryClient: QueryClient): RuntimeGenerationChangeHandler =>
  (runtimeKind, status, runtimeProfileId) => {
    void invalidateRuntimeProfileQueries(
      queryClient,
      runtimeKind,
      runtimeProfileId ?? runtimeKind,
      status.state === "ready" ? "ready" : "stopped",
    );
  };
