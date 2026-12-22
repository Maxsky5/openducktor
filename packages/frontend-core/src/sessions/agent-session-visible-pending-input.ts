import { agentSessionIdentityKey } from "../lib/agent-session-identity";
import { pendingInputIdentity } from "../lib/pending-input-identity";
import type {
  AgentApprovalRequest,
  AgentQuestionRequest,
  AgentSessionIdentity,
  AgentSessionState,
} from "../types/agent-orchestrator";
import type { AgentSessionCollection } from "./agent-session-collection";

export type AgentSessionVisiblePendingInput = {
  pendingApprovals: readonly AgentApprovalRequest[];
  pendingQuestions: readonly AgentQuestionRequest[];
};

type VisiblePendingInputSource = Pick<
  AgentSessionState,
  | "runnerId"
  | "externalSessionId"
  | "runtimeKind"
  | "workingDirectory"
  | "pendingApprovals"
  | "pendingQuestions"
>;

/** True when every session field read by `getAgentSessionVisiblePendingInput` kept the same reference. */
export const hasSamePendingInputFields = (
  previous: VisiblePendingInputSource,
  next: VisiblePendingInputSource,
): boolean =>
  previous.pendingApprovals === next.pendingApprovals &&
  previous.pendingQuestions === next.pendingQuestions &&
  previous.runnerId === next.runnerId &&
  previous.externalSessionId === next.externalSessionId &&
  previous.runtimeKind === next.runtimeKind &&
  previous.workingDirectory === next.workingDirectory;

export const areSameVisiblePendingInput = (
  previous: AgentSessionVisiblePendingInput,
  next: AgentSessionVisiblePendingInput,
): boolean => {
  if (
    previous.pendingApprovals.length !== next.pendingApprovals.length ||
    previous.pendingQuestions.length !== next.pendingQuestions.length
  ) {
    return false;
  }
  for (let index = 0; index < previous.pendingApprovals.length; index += 1) {
    if (previous.pendingApprovals[index] !== next.pendingApprovals[index]) {
      return false;
    }
  }
  for (let index = 0; index < previous.pendingQuestions.length; index += 1) {
    if (previous.pendingQuestions[index] !== next.pendingQuestions[index]) {
      return false;
    }
  }
  return true;
};

const EMPTY_AGENT_SESSION_VISIBLE_PENDING_INPUT: AgentSessionVisiblePendingInput = Object.freeze({
  pendingApprovals: Object.freeze(new Array<AgentApprovalRequest>()),
  pendingQuestions: Object.freeze(new Array<AgentQuestionRequest>()),
});

type PendingInputRequest = AgentApprovalRequest | AgentQuestionRequest;

/** The requests that other sessions hold for one session, in store order. */
type MirroredRequests = { approvals: AgentApprovalRequest[]; questions: AgentQuestionRequest[] };

/** The session that answers a request of another session, or null when its own session answers. */
const mirrorTargetKey = (
  ownerSession: VisiblePendingInputSource,
  { responseSession, source }: PendingInputRequest,
): string | null => {
  if (responseSession) return agentSessionIdentityKey(responseSession);
  if (source?.kind !== "subagent") return null;
  return agentSessionIdentityKey({
    ...ownerSession,
    externalSessionId: source.childExternalSessionId,
  });
};

const mirroredRequestsByCollection = new WeakMap<
  AgentSessionCollection,
  ReadonlyMap<string, MirroredRequests>
>();

/**
 * The mirrored requests of each session, by identity key. A collection never changes, so all its
 * readers share one scan. A view can read the pending input of a thousand subagents.
 */
const mirroredRequests = (
  collection: AgentSessionCollection,
): ReadonlyMap<string, MirroredRequests> => {
  const cached = mirroredRequestsByCollection.get(collection);
  if (cached) return cached;
  const byKey = new Map<string, MirroredRequests>();
  const requestsFor = (owner: AgentSessionState, request: PendingInputRequest) => {
    const key = mirrorTargetKey(owner, request);
    if (key === null || key === agentSessionIdentityKey(owner)) return null;
    let requests = byKey.get(key);
    if (!requests) {
      requests = { approvals: [], questions: [] };
      byKey.set(key, requests);
    }
    return requests;
  };
  for (const session of collection.values()) {
    for (const request of session.pendingApprovals) {
      requestsFor(session, request)?.approvals.push(request);
    }
    for (const request of session.pendingQuestions) {
      requestsFor(session, request)?.questions.push(request);
    }
  }
  mirroredRequestsByCollection.set(collection, byKey);
  return byKey;
};

/** The own requests of a session, then the mirrored ones that it does not hold itself. */
const mergeRequests = <Request extends PendingInputRequest>(
  own: readonly Request[],
  mirrored: readonly Request[],
): Request[] => {
  const ownIds = new Set(own.map((request) => request.requestId));
  const byIdentity = new Map<string, Request>();
  for (const request of [...own, ...mirrored.filter((item) => !ownIds.has(item.requestId))]) {
    const identity = pendingInputIdentity(request);
    if (!byIdentity.has(identity)) byIdentity.set(identity, request);
  }
  return Array.from(byIdentity.values());
};

export const getAgentSessionVisiblePendingInput = (
  collection: AgentSessionCollection,
  identity: AgentSessionIdentity | null | undefined,
): AgentSessionVisiblePendingInput => {
  if (!identity) return EMPTY_AGENT_SESSION_VISIBLE_PENDING_INPUT;
  const key = agentSessionIdentityKey(identity);
  const session = collection.get(key);
  const mirrored = mirroredRequests(collection).get(key);
  if (!mirrored && !session?.pendingApprovals.length && !session?.pendingQuestions.length) {
    return EMPTY_AGENT_SESSION_VISIBLE_PENDING_INPUT;
  }
  return {
    pendingApprovals: mergeRequests(session?.pendingApprovals ?? [], mirrored?.approvals ?? []),
    pendingQuestions: mergeRequests(session?.pendingQuestions ?? [], mirrored?.questions ?? []),
  };
};
