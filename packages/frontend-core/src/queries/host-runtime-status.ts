import type {
  HostMcpBridgeChangedEvent,
  HostMcpBridgeStatus,
  HostRuntimeChangedEvent,
  HostRuntimeProfileChangedEvent,
  HostRuntimeSnapshot,
  HostRuntimeStatus,
  RuntimeProfileEntry,
} from "@openducktor/contracts";
import { queryOptions } from "@tanstack/react-query";
import { scheduleTask, type ScheduleTask } from "../lib/scheduling";
import { withRuntimeStatusTimeout } from "../runtime/host-runtime-status-timeout";
import type { HostStatusSnapshot } from "../types/diagnostics";

export const hostRuntimeStatusQueryKeys = {
  snapshot: (runnerId: string) => ["host-runtime-status", runnerId] as const,
};

export const applyHostStatusEvent = (
  current: HostStatusSnapshot | undefined,
  event: HostRuntimeChangedEvent | HostRuntimeProfileChangedEvent | HostMcpBridgeChangedEvent,
): HostStatusSnapshot =>
  mergeHostStatusSnapshots(
    current,
    event.type === "runtime_changed"
      ? { hostInstanceId: event.hostInstanceId, runtimes: [event.status], mcpBridge: null }
      : event.type === "runtime_profile_changed"
        ? {
            hostInstanceId: event.hostInstanceId,
            runtimes: [],
            runtimeProfiles: [event.profile],
            mcpBridge: null,
          }
        : { hostInstanceId: event.hostInstanceId, runtimes: [], mcpBridge: event.status },
  );

/**
 * The host runtime status owner reads the baseline only after it subscribes to runtime changes.
 * Observers use `enabled: false` and never start this read.
 */
export const hostRuntimeStatusQueryOptions = (
  runnerId: string,
  runtimeStatus: () => Promise<HostRuntimeSnapshot>,
  scheduler: ScheduleTask = scheduleTask,
) =>
  queryOptions({
    queryKey: hostRuntimeStatusQueryKeys.snapshot(runnerId),
    queryFn: ({ signal }): Promise<HostStatusSnapshot> =>
      withRuntimeStatusTimeout(runtimeStatus, "reading runtime status", signal, scheduler),
    staleTime: Infinity,
    gcTime: Infinity,
    // Merge every write with the cached snapshot by host instance and revision.
    // SAFETY: this query key holds only HostStatusSnapshot values.
    structuralSharing: (oldData, newData) =>
      mergeHostStatusSnapshots(
        oldData as HostStatusSnapshot | undefined,
        newData as HostStatusSnapshot,
      ),
  });

const newerStatus = <Status extends HostRuntimeStatus | HostMcpBridgeStatus>(
  current: Status | null | undefined,
  incoming: Status,
): Status => (current != null && current.revision > incoming.revision ? current : incoming);

const newerProfileEntry = (
  current: RuntimeProfileEntry | undefined,
  incoming: RuntimeProfileEntry,
): RuntimeProfileEntry => {
  if (!current) return incoming;
  if (current.removed !== incoming.removed) {
    return incoming.removed ? incoming : current;
  }
  if (current.revision > incoming.revision) return current;
  if (incoming.revision > current.revision) return incoming;
  const currentStatusRevision = current.status?.revision ?? -1;
  const incomingStatusRevision = incoming.status?.revision ?? -1;
  return currentStatusRevision > incomingStatusRevision ? current : incoming;
};

/**
 * Merges a host status into the cached one. A status from another host instance replaces the
 * cache. Within one host instance, each runtime kind, runtime profile, and the MCP bridge keep
 * the entry with the higher revision, so a late baseline read cannot restore older state.
 */
const mergeHostStatusSnapshots = (
  current: HostStatusSnapshot | undefined,
  incoming: HostStatusSnapshot,
): HostStatusSnapshot => {
  if (current === undefined || current.hostInstanceId !== incoming.hostInstanceId) {
    return incoming;
  }
  const currentByKind = new Map(current.runtimes.map((status) => [status.kind, status]));
  const incomingKinds = new Set(incoming.runtimes.map((status) => status.kind));

  let mergedProfiles: RuntimeProfileEntry[] | undefined = current.runtimeProfiles;
  if (incoming.runtimeProfiles !== undefined) {
    const currentById = new Map((current.runtimeProfiles ?? []).map((entry) => [entry.id, entry]));
    const incomingIds = new Set(incoming.runtimeProfiles.map((entry) => entry.id));
    mergedProfiles = [
      ...incoming.runtimeProfiles.map((entry) =>
        newerProfileEntry(currentById.get(entry.id), entry),
      ),
      ...(current.runtimeProfiles ?? []).filter((entry) => !incomingIds.has(entry.id)),
    ];
  }

  const next: HostStatusSnapshot = {
    hostInstanceId: incoming.hostInstanceId,
    runtimes: [
      ...incoming.runtimes.map((status) => newerStatus(currentByKind.get(status.kind), status)),
      ...current.runtimes.filter((status) => !incomingKinds.has(status.kind)),
    ],
    mcpBridge:
      incoming.mcpBridge === null
        ? current.mcpBridge
        : newerStatus(current.mcpBridge, incoming.mcpBridge),
  };
  if (mergedProfiles !== undefined) {
    next.runtimeProfiles = mergedProfiles;
  }
  return next;
};
