import type {
  AgentSessionAssociation,
  AgentSessionLiveEnvelope,
  AgentSessionLiveSnapshot,
} from "@openducktor/contracts";
import {
  agentSessionStatusFromActivity,
  describeAgentSessionScope,
  resolveAgentSessionAssociationTransition,
} from "@openducktor/core";
import { replaceEqualDeep } from "@tanstack/react-query";
import {
  agentSessionIdentityKey,
  toAgentSessionIdentity,
} from "../../../lib/agent-session-identity";
import {
  type AgentSessionCollection,
  editAgentSessionCollection,
  getAgentSession,
  replaceAgentSession,
} from "../../agent-session-collection";
import type {
  AgentPendingInputSource,
  AgentSessionIdentity,
  AgentSessionRuntimeTarget,
  AgentSessionState,
} from "../../../types/agent-orchestrator";
import { closeBackgroundQuestions } from "../support/background-questions";
import { settleUnverifiedSessionHistory } from "../history/session-history-freshness";
import { createSessionMessagesState } from "../support/messages";
import { projectSessionTranscriptActivity } from "./agent-session-live-activity";

type LiveProjectionEnvelope = Extract<
  AgentSessionLiveEnvelope,
  { type: "session_upsert" | "session_removed" | "transcript_event" }
>;

type InputUpdate = {
  current: AgentSessionState;
  next: AgentSessionState;
};

type DirectInput = {
  directOwners: readonly AgentSessionState[];
  updates: Map<string, InputUpdate>;
};

export const rebuildProjectedPendingInput = (
  collection: AgentSessionCollection,
): AgentSessionCollection => {
  const { directOwners, updates } = readDirectInput(collection);
  const mirroredApprovalKeys = new Set<string>();
  const mirroredQuestionKeys = new Set<string>();
  const copiedArrays = new WeakSet<unknown[]>();
  for (const owner of directOwners) {
    if (owner.pendingApprovals.length === 0 && owner.pendingQuestions.length === 0) {
      continue;
    }
    const ownerIdentity: AgentSessionRuntimeTarget = {
      runnerId: owner.runnerId,
      externalSessionId: owner.externalSessionId,
      runtimeKind: owner.runtimeKind,
      workingDirectory: owner.workingDirectory,
      sessionAssociation: owner.sessionAssociation,
    };
    const ownerKey = agentSessionIdentityKey(ownerIdentity);
    const visited = new Set([ownerKey]);
    let descendant = owner;

    while (descendant.liveParentExternalSessionId) {
      const parentKey = agentSessionIdentityKey({
        runnerId: descendant.runnerId,
        externalSessionId: descendant.liveParentExternalSessionId,
        runtimeKind: descendant.runtimeKind,
        workingDirectory: descendant.workingDirectory,
      });
      const update = updates.get(parentKey);
      const parent = update?.next ?? collection.get(parentKey);
      if (!parent || visited.has(parentKey)) {
        break;
      }
      visited.add(parentKey);
      const source: AgentPendingInputSource = {
        kind: "subagent",
        parentExternalSessionId: parent.externalSessionId,
        childExternalSessionId: owner.externalSessionId,
      };
      let pendingApprovals = parent.pendingApprovals;
      let pendingQuestions = parent.pendingQuestions;

      for (const approval of owner.pendingApprovals) {
        const key = `${parentKey}\u0000${ownerKey}\u0000${approval.requestId}`;
        if (mirroredApprovalKeys.has(key)) {
          continue;
        }
        mirroredApprovalKeys.add(key);
        pendingApprovals = copyRequestsOnce(pendingApprovals, copiedArrays);
        pendingApprovals.push({ ...approval, source, responseSession: ownerIdentity });
      }
      for (const question of owner.pendingQuestions) {
        const key = `${parentKey}\u0000${ownerKey}\u0000${question.requestId}`;
        if (mirroredQuestionKeys.has(key)) {
          continue;
        }
        mirroredQuestionKeys.add(key);
        pendingQuestions = copyRequestsOnce(pendingQuestions, copiedArrays);
        pendingQuestions.push({ ...question, source, responseSession: ownerIdentity });
      }
      if (
        pendingApprovals !== parent.pendingApprovals ||
        pendingQuestions !== parent.pendingQuestions
      ) {
        descendant = { ...parent, pendingApprovals, pendingQuestions };
        updates.set(parentKey, { current: update?.current ?? parent, next: descendant });
      } else {
        descendant = parent;
      }
    }
  }

  let rebuilt: Map<string, AgentSessionState> | undefined;
  for (const [key, { current, next }] of updates) {
    const pendingApprovals = reuseEqualRequests(current.pendingApprovals, next.pendingApprovals);
    const pendingQuestions = reuseEqualRequests(current.pendingQuestions, next.pendingQuestions);
    if (
      pendingApprovals === current.pendingApprovals &&
      pendingQuestions === current.pendingQuestions
    ) {
      continue;
    }
    rebuilt ??= new Map(collection);
    rebuilt.set(key, { ...current, pendingApprovals, pendingQuestions });
  }
  return rebuilt ?? collection;
};

