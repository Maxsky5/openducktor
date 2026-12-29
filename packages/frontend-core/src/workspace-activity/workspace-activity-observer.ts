import type {
  AgentSessionLiveEnvelope,
  RunnersListResult,
  RunnerWorkspaceRef,
  WorkspaceRecord,
} from "@openducktor/contracts";
import { runnerBlockReason } from "../connection/runner-selection";
import { errorMessage } from "../lib/errors";
import {
  workspaceCheckoutMissingMessage,
  onlineWorkspaceRunners,
} from "../workspaces/workspace-runner";
import {
  applyWorkspaceActivityEnvelope,
  emptyWorkspaceActivityProjection,
  type WorkspaceActivityProjection,
} from "./workspace-activity-projection";
import {
  foldWorkspaceActivityBadges,
  foldWorkspaceSessionLiveFacts,
  sameWorkspaceActivityState,
  sameWorkspaceSessionLiveState,
  UNKNOWN_WORKSPACE_ACTIVITY,
  type WorkspaceActivityState,
  type WorkspaceLiveStates,
  type WorkspaceSessionLiveState,
} from "./workspace-activity-state";

type WorkspaceActivityWorkspace = Pick<
  WorkspaceRecord,
  "workspaceId" | "workspaceName" | "checkouts"
>;

/**
 * Current archived chat state of one workspace, keyed by agent session identity.
 *
 * The state is read from the source on every fold instead of being kept by the
 * observer, so a read that fails and later succeeds clears the tile by itself.
 */
export type WorkspaceActivityArchivedSessions =
  | { status: "unknown" }
  | { status: "ready"; keys: ReadonlySet<string> }
  | { status: "error"; reason: string };

/**
 * Archived chat records of a workspace, keyed by agent session identity.
 *
 * Archived chats must not produce a badge, and the workspace session record
 * list is the only place the archived flag exists.
 */
export type WorkspaceActivityArchivedSessionsPort = {
  load(workspaceId: string): Promise<void>;
  read(workspaceId: string): WorkspaceActivityArchivedSessions;
  subscribe(onChange: () => void): () => void;
};

export type WorkspaceActivityObserver = {
  /** Without a runner list, the state of each workspace stays unknown. */
  syncWorkspaces(
    workspaces: readonly WorkspaceActivityWorkspace[],
    registry: RunnersListResult | undefined,
  ): void;
  /** Report the health of the shared workspace session record stream. */
  setSessionRecordsError(message: string | null): void;
  subscribe(listener: () => void): () => void;
  getWorkspaceActivity(workspaceId: string): WorkspaceActivityState;
  /** Live facts for session navigation. The object stays the same until an observed change. */
  getSessionLiveSnapshot(): WorkspaceSessionLiveSnapshot;
  /** The lightweight projection of one runner, mounted by an open session preview only. */
  getProjection(checkout: RunnerWorkspaceRef): WorkspaceActivityProjection | null;
  dispose(): void;
};

export type WorkspaceSessionLiveSnapshot = {
  /** Per-root live facts of each observed workspace, by the runner that owns the sessions. */
  statesByWorkspaceId: ReadonlyMap<string, WorkspaceLiveStates>;
  /** Health of the shared workspace session record stream. */
  sessionRecordsError: string | null;
};

/** One runner that has a folder of the workspace. Only an online runner has a stream. */
type Source = {
  online: boolean;
  instanceId: string | null;
  projection: WorkspaceActivityProjection;
  stop?: () => void;
};
type Observation = {
  sources: Map<string, Source>;
  /** Why the workspace has no runner at all. */
  missingCheckout: string | null;
};

const sessionLiveState = ({ online, projection }: Source): WorkspaceSessionLiveState => {
  const { faults, hasSnapshot, unavailableReason } = projection;
  if (!hasSnapshot && unavailableReason === null) return { kind: "unknown" };
  const sessions = foldWorkspaceSessionLiveFacts(projection.sessions, faults);
  if (unavailableReason === null) return { kind: "ready", sessions, faults };
  return {
    kind: "unavailable",
    reason: unavailableReason,
    ...(!online && { offline: true as const }),
    sessions,
    faults,
  };
};

/**
 * Keep one reduced live projection per workspace of the rail.
 *
 * Every workspace of the rail is observed, selected or not, so a tile reports
 * its own activity without a workspace switch.
 */
