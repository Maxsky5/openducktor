import { runnerQueryKeys } from "../../queries/runner-keys";
import {
  defaultRuntimeProfileId,
  type AgentSessionLiveEnvelope,
  type AgentSessionLiveRef,
  type StartupOperationSnapshot,
  type StartupPreparedHandoff,
  type RunnerWorkspaceRef,
  type RuntimeProfileId,
  runnerIdSchema,
  type RunnersListResult,
} from "@openducktor/contracts";
import { agentSessionRefKey, runnerWorkspaceKey } from "@openducktor/core";
import type { QueryClient } from "@tanstack/react-query";
import type { WorkspaceSessionLiveSource } from "../../workspace-activity/workspace-session-live-source";
import { runtimeProfilesOfSnapshot } from "../../lib/runtime-profile-labels";
import { hostRuntimeStatusQueryKeys } from "../../queries/host-runtime-status";
import type { HostStatusSnapshot } from "../../types/diagnostics";

type RepositoryEvidence = {
  scope: RunnerWorkspaceRef;
  epoch: number;
  ready: Promise<void>;
  stop?: () => void;
  closed: boolean;
  baseline: number;
  present: Map<string, number>;
  targets: Set<string>;
  removed: Map<string, number>;
};
type Receipt = { handoff: StartupPreparedHandoff; epoch: number };
type Owner = {
  source: WorkspaceSessionLiveSource | null;
  /** The live evidence of each workspace checkout, by `runnerWorkspaceKey`. */
  repositories: Map<string, RepositoryEvidence>;
  attempts: Map<
    string,
    { scopeKey: string; epoch: number; runtimes: Map<RuntimeProfileId, number> }
  >;
  runtimeEpochs: Map<RuntimeProfileId, number>;
  runtimeStates: Map<RuntimeProfileId, { state: string; runtimeId: string | null }>;
  /** Maps a live runtimeId to the profile that owns it so handoffs resolve their profile epoch. */
  profileByRuntimeId: Map<string, RuntimeProfileId>;
  receipts: Map<string, Receipt>;
  listeners: Set<() => void>;
  stopRuntime: () => void;
  released: boolean;
};

const handoffProfileId = (
  owner: Owner,
  status: HostStatusSnapshot | undefined,
  handoff: StartupPreparedHandoff,
): RuntimeProfileId => {
  const fromStatus = runtimeProfilesOfSnapshot(status).find(
    (entry) => entry.status?.runtimeId === handoff.runtimeId,
  )?.id;
  if (fromStatus) return fromStatus;
  return (
    owner.profileByRuntimeId.get(JSON.stringify([handoff.ref.runnerId, handoff.runtimeId])) ??
    defaultRuntimeProfileId(handoff.ref.runtimeKind)
  );
};
const owners = new WeakMap<QueryClient, Owner>();

export function registerStartupLiveSource(
  queryClient: QueryClient,
  source: WorkspaceSessionLiveSource,
): () => void {
  const owner = ownerFor(queryClient);
  owner.source = source;
  return () => {
    if (owner.source === source) releaseStartupPreparations(queryClient);
  };
}

/** Observe the existing repository source before dispatch. This sends no native session command. */
export async function observeStartupPreparation(
  queryClient: QueryClient,
  scope: RunnerWorkspaceRef,
  startupAttemptId: string,
): Promise<void> {
  const scopeKey = runnerWorkspaceKey(scope);
  const owner = ownerFor(queryClient);
  if (!owner.source)
    throw new Error(
      "Session progress is not available. Open the workspace again, then start the session.",
    );
  let evidence = owner.repositories.get(scopeKey);
  if (!evidence) {
    const entry: RepositoryEvidence = {
      scope: { runnerId: scope.runnerId, workspaceId: scope.workspaceId },
      epoch: 0,
      ready: Promise.resolve(),
      closed: false,
      baseline: -1,
      present: new Map(),
      targets: new Set(),
      removed: new Map(),
    };
    owner.repositories.set(scopeKey, entry);
    entry.ready = owner.source
      .observeAgentSessionLive(entry.scope, (envelope) => accept(owner, scopeKey, entry, envelope))
      .then((stop) => {
        if (entry.closed || owner.released) stop();
        else entry.stop = stop;
      });
    evidence = entry;
  }
  const existing = owner.attempts.get(startupAttemptId);
  const attempt = existing ?? { scopeKey, epoch: 0, runtimes: new Map<RuntimeProfileId, number>() };
  if (!existing) owner.attempts.set(startupAttemptId, attempt);
  try {
    await evidence.ready;
  } catch (cause) {
    evidence.closed = true;
    if (owner.repositories.get(scopeKey) === evidence) owner.repositories.delete(scopeKey);
    if (owner.attempts.get(startupAttemptId) === attempt) owner.attempts.delete(startupAttemptId);
    throw cause;
  }
  if (owner.released || evidence.closed || owner.attempts.get(startupAttemptId) !== attempt)
    throw new Error(
      "The app lost track of the session start. Check the session before you start it again.",
    );
  if (!existing) {
    attempt.epoch = evidence.epoch;
    attempt.runtimes = new Map(owner.runtimeEpochs);
  }
}