const isTerminalSessionStatus = (status: AgentSessionState["status"]): boolean =>
  status === "stopped" || status === "error";

/**
 * True when a live snapshot reports the session as settled. A settling snapshot must not
 * overtake the transcript events the host published before it, or readers see a settled
 * session whose last turn still has no final assistant message.
 */
export const isSettlingLiveSessionSnapshot = (snapshot: AgentSessionLiveSnapshot): boolean =>
  agentSessionStatusFromActivity(snapshot.activity) === "idle";

/**
 * Reconcile an observed runtime status with the status already projected.
 *
 * Shared with the workspace rail activity projection so a tile badge and the
 * Agent Studio session cannot disagree about the same live session.
 */
export const projectObservedSessionActivity = (
  current: Pick<AgentSessionState, "status" | "pendingUserMessageStartedAt">,
  observedStatus: AgentSessionState["status"],
  preserveTerminal = true,
): Pick<AgentSessionState, "status" | "pendingUserMessageStartedAt"> => {
  if (preserveTerminal && observedStatus === "idle" && isTerminalSessionStatus(current.status)) {
    return { status: current.status, pendingUserMessageStartedAt: undefined };
  }
  if (observedStatus !== "idle") {
    return {
      status: observedStatus,
      pendingUserMessageStartedAt: current.pendingUserMessageStartedAt,
    };
  }
  if (current.status === "starting") {
    return current;
  }
  if (current.pendingUserMessageStartedAt !== undefined) {
    return { status: "running", pendingUserMessageStartedAt: current.pendingUserMessageStartedAt };
  }
  return { status: "idle", pendingUserMessageStartedAt: undefined };
};

type SessionSnapshotActivity = Pick<
  AgentSessionState,
  | "status"
  | "pendingUserMessageStartedAt"
  | "executionEpisodeId"
  | "runtimeStatusMessage"
  | "foregroundTurnActive"
  | "statusUnavailableReason"
  | "backgroundTasks"
  | "backgroundResultPending"
>;

