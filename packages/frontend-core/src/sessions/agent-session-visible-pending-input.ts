import {
  agentSessionIdentityKey,
  matchesAgentSessionIdentity,
  toAgentSessionIdentity,
} from "../lib/agent-session-identity";
import { pendingInputIdentity } from "../lib/pending-input-identity";
import type {
  AgentApprovalRequest,
  AgentQuestionRequest,
  AgentSessionIdentity,
  AgentSessionState,
} from "../types/agent-orchestrator";
import type { AgentSessionCollection } from "./agent-session-collection";
import { getAgentSession } from "./agent-session-collection";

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

const isMirroredSubagentRequestForSession = (
  ownerSession: VisiblePendingInputSource,
  request: PendingInputRequest,
  target: AgentSessionIdentity,
): boolean => {
  if (
    request.source?.kind !== "subagent" ||
    request.source.childExternalSessionId !== target.externalSessionId
  ) {
    return false;
  }

  const inferredChildSession = toAgentSessionIdentity({
    ...ownerSession,
    externalSessionId: request.source.childExternalSessionId,
  });
  return matchesAgentSessionIdentity(request.responseSession ?? inferredChildSession, target);
};

const isPendingInputVisibleForSession = (
  ownerSession: VisiblePendingInputSource,
  request: PendingInputRequest,
  target: AgentSessionIdentity,
): boolean =>
  matchesAgentSessionIdentity(request.responseSession, target) ||
  isMirroredSubagentRequestForSession(ownerSession, request, target);

const addRequests = <Request extends PendingInputRequest>(
  requestsById: Map<string, Request>,
  requests: readonly Request[],
): void => {
  for (const request of requests) {
    const requestIdentity = pendingInputIdentity(request);
    if (!requestsById.has(requestIdentity)) {
      requestsById.set(requestIdentity, request);
    }
  }
};

const addVisibleRequests = <Request extends PendingInputRequest>(
  requestsById: Map<string, Request>,
  requests: readonly Request[],
  targetRequestIds: ReadonlySet<string>,
  ownerSession: VisiblePendingInputSource,
  target: AgentSessionIdentity,
): void => {
  for (const request of requests) {
    if (
      !targetRequestIds.has(request.requestId) &&
      !requestsById.has(pendingInputIdentity(request)) &&
      isPendingInputVisibleForSession(ownerSession, request, target)
    ) {
      requestsById.set(pendingInputIdentity(request), request);
    }
  }
};

const pendingInputSessions = new WeakMap<AgentSessionCollection, readonly AgentSessionState[]>();

/**
 * The sessions that hold pending requests. A collection never changes, so all its readers share one
 * scan. Most sessions hold none, and a view can read the pending input of a thousand subagents.
 */
const sessionsWithPendingInput = (
  collection: AgentSessionCollection,
): readonly AgentSessionState[] => {
  let sessions = pendingInputSessions.get(collection);
  if (!sessions) {
    sessions = Array.from(collection.values()).filter(
      (session) => session.pendingApprovals.length > 0 || session.pendingQuestions.length > 0,
    );
    pendingInputSessions.set(collection, sessions);
  }
  return sessions;
};

export const getAgentSessionVisiblePendingInput = (
  collection: AgentSessionCollection,
  identity: AgentSessionIdentity | null | undefined,
): AgentSessionVisiblePendingInput => {
  if (!identity) {
    return EMPTY_AGENT_SESSION_VISIBLE_PENDING_INPUT;
  }
  const sessions = sessionsWithPendingInput(collection);
  if (sessions.length === 0) {
    return EMPTY_AGENT_SESSION_VISIBLE_PENDING_INPUT;
  }

  const targetKey = agentSessionIdentityKey(identity);
  const pendingApprovalsById = new Map<string, AgentApprovalRequest>();
  const pendingQuestionsById = new Map<string, AgentQuestionRequest>();
  const targetSession = getAgentSession(collection, identity);

  if (targetSession) {
    addRequests(pendingApprovalsById, targetSession.pendingApprovals);
    addRequests(pendingQuestionsById, targetSession.pendingQuestions);
  }
  const targetApprovalRequestIds = new Set(
    targetSession?.pendingApprovals.map((request) => request.requestId) ?? [],
  );
  const targetQuestionRequestIds = new Set(
    targetSession?.pendingQuestions.map((request) => request.requestId) ?? [],
  );

  for (const session of sessions) {
    if (agentSessionIdentityKey(session) === targetKey) {
      continue;
    }
    addVisibleRequests(
      pendingApprovalsById,
      session.pendingApprovals,
      targetApprovalRequestIds,
      session,
      identity,
    );
    addVisibleRequests(
      pendingQuestionsById,
      session.pendingQuestions,
      targetQuestionRequestIds,
      session,
      identity,
    );
  }

  if (pendingApprovalsById.size === 0 && pendingQuestionsById.size === 0) {
    return EMPTY_AGENT_SESSION_VISIBLE_PENDING_INPUT;
  }

  return {
    pendingApprovals: Array.from(pendingApprovalsById.values()),
    pendingQuestions: Array.from(pendingQuestionsById.values()),
  };
};
