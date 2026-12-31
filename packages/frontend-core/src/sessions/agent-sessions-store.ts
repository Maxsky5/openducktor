import {
  applyLiveSnapshotsToAddedSessions,
  projectSessionSnapshotActivity,
} from "./agent-orchestrator/session-read-model/agent-session-live-projection";
import type {
  AgentSessionLiveEnvelope,
  AgentSessionLiveSnapshot,
  AgentSessionLiveRef,
  AgentMessageQueueSnapshot,
  SessionOperationObservation,
  UsageLimitAutoResume,
  WorkspaceRef,
} from "@openducktor/contracts";
import { agentSessionRefKey } from "@openducktor/core";
import { replaceEqualDeep } from "@tanstack/react-query";
import { agentSessionIdentityKey, handoffLinkIdentities } from "../lib/agent-session-identity";
import { createListeners } from "../lib/listeners";
import {
  type AgentSessionCollection,
  type AgentSessionCollectionUpdater,
  areAgentSessionStatesEquivalent,
  emptyAgentSessionCollection,
  getAgentSession,
  listAgentSessions,
  removeAgentSession,
  replaceAgentSession,
  replaceAgentSessionByIdentity,
} from "./agent-session-collection";
import {
  type AgentActivitySessionsSnapshot,
  createAgentActivitySnapshot,
  createEmptyAgentActivitySnapshot,
  hasSameActivitySnapshotFields,
} from "./agent-session-snapshots";
import {
  type AgentSessionVisiblePendingInput,
  areSameVisiblePendingInput,
  getAgentSessionVisiblePendingInput,
  hasSamePendingInputFields,
} from "./agent-session-visible-pending-input";
import type {
  AgentChatMessage,
  AgentSessionIdentity,
  AgentSessionState,
} from "../types/agent-orchestrator";
import {
  getSessionMessagesNoticeFlags,
  hasUnconfirmedSend,
  markSentUserMessage,
  removeSessionMessageById,
  settleSentUserMessage,
  upsertSessionMessage,
  upsertSessionMessageByTimestamp,
} from "./agent-orchestrator/support/messages";
import {
  buildSessionErrorNoticeMessage,
  buildSessionPolicyNoticeMessage,
} from "./agent-orchestrator/support/session-notice-messages";
import {
  markSessionHistoryStale,
  markSessionHistoryUnverified,
} from "./agent-orchestrator/history/session-history-freshness";
import type { SessionHistoryFreshnessTracker } from "../queries/agent-session-history-freshness-tracker";
import { projectHandoffMembers } from "./agent-orchestrator/session-read-model/project-handoff-members";

export {
  type AgentActivitySessionsSnapshot,
  type AgentSessionSummary,
  toAgentSessionSummary,
} from "./agent-session-snapshots";

type LiveSessionStateEnvelope = Extract<
  AgentSessionLiveEnvelope,
  {
    type:
      | "snapshot"
      | "session_upsert"
      | "session_removed"
      | "session_operation_updated"
      | "submission_acknowledged"
      | "usage_limit_auto_resume_updated"
      | "message_queue_updated";
  }
>;
type LiveNotice = NonNullable<AgentSessionLiveSnapshot["policyNotice"]>;
type SubmissionReceipt = {
  outcome: "accepted" | "queued";
  fromSnapshot: boolean;
};
type AgentSessionCollectionCommit<Result> = (current: AgentSessionCollection) => {
  collection: AgentSessionCollection;
  result: Result;
};
type AgentSessionSource = {
  session: AgentSessionState;
  lifetime: symbol;
};