export const projectSessionSnapshotActivity = (
  current: SessionSnapshotActivity,
  snapshot: Pick<
    AgentSessionLiveSnapshot,
    | "activity"
    | "executionEpisodeId"
    | "pendingApprovals"
    | "pendingQuestions"
    | "foregroundTurnActive"
    | "statusUnavailableReason"
    | "backgroundTasks"
    | "backgroundResultPending"
  >,
): SessionSnapshotActivity => {
  const isNewEpisode =
    snapshot.executionEpisodeId !== undefined &&
    snapshot.executionEpisodeId !== current.executionEpisodeId;
  const hasBlockingInput =
    snapshot.pendingApprovals.length > 0 ||
    snapshot.pendingQuestions.some((request) => request.blocking !== false);
  const activity = projectObservedSessionActivity(
    current,
    agentSessionStatusFromActivity(snapshot.activity),
    !isNewEpisode && !hasBlockingInput,
  );
  return {
    executionEpisodeId: snapshot.executionEpisodeId ?? current.executionEpisodeId,
    foregroundTurnActive: snapshot.foregroundTurnActive,
    statusUnavailableReason: snapshot.statusUnavailableReason ?? null,
    // An equal list keeps its identity, so the task bar does not render again.
    backgroundTasks: replaceEqualDeep(current.backgroundTasks, snapshot.backgroundTasks),
    backgroundResultPending: snapshot.backgroundResultPending,
    ...activity,
    runtimeStatusMessage: activity.status === "idle" ? null : current.runtimeStatusMessage,
  };
};

const settleAbsentSessionActivity = (
  current: Pick<AgentSessionState, "status" | "pendingUserMessageStartedAt">,
): Pick<AgentSessionState, "status" | "pendingUserMessageStartedAt"> => {
  if (
    current.pendingUserMessageStartedAt === undefined ||
    current.status === "starting" ||
    isTerminalSessionStatus(current.status)
  ) {
    return projectObservedSessionActivity(current, "idle");
  }
  return { status: "idle", pendingUserMessageStartedAt: undefined };
};

const toLiveSessionAssociation = (snapshot: AgentSessionLiveSnapshot): AgentSessionAssociation =>
  snapshot.repositoryScope ?? { kind: "unbound" };

const applyDirectSnapshot = (
  current: AgentSessionState,
  snapshot: AgentSessionLiveSnapshot,
): AgentSessionState => {
  const discoveredAssociation = toLiveSessionAssociation(snapshot);
  const transition = resolveAgentSessionAssociationTransition(
    current.sessionAssociation,
    discoveredAssociation,
  );
  if (transition.kind === "conflict") {
    throw new Error(
      `Cannot apply live snapshot for session '${current.externalSessionId}' because its registered ${describeAgentSessionScope(transition.previous)} does not match the incoming ${describeAgentSessionScope(transition.incoming)}.`,
    );
  }
  // The scopes of a bound session match here, so it keeps its association.
  const sessionAssociation =
    current.sessionAssociation.kind !== "unbound" || transition.association.kind === "unbound"
      ? current.sessionAssociation
      : transition.association;
  const selectedModel = current.selectedModel ?? snapshot.model ?? null;
  const currentContextUsage = current.contextUsage ?? null;
  const preserveLastMeasurement =
    snapshot.contextUsage === null && (current.status === "stopped" || current.status === "error");
  const contextUsage = preserveLastMeasurement
    ? currentContextUsage
    : replaceEqualDeep(currentContextUsage, snapshot.contextUsage);
  const activity = projectSessionSnapshotActivity(current, snapshot);
  const childApprovals = current.pendingApprovals.filter((request) => request.source !== undefined);
  const childQuestions = current.pendingQuestions.filter((request) => request.source !== undefined);
  const pendingApprovals = reuseEqualRequests(current.pendingApprovals, [
    ...snapshot.pendingApprovals,
    ...childApprovals,
  ]);
  const pendingQuestions = reuseEqualRequests(current.pendingQuestions, [
    ...snapshot.pendingQuestions,
    ...childQuestions,
  ]);

  const nextSession: AgentSessionState = {
    ...current,
    sessionAssociation,
    title: snapshot.title,
    selectedModel,
    runningTurnModel: replaceEqualDeep(current.runningTurnModel, snapshot.runningTurnModel),
    ...activity,
    livePresence: "present",
    liveParentExternalSessionId: snapshot.parentExternalSessionId,
    pendingApprovals,
    pendingQuestions,
    contextUsage,
    goal: replaceEqualDeep(current.goal, snapshot.goal),
    deniedActions:
      snapshot.deniedActions && snapshot.deniedActions.length > 0
        ? replaceEqualDeep(current.deniedActions, snapshot.deniedActions)
        : undefined,
    mcpNotices:
      snapshot.mcpNotices && snapshot.mcpNotices.length > 0
        ? replaceEqualDeep(current.mcpNotices, snapshot.mcpNotices)
        : undefined,
    composerPrediction: replaceEqualDeep(current.composerPrediction, snapshot.composerPrediction),
  };
  if (snapshot.model?.runtimeProfileId !== undefined) {
    nextSession.runtimeProfileId = snapshot.model.runtimeProfileId;
  }
  return nextSession;
};