/** Wait for ordered live evidence, without a second native preparation or a replacement launch. */
export async function adoptStartupPreparedHandoff(
  queryClient: QueryClient,
  snapshot: StartupOperationSnapshot,
): Promise<void> {
  const handoff = snapshot.prepared;
  if (!handoff) return;
  const owner = ownerFor(queryClient);
  const attempt = owner.attempts.get(snapshot.context.startupAttemptId);
  const evidence = owner.repositories.get(runnerWorkspaceKey(handoff.ref));
  if (!attempt || !evidence || owner.released)
    throw new Error(
      "The app lost track of the session start. Check the session before you start it again.",
    );
  const key = agentSessionRefKey(handoff.ref);
  await new Promise<void>((resolve, reject) => {
    const check = () => {
      const status = queryClient.getQueryData<HostStatusSnapshot>(
        hostRuntimeStatusQueryKeys.snapshot(handoff.ref.runnerId),
      );
      const profileId = handoffProfileId(owner, status, handoff);
      if (
        owner.released ||
        evidence.closed ||
        owner.attempts.get(snapshot.context.startupAttemptId) !== attempt ||
        attempt.epoch !== evidence.epoch ||
        (attempt.runtimes.get(JSON.stringify([handoff.ref.runnerId, profileId])) ?? 0) !==
          (owner.runtimeEpochs.get(JSON.stringify([handoff.ref.runnerId, profileId])) ?? 0) ||
        (evidence.removed.get(key) ?? -1) >= handoff.liveStateSequence ||
        (evidence.baseline >= handoff.liveStateSequence && !evidence.targets.has(key))
      ) {
        owner.listeners.delete(check);
        reject(
          new Error(
            "The session start is not confirmed. Check the session before you start it again.",
          ),
        );
      } else if (isCovered(evidence, handoff)) {
        owner.listeners.delete(check);
        const profileEntry = runtimeProfilesOfSnapshot(status).find(
          (item) => item.id === profileId,
        );
        const runtime = profileEntry?.status ?? null;
        const server = queryClient.getQueryData<RunnersListResult>(runnerQueryKeys.list);
        if (
          (server && server.hostInstanceId !== snapshot.hostInstanceId) ||
          (profileEntry?.removed ?? false) ||
          (runtime && (runtime.state !== "ready" || runtime.runtimeId !== handoff.runtimeId))
        ) {
          reject(new Error("The runtime changed during the session start. Check the session."));
          return;
        }
        owner.receipts.set(key, { handoff, epoch: evidence.epoch });
        resolve();
        notify(owner);
      }
    };
    owner.listeners.add(check);
    check();
  });
}

export function hasStartupPreparedHandoff(
  queryClient: QueryClient,
  ref: AgentSessionLiveRef | null,
): boolean {
  if (!ref) return false;
  const owner = owners.get(queryClient);
  const receipt = owner?.receipts.get(agentSessionRefKey(ref));
  const evidence = owner?.repositories.get(runnerWorkspaceKey(ref));
  return (
    receipt !== undefined &&
    evidence !== undefined &&
    receipt.epoch === evidence.epoch &&
    isCovered(evidence, receipt.handoff)
  );
}