export type AgentSessionsStore = {
  getWorkspaceStore: (workspaceId: string) => AgentSessionsStore | null;
  getSessionSource: (identity: AgentSessionIdentity) => AgentSessionSource | null;
  subscribe: (listener: () => void) => () => void;
  /** What the host reported for a send of this client, also when the reply of the send was lost. */
  getSubmissionOutcome: (
    identity: AgentSessionIdentity,
    submissionId: string,
  ) => SubmissionReceipt["outcome"] | null;
  /** Subscribes to updates across all open workspaces when backed by a multi-workspace view. */
  subscribeAll?: (listener: () => void) => () => void;
  getActivitySnapshot: () => AgentActivitySessionsSnapshot;
  listSessionSnapshots: () => AgentSessionState[];
  getSessionSnapshot: (identity: AgentSessionIdentity | null) => AgentSessionState | null;
  getHandoffOperation: (identity: AgentSessionIdentity) => SessionOperationObservation | undefined;
  getHandoffBaseline: (runnerId: string) => symbol | null;
  getHandoffHostEpoch: () => string | null;
  getVisiblePendingInputSnapshot: (
    identity: AgentSessionIdentity | null,
  ) => AgentSessionVisiblePendingInput;
  commitSessionCollection: <Result>(commit: AgentSessionCollectionCommit<Result>) => Result;
  applyLiveSessionEnvelope: (envelope: LiveSessionStateEnvelope) => void;
  recordHistoryEnvelope: (envelope: AgentSessionLiveEnvelope) => void;
  setSessionCollection: (updater: AgentSessionCollectionUpdater) => void;
  replaceSession: (session: AgentSessionState) => void;
  removeSession: (identity: AgentSessionIdentity) => void;
  updateSession: (
    identity: AgentSessionIdentity,
    updater: (current: AgentSessionState) => AgentSessionState,
  ) => AgentSessionState | null;
  /** The tasks that own workflow sessions in a workspace collection. */
  listSessionTaskIds: (scope: WorkspaceRef) => string[];
  removeTaskSessions: (scope: WorkspaceRef, taskIds: string[]) => void;
};

const hasAddedCollectionKey = (
  previous: AgentSessionCollection,
  next: AgentSessionCollection,
): boolean => {
  if (next.size > previous.size) return true;
  for (const key of next.keys()) {
    if (!previous.has(key)) return true;
  }
  return false;
};