export const createSessionFromLiveIdentity = (
  { ref, title, startedAt }: Pick<AgentSessionLiveSnapshot, "ref" | "title" | "startedAt">,
  sessionAssociation: AgentSessionAssociation,
): AgentSessionState => {
  return {
    ...toAgentSessionIdentity(ref),
    title,
    sessionAssociation,
    status: "idle",
    runtimeStatusMessage: null,
    startedAt,
    livePresence: "absent",
    historyLoadState: "not_requested",
    messages: createSessionMessagesState(ref.externalSessionId),
    contextUsage: null,
    pendingApprovals: [],
    pendingQuestions: [],
    selectedModel: null,
  };
};

export const createObservedSession = (
  snapshot: AgentSessionLiveSnapshot,
  association: AgentSessionAssociation = { kind: "unbound" },
): AgentSessionState =>
  applyDirectSnapshot(createSessionFromLiveIdentity(snapshot, association), snapshot);

export const closeProjectedBackgroundQuestions = (
  collection: AgentSessionCollection,
  identity: AgentSessionIdentity,
  requestIds: readonly string[],
): AgentSessionCollection => {
  const session = getAgentSession(collection, identity);
  if (!session || requestIds.length === 0) {
    return collection;
  }
  const closed = closeBackgroundQuestions(session, requestIds);
  return rebuildProjectedPendingInput(replaceAgentSession(collection, { ...session, ...closed }));
};

/** The live fields that a session loses when no live evidence covers them. */
const NO_LIVE_STATE = {
  runtimeStatusMessage: null,
  foregroundTurnActive: undefined,
  runningTurnModel: undefined,
  statusUnavailableReason: null,
  goal: undefined,
  deniedActions: undefined,
  mcpNotices: undefined,
  composerPrediction: undefined,
  backgroundTasks: undefined,
  backgroundResultPending: undefined,
  contextUsage: null,
} satisfies Partial<AgentSessionState>;

const settleRemovedDirectSession = (session: AgentSessionState): AgentSessionState => {
  const activity = settleAbsentSessionActivity(session);
  return {
    ...session,
    ...activity,
    ...NO_LIVE_STATE,
    livePresence: "absent",
    pendingApprovals: session.pendingApprovals.filter((request) => request.source !== undefined),
    pendingQuestions: session.pendingQuestions.filter((request) => request.source !== undefined),
  };
};

export const resetSessionLiveStateForSnapshot = (
  session: AgentSessionState,
  hasLiveSnapshot: boolean,
): AgentSessionState => {
  // The session store restores current policy feedback from the host snapshot.
  const messages = session.messages.items.filter(
    (message) =>
      message.meta?.kind !== "session_notice" || message.meta.reason !== "runtime_policy",
  );
  return {
    ...session,
    ...(hasLiveSnapshot
      ? projectObservedSessionActivity(session, "idle")
      : settleAbsentSessionActivity(session)),
    messages:
      messages.length === session.messages.items.length
        ? session.messages
        : createSessionMessagesState(
            session.externalSessionId,
            messages,
            session.messages.version + 1,
          ),
    ...NO_LIVE_STATE,
    livePresence: hasLiveSnapshot ? "present" : "absent",
    pendingApprovals: [],
    pendingQuestions: [],
  };
};