export function isStartupPreparedHandoffCurrent(
  queryClient: QueryClient,
  startupAttemptId: string,
  handoff: StartupPreparedHandoff,
): boolean {
  const owner = owners.get(queryClient);
  const attempt = owner?.attempts.get(startupAttemptId);
  const evidence = owner?.repositories.get(runnerWorkspaceKey(handoff.ref));
  const receipt = owner?.receipts.get(agentSessionRefKey(handoff.ref));
  if (!owner || !attempt || !evidence || !receipt) return false;
  const status = queryClient.getQueryData<HostStatusSnapshot>(
    hostRuntimeStatusQueryKeys.snapshot(handoff.ref.runnerId),
  );
  const profileId = handoffProfileId(owner, status, handoff);
  return (
    attempt.scopeKey === runnerWorkspaceKey(handoff.ref) &&
    attempt.epoch === evidence.epoch &&
    receipt.epoch === evidence.epoch &&
    (attempt.runtimes.get(JSON.stringify([handoff.ref.runnerId, profileId])) ?? 0) ===
      (owner.runtimeEpochs.get(JSON.stringify([handoff.ref.runnerId, profileId])) ?? 0) &&
    receipt.handoff.runtimeId === handoff.runtimeId &&
    isCovered(evidence, handoff)
  );
}

export function subscribeStartupPreparations(
  queryClient: QueryClient,
  listener: () => void,
): () => void {
  const owner = ownerFor(queryClient);
  owner.listeners.add(listener);
  return () => {
    owner.listeners.delete(listener);
  };
}

export function releaseStartupPreparationAttempt(
  queryClient: QueryClient,
  startupAttemptId: string,
): void {
  const owner = owners.get(queryClient);
  if (!owner) return;
  owner.attempts.delete(startupAttemptId);
  notify(owner);
}

/** A new checkout stream starts a new sequence even when the workspace stays open. */
export function releaseStartupPreparationCheckout(
  queryClient: QueryClient,
  scope: RunnerWorkspaceRef,
): void {
  const owner = owners.get(queryClient);
  const scopeKey = runnerWorkspaceKey(scope);
  const evidence = owner?.repositories.get(scopeKey);
  if (!owner || !evidence) return;
  evidence.closed = true;
  evidence.stop?.();
  owner.repositories.delete(scopeKey);
  for (const [id, attempt] of owner.attempts)
    if (attempt.scopeKey === scopeKey) owner.attempts.delete(id);
  for (const [key, receipt] of owner.receipts)
    if (runnerWorkspaceKey(receipt.handoff.ref) === scopeKey) owner.receipts.delete(key);
  notify(owner);
}

export function releaseStartupPreparations(queryClient: QueryClient): void {
  const owner = owners.get(queryClient);
  if (!owner) return;
  owner.released = true;
  owner.stopRuntime();
  for (const evidence of owner.repositories.values()) {
    evidence.closed = true;
    evidence.stop?.();
  }
  owner.receipts.clear();
  owner.attempts.clear();
  notify(owner);
  owner.listeners.clear();
  owners.delete(queryClient);
}