export const createAgentSessionsStore = (
  workspaceId: string | null = null,
  historyFreshness?: SessionHistoryFreshnessTracker,
): AgentSessionsStore => {
  // Message revisions can repeat when a workspace creates a new collection.
  const lifetime = Symbol();
  const historyProgress = historyFreshness?.createHistoryProgressTracker();
  let sessionCollection: AgentSessionCollection = emptyAgentSessionCollection();
  let activitySnapshot = createEmptyAgentActivitySnapshot(workspaceId);
  // One entry for each identity, so views of different sessions keep stable snapshots.
  type VisiblePendingInputSnapshots = {
    collection: AgentSessionCollection;
    byIdentityKey: Map<string | null, AgentSessionVisiblePendingInput>;
  };
  let visiblePendingInputSnapshots: VisiblePendingInputSnapshots | null = null;
  let previousVisiblePendingInputByIdentityKey: Map<
    string | null,
    AgentSessionVisiblePendingInput
  > | null = null;
  const listeners = createListeners();
  // Keep the current notices of each live identity, including roots not registered yet. History
  // reloads replace messages, so each commit puts the notices back.
  const policyNotices = new Map<string, AgentChatMessage>();
  const launchFailures = new Map<string, AgentChatMessage>();
  const approvalFailures = new Map<string, AgentChatMessage>();
  const operations = new Map<string, Map<string, SessionOperationObservation>>();
  const pendingHandoffMembers = new Set<string>();
  const handoffBaselines = new Map<string, symbol>();
  let handoffHostEpoch: string | null = null;
  let handoffChanged = false;
  const operationFailures = new Map<string, Map<string, AgentChatMessage>>();
  const autoResumes = new Map<string, UsageLimitAutoResume>();
  const observedActivity = new Map<string, AgentSessionLiveSnapshot>();
  const acknowledged = new Map<string, Map<string, SubmissionReceipt>>();
  const noticeUpdates = new Set<string>();
  // The message ID of each accepted send since the last commit, or null for one in the queue. The
  // commit settles the rows that this client showed for these sends.
  const reportedSends = new Map<string, Map<string, string | null>>();

  const needsNoticeProjection = (key: string, session: AgentSessionState) =>
    sessionCollection.get(key) !== session || noticeUpdates.has(key);

  const projectNotices = (
    collection: AgentSessionCollection,
    notices: Map<string, AgentChatMessage>,
    upsert: typeof upsertSessionMessage,
  ): AgentSessionCollection => {
    let next = collection;
    for (const [key, notice] of notices) {
      const session = next.get(key);
      if (!session || !needsNoticeProjection(key, session)) continue;
      const messages = upsert(session, notice);
      if (messages !== session.messages) {
        next = replaceAgentSession(next, { ...session, messages });
      }
    }
    return next;
  };
  const projectLiveNotices = (collection: AgentSessionCollection): AgentSessionCollection => {
    // A launch failure can come before later runtime history, so it keeps its time order.
    let projected =
      policyNotices.size > 0
        ? projectNotices(collection, policyNotices, upsertSessionMessage)
        : collection;
    if (launchFailures.size > 0) {
      projected = projectNotices(projected, launchFailures, upsertSessionMessageByTimestamp);
    }
    if (approvalFailures.size > 0) {
      projected = projectNotices(projected, approvalFailures, upsertSessionMessageByTimestamp);
    }
    for (const [key, session] of projected) {
      if (!needsNoticeProjection(key, session)) continue;
      const operationsForSession = operations.get(key);
      const hasOperations = operationsForSession !== undefined && operationsForSession.size > 0;
      const hostOperations =
        !hasOperations &&
        (session.hostOperations === undefined || session.hostOperations.length === 0)
          ? (session.hostOperations ?? [])
          : replaceEqualDeep(session.hostOperations ?? [], [
              ...(operationsForSession?.values() ?? []),
            ]);
      const settledRefusals =
        hostOperations.length === 0
          ? []
          : hostOperations.filter(
              (operation) =>
                !operation.pending &&
                operation.kind === "submission" &&
                (operation.nativeOutcome === "not_issued" || operation.nativeOutcome === "refused"),
            );
      const retainedFailures = operationFailures.get(key);
      const receipts =
        workspaceId === null || acknowledged.size === 0
          ? undefined
          : acknowledged.get(agentSessionRefKey({ ...session, workspaceId }));
      let next = session;
      for (const [submissionId, messageId] of reportedSends.get(key) ?? []) {
        const messages = settleSentUserMessage(next, submissionId, messageId);
        if (messages !== next.messages) next = { ...next, messages };
      }
      const messageFlags = getSessionMessagesNoticeFlags(session.messages);
      // A refusal stays known, so without an unconfirmed row no commit reads the transcript for it.
      for (const { submissionId } of messageFlags.hasUnconfirmedSend ? settledRefusals : []) {
        if (submissionId === undefined) continue;
        const messages = markSentUserMessage(next, submissionId, "refused");
        if (messages !== next.messages) next = { ...next, messages };
      }
      if (
        messageFlags.hasHostOperation ||
        (messageFlags.hasUnresolvedSessionError &&
          ((receipts !== undefined && receipts.size > 0) || settledRefusals.length > 0))
      ) {
        for (const message of session.messages.items) {
          if (message.id.startsWith("host-operation:") && !retainedFailures?.has(message.id))
            next = { ...next, messages: removeSessionMessageById(next, message.id) };
          const unresolvedSubmissionId =
            message.meta?.kind === "session_notice" && message.meta.reason === "session_error"
              ? message.meta.unresolvedSubmissionId
              : undefined;
          if (
            unresolvedSubmissionId &&
            (receipts?.has(unresolvedSubmissionId) ||
              settledRefusals.some(
                (operation) => operation.submissionId === unresolvedSubmissionId,
              ))
          )
            next = { ...next, messages: removeSessionMessageById(next, message.id) };
        }
      }
      if (
        hostOperations !== session.hostOperations &&
        (hostOperations.length > 0 || session.hostOperations !== undefined)
      )
        next = { ...next, hostOperations };
      const autoResume = autoResumes.size > 0 ? autoResumes.get(key) : undefined;
      const usageLimitAutoResume = autoResume
        ? replaceEqualDeep(session.usageLimitAutoResume, autoResume)
        : undefined;
      if (usageLimitAutoResume !== session.usageLimitAutoResume)
        next = { ...next, usageLimitAutoResume };
      if (session.pendingSubmissionId) {
        const settledRefusal = settledRefusals.some(
          (operation) => operation.submissionId === session.pendingSubmissionId,
        );
        if (receipts?.has(session.pendingSubmissionId) || settledRefusal) {
          next = {
            ...next,
            pendingSubmissionId: undefined,
            pendingUserMessageStartedAt: undefined,
          };
          const activity = observedActivity.get(key);
          const receipt = receipts?.get(session.pendingSubmissionId);
          if (
            (settledRefusal || receipt?.outcome === "queued" || receipt?.fromSnapshot) &&
            activity
          )
            next = { ...next, ...projectSessionSnapshotActivity(next, activity) };
        }
      }
      if (retainedFailures && retainedFailures.size > 0) {
        for (const notice of retainedFailures.values())
          next = { ...next, messages: upsertSessionMessageByTimestamp(next, notice) };
      }
      if (next !== session) projected = replaceAgentSession(projected, next);
    }
    return projected;
  };

  const retainNotice = (
    notices: Map<string, AgentChatMessage>,
    key: string,
    notice: LiveNotice | undefined,
    build: (timestamp: string, message: string, id: string) => AgentChatMessage,
  ): void => {
    if (!notice) {
      notices.delete(key);
      return;
    }
    const current = notices.get(key);
    if (
      current?.id !== notice.messageId ||
      current.content !== notice.message ||
      current.timestamp !== notice.timestamp
    ) {
      notices.set(key, build(notice.timestamp, notice.message, notice.messageId));
    }
  };
  const retainLiveNotices = (snapshot: AgentSessionLiveSnapshot): void => {
    const key = agentSessionIdentityKey(snapshot.ref);
    noticeUpdates.add(key);
    observedActivity.set(key, snapshot);
    retainNotice(policyNotices, key, snapshot.policyNotice, (timestamp, message, id) =>
      buildSessionPolicyNoticeMessage(timestamp, message, id, snapshot.ref.runtimeKind),
    );
    retainNotice(launchFailures, key, snapshot.launchFailure, buildSessionErrorNoticeMessage);
    retainNotice(
      approvalFailures,
      key,
      snapshot.approvalPolicyFailure,
      buildSessionErrorNoticeMessage,
    );
  };
  const retainOperation = (observation: SessionOperationObservation, fromSnapshot = false) => {
    const key = agentSessionIdentityKey(observation.ref);
    noticeUpdates.add(key);
    const submission =
      observation.kind === "handoff" ? "current" : (observation.submissionId ?? "current");
    const id = `host-operation:${observation.kind}:${submission}`;
    const current = operations.get(key) ?? new Map<string, SessionOperationObservation>();
    if (observation.kind === "handoff") handoffChanged = true;
    if (
      observation.kind === "handoff" ||
      observation.pending ||
      observation.failure ||
      observation.nativeOutcome === "uncertain"
    )
      current.set(id, observation);
    else current.delete(id);
    operations.set(key, current);
    const notices = operationFailures.get(key) ?? new Map<string, AgentChatMessage>();
    // A snapshot retains refused sends for reconciliation, but has no time for the original
    // failure. Only report a refusal on reconnect if this client still shows that send.
    const session = sessionCollection.get(key);
    const pastRefusal =
      fromSnapshot &&
      observation.kind === "submission" &&
      !observation.pending &&
      observation.nativeOutcome === "refused" &&
      observation.failure?.stage === "submission" &&
      observation.submissionId !== undefined &&
      observation.submissionId !== session?.pendingSubmissionId &&
      !(session && hasUnconfirmedSend(session, observation.submissionId));
    if (observation.failure && observation.kind !== "handoff" && !pastRefusal)
      notices.set(
        id,
        buildSessionErrorNoticeMessage(
          notices.get(id)?.timestamp ?? new Date().toISOString(),
          `${observation.failure.message} ${observation.failure.nextAction}`,
          id,
        ),
      );
    else notices.delete(id);
    operationFailures.set(key, notices);
  };
  const reportSend = (key: string, submissionId: string, messageId: string | null): void => {
    const sends = reportedSends.get(key) ?? new Map<string, string | null>();
    reportedSends.set(key, sends.set(submissionId, messageId));
  };
  const retainAcknowledgement = (
    ref: AgentSessionLiveRef,
    submissionId: string,
    outcome: "accepted" | "queued",
    fromSnapshot = false,
  ) => {
    if (ref.workspaceId !== workspaceId) return;
    const sessionKey = agentSessionIdentityKey(ref);
    noticeUpdates.add(sessionKey);
    const key = agentSessionRefKey(ref);
    const receipts = acknowledged.get(key) ?? new Map<string, SubmissionReceipt>();
    if (
      receipts.get(submissionId)?.outcome !== "accepted" ||
      (outcome === "accepted" && fromSnapshot)
    )
      receipts.set(submissionId, { outcome, fromSnapshot });
    acknowledged.set(key, receipts);
  };
  const retainAccepted = (
    acknowledgement: Extract<
      LiveSessionStateEnvelope,
      { type: "submission_acknowledged" }
    >["acknowledgement"],
    fromSnapshot = false,
  ) => {
    const { ref, submissionId } = acknowledgement;
    if (ref.workspaceId !== workspaceId) return;
    if (acknowledgement.kind === "message")
      reportSend(agentSessionIdentityKey(ref), submissionId, acknowledgement.messageId);
    retainAcknowledgement(ref, submissionId, "accepted", fromSnapshot);
  };
  const retainQueueAcknowledgements = (queue: AgentMessageQueueSnapshot) => {
    if (queue.target.workspaceId !== workspaceId) return;
    const key = agentSessionIdentityKey(queue.target);
    if (queue.entries.length > 0) noticeUpdates.add(key);
    for (const { state, submissionId } of queue.entries) {
      // The queue shows the message, so the transcript does not.
      reportSend(key, submissionId, null);
      if (state === "queued" || state === "editing")
        retainAcknowledgement(queue.target, submissionId, "queued");
    }
  };
  const clearLiveNotices = (key: string): void => {
    observedActivity.delete(key);
    policyNotices.delete(key);
    launchFailures.delete(key);
    approvalFailures.delete(key);
  };

  const commitSessionCollection = <Result>(
    commit: AgentSessionCollectionCommit<Result>,
  ): Result => {
    const { collection: projected, result } = commit(sessionCollection);
    const collection =
      operations.size === 0 && pendingHandoffMembers.size === 0
        ? projected
        : projectHandoffMembers(
            projected,
            pendingHandoffMembers,
            operations.values(),
            observedActivity,
          );
    if (collection === sessionCollection && noticeUpdates.size === 0 && !handoffChanged) {
      return result;
    }
    // A snapshot can come before the record of its session, so a commit that adds the session
    // applies the kept snapshot.
    const withLiveState =
      collection === sessionCollection ||
      observedActivity.size === 0 ||
      !hasAddedCollectionKey(sessionCollection, collection)
        ? collection
        : applyLiveSnapshotsToAddedSessions({
            previous: sessionCollection,
            current: collection,
            snapshots: observedActivity.values(),
          });
    const nextCollection = projectLiveNotices(withLiveState);
    noticeUpdates.clear();
    reportedSends.clear();
    const notifyHandoff = handoffChanged;
    handoffChanged = false;
    let changed = false;
    let activityChanged = notifyHandoff;
    let pendingInputChanged = false;
    if (sessionCollection !== nextCollection) {
      if (sessionCollection.size !== nextCollection.size) {
        changed = true;
        activityChanged = true;
        pendingInputChanged = true;
      } else {
        for (const [key, currentSession] of sessionCollection) {
          const nextSession = nextCollection.get(key);
          if (!nextSession) {
            changed = true;
            activityChanged = true;
            pendingInputChanged = true;
            break;
          }
          if (currentSession === nextSession) continue;
          if (!areAgentSessionStatesEquivalent(currentSession, nextSession)) {
            changed = true;
            if (!activityChanged && !hasSameActivitySnapshotFields(currentSession, nextSession)) {
              activityChanged = true;
            }
            if (!pendingInputChanged && !hasSamePendingInputFields(currentSession, nextSession)) {
              pendingInputChanged = true;
            }
          }
        }
      }
    }
    if (!changed && !notifyHandoff) return result;
    if (changed) {
      sessionCollection = nextCollection;
      if (visiblePendingInputSnapshots) {
        if (!pendingInputChanged) {
          visiblePendingInputSnapshots.collection = sessionCollection;
        } else {
          previousVisiblePendingInputByIdentityKey = visiblePendingInputSnapshots.byIdentityKey;
          visiblePendingInputSnapshots = null;
        }
      }
    }
    if (activityChanged) {
      activitySnapshot = createAgentActivitySnapshot({
        collection: sessionCollection,
        previous: activitySnapshot,
        workspaceId,
        pendingHandoffMembers,
      });
    }
    listeners.notify();
    return result;
  };

  const setSessionCollection = (updater: AgentSessionCollectionUpdater): void => {
    commitSessionCollection((current) => ({
      collection: updater(current),
      result: undefined,
    }));
  };

  const store: AgentSessionsStore = {
    getWorkspaceStore: (id) => (id === workspaceId ? store : null),
    getHandoffBaseline: (runnerId) => handoffBaselines.get(runnerId) ?? null,
    getHandoffHostEpoch: () => handoffHostEpoch,
    getHandoffOperation: (identity) => {
      const identityKey = agentSessionIdentityKey(identity);
      const entries = operations.get(identityKey);
      let latest: SessionOperationObservation | undefined;
      for (const operation of entries?.values() ?? []) {
        if (operation.kind === "handoff") latest = operation;
      }
      if (latest) return latest;
      for (const entries of operations.values()) {
        for (const operation of entries.values()) {
          const link = operation.handoff?.acceptedLink;
          if (
            link &&
            (!operation.handoff?.committed || operation.failure) &&
            agentSessionIdentityKey(handoffLinkIdentities(link).to) === identityKey
          )
            return operation;
        }
      }
    },
    getSessionSource: (identity) => {
      const session = getAgentSession(sessionCollection, identity);
      return session ? { session, lifetime } : null;
    },
    listSessionTaskIds: (scope) => {
      if (scope.workspaceId !== workspaceId) return [];
      const taskIds = new Set<string>();
      for (const session of listAgentSessions(sessionCollection)) {
        const association = session.sessionAssociation;
        if (association.kind === "workflow" && association.workspaceId === scope.workspaceId)
          taskIds.add(association.taskId);
      }
      return [...taskIds];
    },
    removeTaskSessions: (scope, taskIds) => {
      if (scope.workspaceId !== workspaceId || taskIds.length === 0) return;
      setSessionCollection((current) => withoutTasks(current, scope.workspaceId, new Set(taskIds)));
    },
    getSubmissionOutcome: (identity, submissionId) =>
      (workspaceId !== null &&
        acknowledged.get(agentSessionRefKey({ ...identity, workspaceId }))?.get(submissionId)
          ?.outcome) ||
      null,
    subscribe: listeners.subscribe,
    getActivitySnapshot: () => activitySnapshot,
    listSessionSnapshots: () => listAgentSessions(sessionCollection),
    getSessionSnapshot: (identity) => getAgentSession(sessionCollection, identity),
    getVisiblePendingInputSnapshot: (identity) => {
      if (visiblePendingInputSnapshots?.collection !== sessionCollection) {
        visiblePendingInputSnapshots = { collection: sessionCollection, byIdentityKey: new Map() };
      }
      const identityKey = identity ? agentSessionIdentityKey(identity) : null;
      const cached = visiblePendingInputSnapshots.byIdentityKey.get(identityKey);
      if (cached) return cached;
      const computed = getAgentSessionVisiblePendingInput(sessionCollection, identity);
      const previous = previousVisiblePendingInputByIdentityKey?.get(identityKey);
      const snapshot =
        previous && areSameVisiblePendingInput(previous, computed) ? previous : computed;
      visiblePendingInputSnapshots.byIdentityKey.set(identityKey, snapshot);
      return snapshot;
    },
    commitSessionCollection,
    recordHistoryEnvelope: (envelope) => historyProgress?.recordEvent(envelope),
    applyLiveSessionEnvelope: (envelope) => {
      switch (envelope.type) {
        case "snapshot": {
          if (envelope.workspaceId !== workspaceId) return;
          if (envelope.isConnectionSnapshot && historyFreshness) {
            setSessionCollection((current) => {
              let collection = current;
              for (const session of listAgentSessions(current)) {
                if (session.runnerId !== envelope.runnerId) continue;
                const read = historyProgress?.getVersion(session) ?? null;
                if (
                  !envelope.historyReplayGap &&
                  historyFreshness.isCurrent(envelope.workspaceId, session, read)
                ) {
                  continue;
                }
                // In the same stream epoch, the stream recorded a change that the transcript
                // misses. After a gap, no record exists, so the snapshot settles the transcript.
                const latest = historyFreshness.getVersion(envelope.workspaceId, session);
                const missed =
                  !envelope.historyReplayGap &&
                  read !== null &&
                  latest !== null &&
                  read.epoch === latest.epoch;
                collection = replaceAgentSession(
                  collection,
                  missed ? markSessionHistoryStale(session) : markSessionHistoryUnverified(session),
                );
              }
              return collection;
            });
          }
          for (const [key, session] of sessionCollection) {
            if (session.runnerId === envelope.runnerId) noticeUpdates.add(key);
          }
          for (const [key, item] of observedActivity) {
            if (item.ref.runnerId === envelope.runnerId) clearLiveNotices(key);
          }
          for (const [key, items] of operations) {
            if (items.values().next().value?.ref.runnerId === envelope.runnerId) {
              operations.delete(key);
              operationFailures.delete(key);
            }
          }
          for (const [key, item] of autoResumes)
            if (item.ref.runnerId === envelope.runnerId) autoResumes.delete(key);
          if (envelope.isConnectionSnapshot) {
            handoffBaselines.set(envelope.runnerId, Symbol());
            handoffHostEpoch = envelope.hostEpoch ?? handoffHostEpoch;
            handoffChanged = true;
          }
          for (const autoResume of envelope.usageLimitAutoResumes ?? []) {
            noticeUpdates.add(agentSessionIdentityKey(autoResume.ref));
            autoResumes.set(agentSessionIdentityKey(autoResume.ref), autoResume);
          }
          // Snapshot absence cannot undo a known admission, including a removed queue entry.
          for (const snapshot of envelope.sessions) retainLiveNotices(snapshot);
          for (const observation of envelope.sessionOperations ?? [])
            retainOperation(observation, true);
          for (const acknowledgement of envelope.submissionAcknowledgements ?? []) {
            retainAccepted(acknowledgement, true);
          }
          for (const queue of envelope.messageQueues) retainQueueAcknowledgements(queue);
          return;
        }
        case "session_operation_updated":
          if (envelope.observation.ref.workspaceId === workspaceId)
            retainOperation(envelope.observation);
          return;
        case "usage_limit_auto_resume_updated": {
          if (envelope.ref.workspaceId !== workspaceId) return;
          const key = agentSessionIdentityKey(envelope.ref);
          noticeUpdates.add(key);
          if (envelope.autoResume) autoResumes.set(key, envelope.autoResume);
          else autoResumes.delete(key);
          return;
        }
        case "submission_acknowledged": {
          retainAccepted(envelope.acknowledgement);
          return;
        }
        case "message_queue_updated":
          retainQueueAcknowledgements(envelope.queue);
          return;
        case "session_upsert":
          if (envelope.session.ref.workspaceId !== workspaceId) return;
          retainLiveNotices(envelope.session);
          return;
        case "session_removed":
          if (envelope.ref.workspaceId !== workspaceId) return;
          noticeUpdates.add(agentSessionIdentityKey(envelope.ref));
          clearLiveNotices(agentSessionIdentityKey(envelope.ref));
      }
    },
    setSessionCollection,
    replaceSession: (session) => {
      setSessionCollection((current) => replaceAgentSession(current, session));
    },
    removeSession: (identity) => {
      setSessionCollection((current) => removeAgentSession(current, identity));
    },
    updateSession: (identity, updater) => {
      const current = getAgentSession(sessionCollection, identity);
      if (!current) {
        return null;
      }

      const nextSession = updater(current);
      if (areAgentSessionStatesEquivalent(current, nextSession)) {
        return null;
      }

      if (
        workspaceId &&
        nextSession.historyLoadState !== current.historyLoadState &&
        (nextSession.historyLoadState === "loading" ||
          nextSession.historyLoadState === "refreshing")
      ) {
        // Pin the full read's starting position, never the rail's position at departure.
        historyProgress?.captureReadVersion(workspaceId, nextSession);
      }

      setSessionCollection((current) =>
        replaceAgentSessionByIdentity(current, identity, nextSession),
      );
      return getAgentSession(sessionCollection, nextSession);
    },
  };
  return store;
};

function withoutTasks(
  collection: AgentSessionCollection,
  workspaceId: string,
  taskIds: Set<string>,
): AgentSessionCollection {
  let next = collection;
  for (const session of listAgentSessions(collection)) {
    if (
      session.sessionAssociation.kind === "workflow" &&
      session.sessionAssociation.workspaceId === workspaceId &&
      taskIds.has(session.sessionAssociation.taskId)
    )
      next = removeAgentSession(next, session);
  }
  return next;
}