/**
 * Sessions that survive an authoritative snapshot without live evidence.
 *
 * Workflow-associated projections stay until the workflow-record overlay proves
 * their durable record disappeared against a loaded task; starting sessions are
 * protected while their launch is still in flight.
 */
const isRetainedWithoutLiveSnapshot = (session: AgentSessionState): boolean =>
  session.status === "starting" ||
  session.sideChatId !== undefined ||
  session.sessionAssociation.kind === "workflow";

export const buildAgentSessionLiveCollection = ({
  current,
  snapshots,
  runnerId,
}: {
  runnerId?: string;
  current: AgentSessionCollection;
  snapshots: readonly AgentSessionLiveSnapshot[];
}): AgentSessionCollection => {
  const liveSnapshots = new Map(
    snapshots.map((snapshot) => [agentSessionIdentityKey(snapshot.ref), snapshot]),
  );
  const collection = editAgentSessionCollection(current, (draft) => {
    for (const session of current.values()) {
      if (runnerId !== undefined && runnerId !== session.runnerId) continue;
      const liveSnapshot = liveSnapshots.get(agentSessionIdentityKey(session));
      if (!liveSnapshot && !isRetainedWithoutLiveSnapshot(session)) {
        draft.remove(session);
        continue;
      }
      // The activity before the snapshot shows whether the session worked when coverage ended.
      const settled = settleUnverifiedSessionHistory(session, liveSnapshot);
      draft.replace(resetSessionLiveStateForSnapshot(settled, liveSnapshot !== undefined));
    }
  });
  return rebuildProjectedPendingInput(placeLiveSnapshots(collection, snapshots));
};

/**
 * Applies kept live snapshots to the sessions that `current` adds to `previous`.
 *
 * A snapshot that arrives before the record of its session finds no session, so the commit
 * that adds the session applies it. A missing child follows a parent that the commit added, also
 * through a child that this pass places. A session that `current` already reports as live keeps
 * its state.
 */
export const applyLiveSnapshotsToAddedSessions = ({
  previous,
  current,
  snapshots,
}: {
  previous: AgentSessionCollection;
  current: AgentSessionCollection;
  snapshots: Iterable<AgentSessionLiveSnapshot>;
}): AgentSessionCollection => {
  const added: AgentSessionLiveSnapshot[] = [];
  let children: { snapshot: AgentSessionLiveSnapshot; parent: AgentSessionIdentity }[] = [];
  for (const snapshot of snapshots) {
    const identity = toAgentSessionIdentity(snapshot.ref);
    if (getAgentSession(previous, identity)) {
      continue;
    }
    const session = getAgentSession(current, identity);
    if (session) {
      if (session.livePresence !== "present") {
        added.push(snapshot);
      }
      continue;
    }
    if (snapshot.parentExternalSessionId !== undefined) {
      children.push({
        snapshot,
        parent: { ...identity, externalSessionId: snapshot.parentExternalSessionId },
      });
    }
  }
  const placedChildKeys = new Set<string>();
  const isAddedParent = (parent: AgentSessionIdentity): boolean =>
    placedChildKeys.has(agentSessionIdentityKey(parent)) ||
    (getAgentSession(current, parent) !== null && getAgentSession(previous, parent) === null);
  while (children.length > 0) {
    const waiting: typeof children = [];
    for (const child of children) {
      if (isAddedParent(child.parent)) {
        added.push(child.snapshot);
        placedChildKeys.add(agentSessionIdentityKey(toAgentSessionIdentity(child.snapshot.ref)));
      } else {
        waiting.push(child);
      }
    }
    if (waiting.length === children.length) {
      break;
    }
    children = waiting;
  }
  if (added.length === 0) {
    return current;
  }
  const collection = placeLiveSnapshots(current, added);
  return collection === current ? current : rebuildProjectedPendingInput(collection);
};