function ownerFor(queryClient: QueryClient): Owner {
  const owner = owners.get(queryClient);
  if (owner) return owner;
  const entry: Owner = {
    source: null,
    repositories: new Map(),
    attempts: new Map(),
    runtimeEpochs: new Map(),
    runtimeStates: new Map(),
    profileByRuntimeId: new Map(),
    receipts: new Map(),
    listeners: new Set(),
    stopRuntime: () => {},
    released: false,
  };
  entry.stopRuntime = queryClient.getQueryCache().subscribe(({ query }) => {
    const [group, target] = query.queryKey;
    if (group !== "host-runtime-status") return;
    const runnerId = runnerIdSchema.safeParse(target).data;
    if (!runnerId) return;
    const status = queryClient.getQueryData<HostStatusSnapshot>(
      hostRuntimeStatusQueryKeys.snapshot(runnerId),
    );
    if (!status) return;
    const profiles = runtimeProfilesOfSnapshot(status);
    const profilesById = new Map(profiles.map((profile) => [profile.id, profile]));
    let changed = false;
    for (const profile of profiles) {
      const runtimeKey = JSON.stringify([runnerId, profile.id]);
      const runtime = profile.status;
      if (runtime?.runtimeId) {
        entry.profileByRuntimeId.set(JSON.stringify([runnerId, runtime.runtimeId]), profile.id);
      }
      const nextState = runtime
        ? { state: runtime.state, runtimeId: runtime.runtimeId }
        : { state: "removed", runtimeId: null };
      const previous = entry.runtimeStates.get(runtimeKey);
      if (
        previous &&
        (previous.runtimeId !== nextState.runtimeId ||
          (previous.state === "ready" && nextState.state !== "ready"))
      ) {
        entry.runtimeEpochs.set(runtimeKey, (entry.runtimeEpochs.get(runtimeKey) ?? 0) + 1);
        changed = true;
      }
      entry.runtimeStates.set(runtimeKey, nextState);
    }
    for (const [key, receipt] of entry.receipts) {
      if (receipt.handoff.ref.runnerId !== runnerId) continue;
      const profileId = handoffProfileId(entry, status, receipt.handoff);
      const profile = profilesById.get(profileId);
      const runtime = profile?.status;
      if (
        profile?.removed ||
        (runtime && (runtime.state !== "ready" || runtime.runtimeId !== receipt.handoff.runtimeId))
      ) {
        entry.receipts.delete(key);
        changed = true;
      }
    }
    if (changed) notify(entry);
  });
  owners.set(queryClient, entry);
  return entry;
}

function notify(owner: Owner): void {
  for (const listener of Array.from(owner.listeners)) listener();
}

function accept(
  owner: Owner,
  scopeKey: string,
  evidence: RepositoryEvidence,
  envelope: AgentSessionLiveEnvelope,
): void {
  if (owner.released || evidence.closed) return;
  if (envelope.type === "snapshot") {
    if (envelope.historyReplayGap) {
      evidence.epoch += 1;
      for (const [key, receipt] of owner.receipts)
        if (runnerWorkspaceKey(receipt.handoff.ref) === scopeKey) owner.receipts.delete(key);
    }
    if (envelope.sequence !== undefined) {
      evidence.baseline = envelope.sequence;
      const present = new Map<string, number>();
      const targets = new Set<string>();
      for (const session of envelope.sessions) {
        const key = agentSessionRefKey(session.ref);
        targets.add(key);
        const sequence = session.statusUnavailableReason
          ? evidence.present.get(key)
          : envelope.sequence;
        if (sequence !== undefined) present.set(key, sequence);
      }
      for (const key of evidence.targets)
        if (!targets.has(key)) evidence.removed.set(key, envelope.sequence);
      evidence.present = present;
      evidence.targets = targets;
    }
  } else if (envelope.type === "session_removed") {
    const key = agentSessionRefKey(envelope.ref);
    evidence.present.delete(key);
    evidence.targets.delete(key);
    evidence.removed.set(key, envelope.sequence ?? evidence.baseline);
    owner.receipts.delete(key);
  } else if (
    envelope.type === "session_upsert" ||
    envelope.type === "task_session_records_updated"
  ) {
    const session = envelope.type === "session_upsert" ? envelope.session : envelope.liveSession;
    if (session && envelope.sequence !== undefined) {
      const key = agentSessionRefKey(session.ref);
      evidence.targets.add(key);
      if (!session.statusUnavailableReason) evidence.present.set(key, envelope.sequence);
    }
  }
  for (const [key, receipt] of owner.receipts)
    if (
      runnerWorkspaceKey(receipt.handoff.ref) === scopeKey &&
      !isCovered(evidence, receipt.handoff)
    )
      owner.receipts.delete(key);
  notify(owner);
}

function isCovered(evidence: RepositoryEvidence, handoff: StartupPreparedHandoff): boolean {
  const key = agentSessionRefKey(handoff.ref);
  return (
    !evidence.closed &&
    (evidence.removed.get(key) ?? -1) < handoff.liveStateSequence &&
    (evidence.present.get(key) ?? -1) >= handoff.liveStateSequence
  );
}
