import type {
  AgentSessionLiveEnvelope,
  RunnerId,
  RunnerSummary,
  RunnerWorkspaceRef,
  WorkspaceRecord,
} from "@openducktor/contracts";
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
  UNKNOWN_WORKSPACE_SESSION_LIVE_STATE,
  type WorkspaceActivityState,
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
  syncWorkspaces(
    workspaces: readonly WorkspaceActivityWorkspace[],
    runners: readonly RunnerSummary[],
  ): void;
  /** Report the health of the shared workspace session record stream. */
  setSessionRecordsError(message: string | null): void;
  subscribe(listener: () => void): () => void;
  getWorkspaceActivity(workspaceId: string): WorkspaceActivityState;
  /** Live facts for session navigation. The object stays the same until an observed change. */
  getSessionLiveSnapshot(): WorkspaceSessionLiveSnapshot;
  /** The existing lightweight projection, mounted by an open session preview only. */
  getWorkspaceProjection(workspaceId: string): WorkspaceActivityProjection | null;
  dispose(): void;
};

export type WorkspaceSessionLiveSnapshot = {
  /** Per-root live facts of each observed workspace. */
  statesByWorkspaceId: ReadonlyMap<string, WorkspaceSessionLiveState>;
  /** Health of the shared workspace session record stream. */
  sessionRecordsError: string | null;
};

type Source = {
  instanceId: string | null;
  projection: WorkspaceActivityProjection;
  stop?: () => void;
};
type Observation = {
  sources: Map<RunnerId, Source>;
  projection: WorkspaceActivityProjection;
};

const combined = (sources: Map<string, Source>): WorkspaceActivityProjection => {
  const active = Array.from(sources.values(), (entry) => entry.projection);
  if (active.length === 1) return active[0]!;
  return {
    sessions: new Map(active.flatMap((row) => [...row.sessions])),
    faults: new Map(active.flatMap((row) => [...row.faults])),
    hasSnapshot: active.every((row) => row.hasSnapshot),
    unavailableReason: active.find((row) => row.unavailableReason)?.unavailableReason ?? null,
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
    const reason =
      (archived.status === "error" ? archived.reason : null) ??
      observation.projection.unavailableReason ??
      sessionRecordsError;
    if (reason !== null) {
      return { kind: "unavailable", reason };
    }
    if (!observation.projection.hasSnapshot || archived.status !== "ready") {
      return UNKNOWN_WORKSPACE_ACTIVITY;
    }
    return {
      kind: "ready",
      ...foldWorkspaceActivityBadges(observation.projection.sessions, archived.keys),
    };
  };

  const computeWorkspaceSessionLive = (workspaceId: string): WorkspaceSessionLiveState => {
    const projection = observations.get(workspaceId)?.projection;
    if (!projection) {
      return UNKNOWN_WORKSPACE_SESSION_LIVE_STATE;
    }
    const sessions = foldWorkspaceSessionLiveFacts(projection.sessions, projection.faults);
    const { faults } = projection;
    if (projection.unavailableReason !== null) {
      return { kind: "unavailable", reason: projection.unavailableReason, sessions, faults };
    }
    return projection.hasSnapshot
      ? { kind: "ready", sessions, faults }
      : UNKNOWN_WORKSPACE_SESSION_LIVE_STATE;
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
    const row: Observation = { sources: new Map(), projection: emptyWorkspaceActivityProjection() };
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
    runners: readonly RunnerSummary[],
  ): boolean => {
    const { workspaceId } = workspace;
    let changed = false;
    const online = onlineWorkspaceRunners(workspace, runners);
    for (const [id, source] of row.sources) {
      if (
        online.some(
          ({ runnerId, instanceId }) => id === runnerId && source.instanceId === instanceId,
        )
      )
        continue;
      row.sources.delete(id);
      source.stop?.();
      changed = true;
    }
    for (const { runnerId, instanceId } of online) {
      if (row.sources.has(runnerId)) continue;
      changed = true;
      const source: Source = { instanceId, projection: emptyWorkspaceActivityProjection() };
      row.sources.set(runnerId, source);
      try {
        source.stop = observe({ runnerId, workspaceId }, (envelope) => {
          if (observations.get(workspaceId) !== row || row.sources.get(runnerId) !== source) return;
          const next = applyWorkspaceActivityEnvelope(source.projection, envelope);
          if (next === source.projection) return;
          source.projection = next;
          row.projection = combined(row.sources);
          emit();
        });
      } catch (cause) {
        source.projection = { ...source.projection, unavailableReason: errorMessage(cause) };
      }
    }
    if (!online.length) {
      const reason = workspace.checkouts.length
        ? "Runner offline. Reconnect a workspace runner."
        : workspaceCheckoutMissingMessage(workspace.workspaceName);
      if (row.projection.unavailableReason === reason) return changed;
      row.projection = { ...emptyWorkspaceActivityProjection(), unavailableReason: reason };
      return true;
    }
    if (changed) row.projection = combined(row.sources);
    return changed;
  };

  return {
    // Reusable after dispose. React StrictMode mounts, tears down, then mounts
    // the same observer again, so a disposed observer must observe again.
    syncWorkspaces(
      workspaces: readonly WorkspaceActivityWorkspace[],
      runners: readonly RunnerSummary[],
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
        if (syncSources(workspace, current, runners)) changed = true;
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
      const statesByWorkspaceId = new Map<string, WorkspaceSessionLiveState>();
      for (const workspaceId of observations.keys()) {
        const known = previous?.statesByWorkspaceId.get(workspaceId);
        const computed = computeWorkspaceSessionLive(workspaceId);
        const state = known && sameWorkspaceSessionLiveState(known, computed) ? known : computed;
        changed ||= state !== known;
        statesByWorkspaceId.set(workspaceId, state);
      }
      const value = !changed && previous ? previous : { statesByWorkspaceId, sessionRecordsError };
      liveSnapshot = { version, value };
      return value;
    },
    getWorkspaceProjection(workspaceId: string): WorkspaceActivityProjection | null {
      return observations.get(workspaceId)?.projection ?? null;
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