const placeLiveSnapshots = (
  current: AgentSessionCollection,
  snapshots: readonly AgentSessionLiveSnapshot[],
): AgentSessionCollection =>
  editAgentSessionCollection(current, (draft) => {
    let remaining = snapshots;
    while (remaining.length > 0) {
      const deferred: AgentSessionLiveSnapshot[] = [];
      let applied = 0;
      for (const snapshot of remaining) {
        const session = draft.get(toAgentSessionIdentity(snapshot.ref));
        if (session) {
          draft.replace(applyDirectSnapshot(session, snapshot));
          applied += 1;
          continue;
        }
        const parent = snapshot.parentExternalSessionId
          ? draft.get({
              ...toAgentSessionIdentity(snapshot.ref),
              externalSessionId: snapshot.parentExternalSessionId,
            })
          : null;
        if (parent || snapshot.repositoryScope?.kind === "repository") {
          draft.replace(createObservedSession(snapshot));
          applied += 1;
          continue;
        }
        deferred.push(snapshot);
      }
      if (applied === 0) {
        break;
      }
      remaining = deferred;
    }
  });

export const applyAgentSessionLiveDelta = ({
  current,
  envelope,
}: {
  current: AgentSessionCollection;
  envelope: LiveProjectionEnvelope;
}): AgentSessionCollection => {
  if (envelope.type === "transcript_event") {
    if (envelope.provenance === "baseline") return current;
    const identity = toAgentSessionIdentity(envelope.event.sessionRef);
    const session = getAgentSession(current, identity);
    if (!session) return current;
    const next = projectSessionTranscriptActivity(session, envelope.event);
    const projected = next === session ? current : replaceAgentSession(current, next);
    if (envelope.event.type === "user_message") {
      return closeProjectedBackgroundQuestions(
        projected,
        identity,
        envelope.event.resolvedQuestionRequestIds ?? [],
      );
    }
    return next === session ? current : rebuildProjectedPendingInput(projected);
  }
  if (envelope.type === "session_upsert") {
    const collection = placeLiveSnapshots(current, [envelope.session]);
    return collection === current ? current : rebuildProjectedPendingInput(collection);
  }

  let collection = current;
  const directSession = getAgentSession(collection, toAgentSessionIdentity(envelope.ref));
  if (directSession) {
    collection = replaceAgentSession(collection, settleRemovedDirectSession(directSession));
  }
  return rebuildProjectedPendingInput(collection);
};

const reuseEqualRequests = <T>(current: T[], next: T[]): T[] =>
  replaceEqualDeep(current, next) === current ? current : next;

const readDirectInput = (collection: AgentSessionCollection): DirectInput => {
  const directOwners: AgentSessionState[] = [];
  const updates = new Map<string, InputUpdate>();
  for (const session of collection.values()) {
    const pendingApprovals = directRequests(session.pendingApprovals);
    const pendingQuestions = directRequests(session.pendingQuestions);
    const owner =
      pendingApprovals === session.pendingApprovals && pendingQuestions === session.pendingQuestions
        ? session
        : { ...session, pendingApprovals, pendingQuestions };
    directOwners.push(owner);
    if (owner !== session) {
      updates.set(agentSessionIdentityKey(session), { current: session, next: owner });
    }
  }
  return { directOwners, updates };
};

const copyRequestsOnce = <T>(requests: T[], copiedArrays: WeakSet<unknown[]>): T[] => {
  if (copiedArrays.has(requests)) {
    return requests;
  }
  const copy = [...requests];
  copiedArrays.add(copy);
  return copy;
};

const directRequests = <T extends { source?: AgentPendingInputSource }>(requests: T[]): T[] => {
  if (!requests.some((request) => request.source !== undefined)) {
    return requests;
  }
  return requests.filter((request) => request.source === undefined);
};
