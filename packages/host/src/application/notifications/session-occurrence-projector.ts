import type {
  AgentSessionLiveEnvelope,
  AgentSessionLiveSnapshot,
  AgentSessionTranscriptEvent,
  AgentSessionScope,
} from "@openducktor/contracts";
import { agentSessionRefKey, normalizeSessionErrorMessage } from "@openducktor/core";
import type { SubagentWork } from "../subagents/subagent-work";
import { pendingInputIdentity, pendingRequestsByIdentity } from "./pending-input-identity";
import {
  projectPendingInput,
  sessionOccurrence,
  sessionTarget,
  toNotificationStatus,
  type SessionNotificationOccurrence,
} from "./session-notification-builder";
import { createLaunchFailureNotices } from "./launch-failure-notices";
import {
  clearDeferred,
  createProjection,
  isExpectedUserStop,
  requireEpisodeId,
  type Projection,
} from "./session-notification-projection";

type CreateSessionOccurrenceProjectorOptions = {
  resolveAssociation(ref: AgentSessionLiveSnapshot["ref"]): AgentSessionScope | null;
};

/**
 * Keep live requests until their session has an owner. Baselines seed state without
 * new alerts, and execution episode IDs prevent repeated idle and error alerts. The projector
 * emits undecorated notifications: the observer adds the workspace name and the task title.
 */
