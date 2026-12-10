import {
  type AgentSessionLiveEnvelope,
  isAcceptedUserMessage,
  type SessionOperationObservation,
} from "@openducktor/contracts";
import { agentSessionRefKey, isSameSelection } from "@openducktor/core";

type ConfirmableSession = {
  active?: { observation: SessionOperationObservation };
  unresolved?: SessionOperationObservation;
};

/**
 * Settles an operation of uncertain acceptance when a live change confirms it, and returns the
 * settled observation to publish.
 */
export const observeSessionConfirmation = (
  sessions: ReadonlyMap<string, ConfirmableSession>,
  envelope: AgentSessionLiveEnvelope,
) => {
  if (envelope.type === "transcript_event" && isAcceptedUserMessage(envelope.event)) {
    const session = sessions.get(agentSessionRefKey(envelope.event.sessionRef));
    if (!session) return;
    const running = session.active;
    if (
      running &&
      running.observation.submissionId === envelope.event.submissionId &&
      envelope.event.submissionId
    ) {
      running.observation.acceptedInput = envelope.event;
      running.observation.nativeOutcome = "accepted";
      return { ...running.observation };
    }
    const prior = session.unresolved;
    if (prior?.submissionId && prior.submissionId === envelope.event.submissionId) {
      delete session.unresolved;
      return { ...prior, nativeOutcome: "accepted" as const, acceptedInput: envelope.event };
    }
  }
  if (envelope.type !== "session_upsert") return;
  const session = sessions.get(agentSessionRefKey(envelope.session.ref));
  if (!session) return;
  const prior = session.unresolved;
  if (!prior || envelope.session.statusUnavailableReason) return;
  if (
    (prior.kind === "model" || prior.failure?.stage === "model") &&
    prior.modelChange?.selection &&
    isSameSelection(prior.modelChange.selection, envelope.session.model)
  ) {
    delete session.unresolved;
    return {
      ...prior,
      nativeOutcome: prior.kind === "model" ? ("accepted" as const) : prior.nativeOutcome,
    };
  }
  if (prior.failure?.stage === "reattach") {
    delete session.unresolved;
    return {
      ...prior,
      reattached: true as const,
      nativeOutcome: prior.kind === "reattach" ? ("accepted" as const) : prior.nativeOutcome,
    };
  }
};