export const createWorkspaceActivityObserver = ({
  observe,
  archivedSessions,
}: {
  observe(
    input: RunnerWorkspaceRef,
    listener: (envelope: AgentSessionLiveEnvelope) => void,
  ): () => void;
  archivedSessions: WorkspaceActivityArchivedSessionsPort;
}): WorkspaceActivityObserver => {
  const observations = new Map<string, Observation>();
  const listeners = new Set<() => void>();
  const cache = new Map<string, { version: number; state: WorkspaceActivityState }>();
  let sessionRecordsError: string | null = null;
  let stopArchivedSubscription: (() => void) | null = null;
  let version = 0;
  let liveSnapshot: { version: number; value: WorkspaceSessionLiveSnapshot } | null = null;

  const emit = (): void => {
    version += 1;
    for (const listener of listeners) {
      listener();
    }
  };

  const computeWorkspaceActivity = (workspaceId: string): WorkspaceActivityState => {
    const observation = observations.get(workspaceId);
    if (!observation) {
      return UNKNOWN_WORKSPACE_ACTIVITY;
    }
    const archived = archivedSessions.read(workspaceId);
    const sources = Array.from(observation.sources.values());
    // An offline runner shows on its own sessions, so the tile follows the online ones.
    const online = sources.filter((source) => source.online);
    const current = online.filter(
      ({ projection }) => projection.hasSnapshot && projection.unavailableReason === null,
    );
    const streamReason =
      (online.length ? online : sources).find(({ projection }) => projection.unavailableReason)
        ?.projection.unavailableReason ?? observation.missingCheckout;
    const reason =
      (archived.status === "error" ? archived.reason : null) ??
      (current.length ? null : streamReason) ??
      sessionRecordsError;
    if (reason !== null) {
      return { kind: "unavailable", reason };
    }
    if (!current.length || archived.status !== "ready") {
      return UNKNOWN_WORKSPACE_ACTIVITY;
    }
    const badges = foldWorkspaceActivityBadges(
      new Map(current.flatMap(({ projection }) => [...projection.sessions])),
      archived.keys,
    );
    return {
      kind: "ready",
      ...badges,
      statusUnavailableReason: badges.statusUnavailableReason ?? streamReason,
    };
  };

  const stopObservation = (workspaceId: string): void => {
    const observation = observations.get(workspaceId);
    if (!observation) {
      return;
    }
    observations.delete(workspaceId);
    for (const source of observation.sources.values()) source.stop?.();
    cache.delete(workspaceId);
  };

  const startObservation = (workspaceId: string): Observation => {
    const row: Observation = { sources: new Map(), missingCheckout: null };
    observations.set(workspaceId, row);
    const settled = () => {
      if (observations.get(workspaceId) === row) emit();
    };
    void archivedSessions.load(workspaceId).then(settled, settled);
    return row;
  };

  const syncSources = (
    workspace: WorkspaceActivityWorkspace,
    row: Observation,
    registry: RunnersListResult | undefined,
  ): boolean => {
    const { workspaceId } = workspace;
    const missingCheckout = workspace.checkouts.length
      ? null
      : workspaceCheckoutMissingMessage(workspace.workspaceName);
    let changed = row.missingCheckout !== missingCheckout;
    row.missingCheckout = missingCheckout;
    const instances = new Map(
      onlineWorkspaceRunners(workspace, registry?.runners ?? []).map((runner) => [
        runner.runnerId,
        runner.instanceId,
      ]),
    );
    const next = new Map(
      workspace.checkouts.map(({ runnerId }) => {
        const online = instances.has(runnerId);
        const source: Source = {
          online,
          instanceId: instances.get(runnerId) ?? null,
          projection: emptyWorkspaceActivityProjection(),
        };
        if (!online && registry)
          source.projection.unavailableReason = runnerBlockReason(registry, runnerId, workspace);
        return [runnerId, source] as const;
      }),
    );
    for (const [runnerId, source] of row.sources) {
      const latest = next.get(runnerId);
      if (
        latest?.online === source.online &&
        latest.instanceId === source.instanceId &&
        (source.online ||
          latest.projection.unavailableReason === source.projection.unavailableReason)
      )
        continue;
      row.sources.delete(runnerId);
      source.stop?.();
      changed = true;
    }
    for (const [runnerId, source] of next) {
      if (row.sources.has(runnerId)) continue;
      changed = true;
      row.sources.set(runnerId, source);
      if (!source.online) continue;
      try {
        source.stop = observe({ runnerId, workspaceId }, (envelope) => {
          if (observations.get(workspaceId) !== row || row.sources.get(runnerId) !== source) return;
          const projection = applyWorkspaceActivityEnvelope(source.projection, envelope);
          if (projection === source.projection) return;
          source.projection = projection;
          emit();
        });
      } catch (cause) {
        source.projection = { ...source.projection, unavailableReason: errorMessage(cause) };
      }
    }
    return changed;
  };

  return {
    // Reusable after dispose. React StrictMode mounts, tears down, then mounts
    // the same observer again, so a disposed observer must observe again.
    syncWorkspaces(
      workspaces: readonly WorkspaceActivityWorkspace[],
      registry: RunnersListResult | undefined,
    ): void {
      stopArchivedSubscription ??= archivedSessions.subscribe(emit);
      const nextWorkspaceIds = new Set(workspaces.map((workspace) => workspace.workspaceId));
      let changed = false;
      for (const workspaceId of observations.keys()) {
        if (!nextWorkspaceIds.has(workspaceId)) {
          stopObservation(workspaceId);
          changed = true;
        }
      }
      for (const workspace of workspaces) {
        const current =
          observations.get(workspace.workspaceId) ?? startObservation(workspace.workspaceId);
        if (syncSources(workspace, current, registry)) changed = true;
      }
      if (changed) {
        emit();
      }
    },
    setSessionRecordsError(message: string | null): void {
      if (sessionRecordsError === message) {
        return;
      }
      sessionRecordsError = message;
      emit();
    },
    subscribe(listener: () => void): () => void {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    // Returns a stable object identity while the state is unchanged, so a tile
    // subscribed through useSyncExternalStore does not re-render needlessly.
    getWorkspaceActivity(workspaceId: string): WorkspaceActivityState {
      const entry = cache.get(workspaceId);
      if (entry && entry.version === version) {
        return entry.state;
      }
      const computed = computeWorkspaceActivity(workspaceId);
      const state =
        entry && sameWorkspaceActivityState(entry.state, computed) ? entry.state : computed;
      cache.set(workspaceId, { version, state });
      return state;
    },
    // A session upsert changes the projection for each streamed message. The snapshot stays the
    // same object while the live facts stay equal, so the session lists do not build again.
    getSessionLiveSnapshot(): WorkspaceSessionLiveSnapshot {
      if (liveSnapshot?.version === version) {
        return liveSnapshot.value;
      }
      const previous = liveSnapshot?.value;
      let changed =
        previous === undefined ||
        previous.sessionRecordsError !== sessionRecordsError ||
        previous.statesByWorkspaceId.size !== observations.size;
      const statesByWorkspaceId = new Map<string, WorkspaceLiveStates>();
      for (const [workspaceId, { sources }] of observations) {
        const known = previous?.statesByWorkspaceId.get(workspaceId);
        const states = new Map<string, WorkspaceSessionLiveState>();
        let same = known?.size === sources.size;
        for (const [runnerId, source] of sources) {
          const before = known?.get(runnerId);
          const computed = sessionLiveState(source);
          const state =
            before && sameWorkspaceSessionLiveState(before, computed) ? before : computed;
          same &&= state === before;
          states.set(runnerId, state);
        }
        changed ||= !same;
        statesByWorkspaceId.set(workspaceId, same && known ? known : states);
      }
      const value = !changed && previous ? previous : { statesByWorkspaceId, sessionRecordsError };
      liveSnapshot = { version, value };
      return value;
    },
    getProjection({
      runnerId,
      workspaceId,
    }: RunnerWorkspaceRef): WorkspaceActivityProjection | null {
      return observations.get(workspaceId)?.sources.get(runnerId)?.projection ?? null;
    },
    dispose(): void {
      stopArchivedSubscription?.();
      stopArchivedSubscription = null;
      for (const workspaceId of observations.keys()) {
        stopObservation(workspaceId);
      }
      listeners.clear();
      cache.clear();
      liveSnapshot = null;
    },
  };
};
