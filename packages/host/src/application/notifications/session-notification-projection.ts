import type {
  AgentSessionLivePendingQuestionRequest,
  AgentSessionLiveSnapshot,
  AgentSessionScope,
  AgentSessionTranscriptEvent,
} from "@openducktor/contracts";
import { agentSessionRefKey } from "@openducktor/core";
import type { SessionNotificationOccurrence } from "./session-notification-builder";
import { pendingInputIdentity } from "./pending-input-identity";

export type Projection = {
  association: AgentSessionScope | null;
  snapshot: AgentSessionLiveSnapshot;
  executionEpisodeId: string | undefined;
  errorNotified: boolean;
  idleNotified: boolean;
  /**
   * The session is idle, but the result of a subagent will start its next turn. `replaced` when
   * the host sent that result after the session became idle.
   */
  idleHeld: "waiting" | "replaced" | null;
  lastAssistantMessage: { id: string; text: string } | null;
  pendingApprovals: Set<string>;
  pendingQuestions: Set<string>;
  running: boolean;
  unownedInputs: UnownedInputs | null;
  unownedTerminals: Map<string, SessionNotificationOccurrence>;
  childQuestions: Map<string, AgentSessionLivePendingQuestionRequest>;
};

type UnownedInputs = {
  approvals: Set<string>;
  questions: Set<string>;
  liveApprovals: Set<string>;
  liveQuestions: Set<string>;
};

export const createProjection = (
  snapshot: AgentSessionLiveSnapshot,
  association: AgentSessionScope | null,
): Projection => ({
  association,
  snapshot,
  executionEpisodeId: snapshot.executionEpisodeId,
  errorNotified: false,
  idleNotified: false,
  idleHeld: null,
  lastAssistantMessage: null,
  pendingApprovals: new Set(snapshot.pendingApprovals.map(pendingInputIdentity)),
  pendingQuestions: new Set(snapshot.pendingQuestions.map(pendingInputIdentity)),
  running: snapshot.activity !== "idle",
  unownedInputs: null,
  unownedTerminals: new Map(),
  childQuestions: new Map(),
});

export const clearDeferred = (projection: Projection): void => {
  projection.unownedInputs = null;
  projection.unownedTerminals.clear();
  projection.childQuestions.clear();
};

/** The closest ancestor session that has an owner, for the alerts of a native child session. */
export const findOwnedAncestor = (
  sessions: ReadonlyMap<string, Projection>,
  snapshot: AgentSessionLiveSnapshot,
): Projection | null => {
  let parentExternalSessionId = snapshot.parentExternalSessionId;
  const visited = new Set([snapshot.ref.externalSessionId]);
  while (parentExternalSessionId && !visited.has(parentExternalSessionId)) {
    visited.add(parentExternalSessionId);
    const parent = sessions.get(
      agentSessionRefKey({ ...snapshot.ref, externalSessionId: parentExternalSessionId }),
    );
    if (!parent) return null;
    if (parent.association) return parent;
    parentExternalSessionId = parent.snapshot.parentExternalSessionId;
  }
  return null;
};

export const requireEpisodeId = (projection: Projection): string => {
  if (!projection.executionEpisodeId) {
    throw new Error("The live Agent Session has no execution episode ID. Reload to reconnect.");
  }
  return projection.executionEpisodeId;
};

export const isExpectedUserStop = (
  event: Extract<AgentSessionTranscriptEvent, { type: "session_finished" }>,
): boolean => {
  const message = event.message.trim().toLowerCase();
  return message === "session stopped" || message === "runtime stopped";
};
