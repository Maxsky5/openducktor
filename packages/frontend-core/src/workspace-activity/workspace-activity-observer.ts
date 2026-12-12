import type {
  AgentSessionLiveEnvelope,
  RunnerId,
  RunnerWorkspaceRef,
  WorkspaceRecord,
} from "@openducktor/contracts";
import { errorMessage } from "../lib/errors";
import { requireWorkspaceCheckoutRef } from "../workspaces/workspace-runner";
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
  "workspaceId" | "workspaceName" | "checkout"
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
  syncWorkspaces(workspaces: readonly WorkspaceActivityWorkspace[]): void;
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

type Observation = {
  /** The runner of the observed checkout. A new runner starts a new observation. */
  runnerId: RunnerId | null;
  cancelled: boolean;
  stop: (() => void) | null;
  projection: WorkspaceActivityProjection;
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
    observation.cancelled = true;
    observation.stop?.();
    observations.delete(workspaceId);
    cache.delete(workspaceId);
  };

  const startObservation = (workspace: WorkspaceActivityWorkspace): void => {
    const observation: Observation = {
      runnerId: workspace.checkout?.runnerId ?? null,
      cancelled: false,
      stop: null,
      projection: emptyWorkspaceActivityProjection(),
    };
    observations.set(workspace.workspaceId, observation);

    // The load outcome is read back from the port, which reports both the
    // archived keys and a failed read, so neither is kept here.
    const settleArchived = (): void => {
      if (!observation.cancelled) {
        emit();
      }
    };
    void archivedSessions.load(workspace.workspaceId).then(settleArchived, settleArchived);

    const receive = (envelope: AgentSessionLiveEnvelope): void => {
      if (observation.cancelled) {
        return;
      }
      const projection = applyWorkspaceActivityEnvelope(observation.projection, envelope);
      if (projection === observation.projection) {
        return;
      }
      observation.projection = projection;
      emit();
    };
    try {
      const { runnerId, workspaceId } = requireWorkspaceCheckoutRef(workspace);
      observation.stop = observe({ runnerId, workspaceId }, receive);
    } catch (cause) {
      if (observation.cancelled) {
        return;
      }
      observation.projection = {
        ...observation.projection,
        unavailableReason: errorMessage(cause),
      };
      emit();
    }
  };

  return {
    // Reusable after dispose. React StrictMode mounts, tears down, then mounts
    // the same observer again, so a disposed observer must observe again.
    syncWorkspaces(workspaces: readonly WorkspaceActivityWorkspace[]): void {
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
        const current = observations.get(workspace.workspaceId);
        if (current && current.runnerId === (workspace.checkout?.runnerId ?? null)) {
          continue;
        }
        if (current) {
          stopObservation(workspace.workspaceId);
        }
        startObservation(workspace);
        changed = true;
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