export const createSessionOccurrenceProjector = ({
  resolveAssociation,
}: CreateSessionOccurrenceProjectorOptions) => {
  const projectLaunchFailure = createLaunchFailureNotices();
  const sessions = new Map<string, Projection>();
  /** The subagents that OpenDucktor started. Their parent reads the result, not the user. */
  const subagents = new Set<string>();
  const parentsAwaitingResults = new Set<string>();

  const observeUnownedInputs = (projection: Projection, live: boolean): void => {
    const { snapshot } = projection;
    if (snapshot.parentExternalSessionId !== undefined) {
      projection.unownedInputs = null;
      return;
    }
    const previous = projection.unownedInputs;
    const approvals = new Set(snapshot.pendingApprovals.map(pendingInputIdentity));
    const questions = new Set(snapshot.pendingQuestions.map(pendingInputIdentity));
    projection.unownedInputs = {
      approvals,
      questions,
      liveApprovals: new Set(
        [...approvals].filter(
          (id) => previous?.liveApprovals.has(id) || (live && !previous?.approvals.has(id)),
        ),
      ),
      liveQuestions: new Set(
        [...questions].filter(
          (id) => previous?.liveQuestions.has(id) || (live && !previous?.questions.has(id)),
        ),
      ),
    };
  };

  const publishTerminal = (
    projection: Projection,
    occurrence: SessionNotificationOccurrence,
  ): SessionNotificationOccurrence[] => {
    if (subagents.has(agentSessionRefKey(projection.snapshot.ref))) return [];
    if (projection.association) return [occurrence];
    // One entry per episode also lets an error replace a deferred idle notice.
    projection.unownedTerminals.set(requireEpisodeId(projection), occurrence);
    return [];
  };

  const flushOwnedTerminals = (projection: Projection): SessionNotificationOccurrence[] => {
    if (projection.snapshot.parentExternalSessionId !== undefined) {
      projection.unownedInputs = null;
      projection.unownedTerminals.clear();
      return [];
    }
    if (!projection.association) return [];
    const terminals = [...projection.unownedTerminals.values()];
    projection.unownedTerminals.clear();
    if (projection.association.kind === "repository") return terminals;
    const { taskId, role } = projection.association;
    return terminals.map((occurrence) => ({
      ...occurrence,
      taskId,
      role,
      navigationTarget: { ...occurrence.navigationTarget, taskId },
    }));
  };

  const notifyIdle = (projection: Projection): SessionNotificationOccurrence[] => {
    projection.idleNotified = true;
    return publishTerminal(
      projection,
      sessionOccurrence(projection, {
        kind: "agent.session_idle",
        suffix: requireEpisodeId(projection),
        status: projection.lastAssistantMessage?.text ?? "Ready for your next message.",
        navigationTarget: { type: "agent_session", ...sessionTarget(projection) },
      }),
    );
  };

  const finishIdleCycle = (projection: Projection): SessionNotificationOccurrence[] => {
    const { snapshot } = projection;
    if (
      !projection.running ||
      projection.errorNotified ||
      projection.idleNotified ||
      snapshot.statusUnavailableReason ||
      (snapshot.ref.runtimeKind === "claude" &&
        (snapshot.activity !== "idle" ||
          snapshot.foregroundTurnActive === true ||
          snapshot.pendingApprovals.length > 0 ||
          snapshot.pendingQuestions.some((question) => question.blocking !== false)))
    )
      return [];
    projection.running = false;
    if (parentsAwaitingResults.has(agentSessionRefKey(snapshot.ref))) {
      projection.idleHeld = "waiting";
      return [];
    }
    return notifyIdle(projection);
  };

  const finishErrorEpisode = (
    projection: Projection,
    errorId: string,
    message: string,
  ): SessionNotificationOccurrence[] => {
    if (projection.errorNotified) {
      return [];
    }
    projection.running = false;
    projection.idleHeld = null;
    projection.errorNotified = true;
    return publishTerminal(
      projection,
      sessionOccurrence(projection, {
        kind: "agent.session_error",
        suffix: requireEpisodeId(projection),
        status:
          toNotificationStatus(normalizeSessionErrorMessage(message)) ||
          "The session failed. Open it for details.",
        navigationTarget: { type: "session_error", ...sessionTarget(projection), errorId },
      }),
    );
  };

  const findOwnedAncestor = (snapshot: AgentSessionLiveSnapshot): Projection | null => {
    let parentExternalSessionId = snapshot.parentExternalSessionId;
    const visited = new Set([snapshot.ref.externalSessionId]);
    while (parentExternalSessionId && !visited.has(parentExternalSessionId)) {
      visited.add(parentExternalSessionId);
      const parent = sessions.get(
        agentSessionRefKey({
          ...snapshot.ref,
          externalSessionId: parentExternalSessionId,
        }),
      );
      if (!parent) return null;
      if (parent.association) return parent;
      parentExternalSessionId = parent.snapshot.parentExternalSessionId;
    }
    return null;
  };

  const projectChildBackgroundQuestions = (
    projection: Projection,
    previousQuestions: ReadonlySet<string>,
  ): SessionNotificationOccurrence[] => {
    const { snapshot } = projection;
    if (!snapshot.parentExternalSessionId) return [];
    const pending = pendingRequestsByIdentity(snapshot.pendingQuestions);
    const deferred = projection.childQuestions;
    for (const identity of deferred.keys()) {
      const request = pending.get(identity);
      if (!request || request.blocking !== false) deferred.delete(identity);
    }
    for (const [identity, request] of pending) {
      if (request.blocking === false && !previousQuestions.has(identity)) {
        deferred.set(identity, request);
      }
    }
    if (deferred.size === 0) return [];
    const owner = findOwnedAncestor(snapshot);
    if (!owner) return [];

    const requests = [...deferred.values()];
    deferred.clear();
    return requests.map((request) =>
      projectPendingInput(owner, { inputKind: "question", request }),
    );
  };

  const projectDeferredChildQuestions = (): SessionNotificationOccurrence[] => {
    const occurrences: SessionNotificationOccurrence[] = [];
    for (const child of sessions.values()) {
      if (child.childQuestions.size > 0)
        occurrences.push(...projectChildBackgroundQuestions(child, child.pendingQuestions));
    }
    return occurrences;
  };

  const applyUpsert = (
    snapshot: AgentSessionLiveSnapshot,
    live = true,
  ): SessionNotificationOccurrence[] => {
    const key = agentSessionRefKey(snapshot.ref);
    const association = resolveAssociation(snapshot.ref);
    const previous = sessions.get(key);
    const projection = previous ?? createProjection(snapshot, association);
    projection.snapshot = snapshot;
    if (!association) {
      if (previous?.association) {
        projection.unownedInputs = {
          approvals: previous.pendingApprovals,
          questions: previous.pendingQuestions,
          liveApprovals: new Set(),
          liveQuestions: new Set(),
        };
      }
      observeUnownedInputs(projection, live);
    }
    if (!previous) {
      sessions.set(key, projection);
      if (!live) return projectDeferredChildQuestions();
      if (association && snapshot.parentExternalSessionId === undefined) {
        projection.pendingApprovals.clear();
        projection.pendingQuestions.clear();
        return applyUpsert(snapshot);
      }
      if (snapshot.parentExternalSessionId !== undefined) {
        return [
          ...projectChildBackgroundQuestions(projection, new Set()),
          ...projectDeferredChildQuestions(),
        ];
      }
      return [
        ...(association ? flushOwnedInputs(projection) : []),
        ...projectDeferredChildQuestions(),
      ];
    }

    const ownershipResolved = !projection.association && association !== null;
    projection.association = association;
    if (projection.executionEpisodeId !== snapshot.executionEpisodeId) {
      projection.executionEpisodeId = snapshot.executionEpisodeId;
      projection.errorNotified = false;
      projection.idleNotified = false;
      projection.idleHeld = null;
      projection.lastAssistantMessage = null;
      projection.running = false;
    }
    if (!live) {
      projection.pendingApprovals = new Set(snapshot.pendingApprovals.map(pendingInputIdentity));
      projection.pendingQuestions = new Set(snapshot.pendingQuestions.map(pendingInputIdentity));
      return [
        ...flushOwnedInputs(projection),
        ...flushOwnedTerminals(projection),
        ...projectDeferredChildQuestions(),
      ];
    }
    if (projection.snapshot.parentExternalSessionId !== undefined) {
      projection.unownedInputs = null;
      projection.unownedTerminals.clear();
      const occurrences = projectChildBackgroundQuestions(projection, projection.pendingQuestions);
      projection.pendingApprovals = new Set(snapshot.pendingApprovals.map(pendingInputIdentity));
      projection.pendingQuestions = new Set(snapshot.pendingQuestions.map(pendingInputIdentity));
      return [...occurrences, ...projectDeferredChildQuestions()];
    }

    const occurrences: SessionNotificationOccurrence[] = [];
    if (ownershipResolved) {
      observeUnownedInputs(projection, live);
      projection.pendingApprovals = new Set(snapshot.pendingApprovals.map(pendingInputIdentity));
      projection.pendingQuestions = new Set(snapshot.pendingQuestions.map(pendingInputIdentity));
      occurrences.push(...flushOwnedInputs(projection));
    }
    const nextApprovals = pendingRequestsByIdentity(snapshot.pendingApprovals);
    const nextQuestions = pendingRequestsByIdentity(snapshot.pendingQuestions);
    for (const [identity, request] of nextApprovals) {
      if (association && !projection.pendingApprovals.has(identity)) {
        occurrences.push(projectPendingInput(projection, { inputKind: "permission", request }));
      }
    }
    for (const [identity, request] of nextQuestions) {
      if (association && !projection.pendingQuestions.has(identity)) {
        occurrences.push(projectPendingInput(projection, { inputKind: "question", request }));
      }
    }
    projection.pendingApprovals = new Set(nextApprovals.keys());
    projection.pendingQuestions = new Set(nextQuestions.keys());

    if (snapshot.activity !== "idle" && !projection.errorNotified && !projection.idleNotified) {
      projection.running = true;
    }
    return [...flushOwnedTerminals(projection), ...occurrences, ...projectDeferredChildQuestions()];
  };

  const flushOwnedInputs = (projection: Projection): SessionNotificationOccurrence[] => {
    const { snapshot } = projection;
    if (!projection.association) return [];
    const pending = projection.unownedInputs;
    projection.unownedInputs = null;
    if (!pending || projection.snapshot.parentExternalSessionId !== undefined) return [];
    const occurrences: SessionNotificationOccurrence[] = [];
    for (const [identity, request] of pendingRequestsByIdentity(snapshot.pendingApprovals)) {
      if (pending.liveApprovals.has(identity)) {
        occurrences.push(projectPendingInput(projection, { inputKind: "permission", request }));
      }
    }
    for (const [identity, request] of pendingRequestsByIdentity(snapshot.pendingQuestions)) {
      if (pending.liveQuestions.has(identity)) {
        occurrences.push(projectPendingInput(projection, { inputKind: "question", request }));
      }
    }
    return occurrences;
  };

  const applyTranscriptEvent = (
    event: AgentSessionTranscriptEvent,
  ): SessionNotificationOccurrence[] => {
    const projection = sessions.get(agentSessionRefKey(event.sessionRef));
    if (!projection || projection.snapshot.parentExternalSessionId !== undefined) {
      return [];
    }

    if (event.type === "assistant_message") {
      const message = toNotificationStatus(event.message);
      if (projection.running && message) {
        projection.lastAssistantMessage = { id: event.messageId, text: message };
      }
      return [];
    }
    if (
      event.type === "transcript_retracted" &&
      projection.lastAssistantMessage &&
      event.messageIds.includes(projection.lastAssistantMessage.id)
    ) {
      projection.lastAssistantMessage = null;
      return [];
    }
    switch (event.type) {
      case "session_status":
        return event.status.type === "idle" ? finishIdleCycle(projection) : [];
      case "session_idle":
        return finishIdleCycle(projection);
      case "session_finished":
        if (isExpectedUserStop(event) || event.sessionRef.runtimeKind === "claude") {
          projection.running = false;
          return [];
        }
        return finishIdleCycle(projection);
      case "turn_error":
      case "session_error":
        return finishErrorEpisode(projection, event.timestamp, event.message);
      default:
        return [];
    }
  };

  return {
    invalidateOwnership(rootKey: string) {
      const removed = new Set([rootKey]);
      for (const [key, projection] of sessions) {
        let parent = projection.snapshot.parentExternalSessionId;
        const visited = new Set<string>();
        while (parent && !visited.has(parent)) {
          visited.add(parent);
          const parentKey = agentSessionRefKey({
            ...projection.snapshot.ref,
            externalSessionId: parent,
          });
          if (parentKey === rootKey) {
            removed.add(key);
            break;
          }
          parent = sessions.get(parentKey)?.snapshot.parentExternalSessionId;
        }
      }
      for (const key of removed) {
        const projection = sessions.get(key);
        if (projection) {
          clearDeferred(projection);
          projection.association = null;
        }
      }
    },
    /**
     * A parent that is idle while its subagents work sends one notification, after its last turn.
     * When no result can start that turn, the held notification shows now.
     */
    acceptSubagentWork({ parent, subagent, state, delivery }: SubagentWork) {
      if (subagent) {
        const key = agentSessionRefKey(subagent);
        subagents.add(key);
        sessions.get(key)?.unownedTerminals.clear();
      }
      const key = agentSessionRefKey(parent);
      const projection = sessions.get(key);
      const held = projection?.idleHeld;
      if (state === "working") {
        parentsAwaitingResults.add(key);
        if (held && delivery === "sending") projection.idleHeld = "replaced";
        return [];
      }
      parentsAwaitingResults.delete(key);
      if (!held) return [];
      projection.idleHeld = null;
      // The receipt of a result can arrive before the start of the turn that reads it.
      const turnFollows = held === "replaced" && delivery === "delivered";
      return state === "settled" && !turnFollows ? notifyIdle(projection) : [];
    },
    reconcileAssociations(): SessionNotificationOccurrence[] {
      return [...sessions.values()].flatMap((projection) =>
        applyUpsert(projection.snapshot, false),
      );
    },
    accept(
      envelope: AgentSessionLiveEnvelope,
      provenance: "live" | "baseline" = "live",
    ): SessionNotificationOccurrence[] {
      if (envelope.type === "snapshot") {
        const previousSessions = new Map(sessions);
        sessions.clear();
        const occurrences: SessionNotificationOccurrence[] = [];
        for (const snapshot of envelope.sessions) {
          const key = agentSessionRefKey(snapshot.ref);
          const association = resolveAssociation(snapshot.ref);
          const projection = createProjection(snapshot, association);
          const previous = previousSessions.get(key);
          if (previous) {
            projection.childQuestions = previous.childQuestions;
            if (!envelope.isConnectionSnapshot) {
              projection.unownedInputs = previous.unownedInputs;
              projection.unownedTerminals = previous.unownedTerminals;
            }
          }
          if (
            !envelope.isConnectionSnapshot &&
            previous &&
            previous.executionEpisodeId === projection.executionEpisodeId
          ) {
            projection.errorNotified = previous.errorNotified;
            projection.idleNotified = previous.idleNotified;
            projection.idleHeld = previous.idleHeld;
            projection.lastAssistantMessage = previous.lastAssistantMessage;
            projection.running = previous.running;
          }
          sessions.set(key, projection);
          if (association) {
            occurrences.push(...flushOwnedInputs(projection));
          } else {
            observeUnownedInputs(projection, false);
          }
          occurrences.push(...flushOwnedTerminals(projection));
        }
        occurrences.push(...projectDeferredChildQuestions());
        return occurrences;
      }
      if (envelope.type === "session_upsert") {
        const occurrences = applyUpsert(envelope.session, provenance === "live");
        if (provenance !== "live") return occurrences;
        const key = agentSessionRefKey(envelope.session.ref);
        if (subagents.has(key)) return occurrences;
        return [...occurrences, ...projectLaunchFailure(sessions.get(key))];
      }
      if (envelope.type === "session_removed") {
        // A runtime can return later. Keep live child questions until their ancestor returns.
        const key = agentSessionRefKey(envelope.ref);
        sessions.delete(key);
        return [];
      }
      if (envelope.type === "fault" && envelope.statusUnavailable && envelope.ref) {
        const projection = sessions.get(agentSessionRefKey(envelope.ref));
        if (projection)
          projection.snapshot = {
            ...projection.snapshot,
            statusUnavailableReason: envelope.message,
          };
        return [];
      }
      if (envelope.type === "transcript_event") {
        return provenance === "live" ? applyTranscriptEvent(envelope.event) : [];
      }
      return [];
    },
  };
};
