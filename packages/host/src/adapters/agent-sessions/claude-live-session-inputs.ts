import type { AgentSessionLiveRef, AgentSessionLiveSnapshot } from "@openducktor/contracts";
import type { AgentEvent, AgentStreamPart } from "@openducktor/core";
import { isClaudeSubagentTranscriptTarget } from "../claude/claude-agent-sdk-subagent-transcripts";
import { pendingRequestOf } from "./pending-request-event";
import type { ClaudeSessionContext } from "../claude/claude-agent-sdk-types";

export type ClaudePendingEvent = Extract<
  AgentEvent,
  { type: "approval_required" | "approval_resolved" | "question_required" | "question_resolved" }
>;

/** The snapshot with the request of the event added, or with the resolved request removed. */
export const withPendingEvent = (
  snapshot: AgentSessionLiveSnapshot,
  event: ClaudePendingEvent,
): AgentSessionLiveSnapshot => {
  if (event.type === "approval_required") {
    // The live contract has no field for these two values.
    const {
      metadata: _metadata,
      requestInstanceId: _instance,
      ...request
    } = pendingRequestOf(event);
    return {
      ...snapshot,
      pendingApprovals: [
        ...snapshot.pendingApprovals.filter(
          (candidate) => candidate.requestId !== request.requestId,
        ),
        request,
      ],
    };
  }
  if (event.type === "question_required") {
    const request = pendingRequestOf(event);
    return {
      ...snapshot,
      pendingQuestions: [
        ...snapshot.pendingQuestions.filter(
          (candidate) => candidate.requestId !== request.requestId,
        ),
        request,
      ],
    };
  }
  return {
    ...snapshot,
    pendingApprovals:
      event.type === "approval_resolved"
        ? snapshot.pendingApprovals.filter((candidate) => candidate.requestId !== event.requestId)
        : snapshot.pendingApprovals,
    pendingQuestions:
      event.type === "question_resolved"
        ? snapshot.pendingQuestions.filter((candidate) => candidate.requestId !== event.requestId)
        : snapshot.pendingQuestions,
  };
};

export const readParent = (
  snapshot: AgentSessionLiveSnapshot,
  readSnapshot: (ref: AgentSessionLiveRef) => AgentSessionLiveSnapshot | undefined,
): AgentSessionLiveSnapshot | undefined =>
  snapshot.parentExternalSessionId &&
  isClaudeSubagentTranscriptTarget(snapshot.ref.externalSessionId)
    ? readSnapshot({ ...snapshot.ref, externalSessionId: snapshot.parentExternalSessionId })
    : undefined;

export const inputActivity = (
  snapshot: AgentSessionLiveSnapshot,
  snapshots: Iterable<AgentSessionLiveSnapshot>,
  nativeActivity: AgentSessionLiveSnapshot["activity"] | undefined,
): AgentSessionLiveSnapshot["activity"] => {
  if (snapshot.statusUnavailableReason) return snapshot.activity;
  let awaitingQuestion = snapshot.pendingQuestions.some((question) => question.blocking !== false);
  let awaitingPermission = snapshot.pendingApprovals.length > 0;
  for (const child of snapshots) {
    if (isLinkedChild(snapshot, child) && !child.statusUnavailableReason) {
      awaitingQuestion ||= child.activity === "waiting_for_question";
      awaitingPermission ||= child.activity === "waiting_for_permission";
    }
  }
  if (awaitingQuestion) return "waiting_for_question";
  if (awaitingPermission) return "waiting_for_permission";
  return nativeActivity ?? snapshot.activity;
};

export const sessionTree = (
  root: AgentSessionLiveSnapshot,
  snapshots: Iterable<AgentSessionLiveSnapshot>,
): AgentSessionLiveSnapshot[] => {
  const candidates = [...snapshots];
  const affected = [root];
  const seen = new Set([root.ref.externalSessionId]);
  for (let index = 0; index < affected.length; index += 1) {
    const parent = affected[index];
    for (const candidate of candidates) {
      if (
        parent &&
        isLinkedChild(parent, candidate) &&
        !seen.has(candidate.ref.externalSessionId)
      ) {
        seen.add(candidate.ref.externalSessionId);
        affected.push(candidate);
      }
    }
  }
  return affected;
};

const isLinkedChild = (
  parent: AgentSessionLiveSnapshot,
  child: AgentSessionLiveSnapshot,
): boolean =>
  child.ref.runnerId === parent.ref.runnerId &&
  child.ref.workspaceId === parent.ref.workspaceId &&
  child.ref.workingDirectory === parent.ref.workingDirectory &&
  child.parentExternalSessionId === parent.ref.externalSessionId &&
  isClaudeSubagentTranscriptTarget(child.ref.externalSessionId);

export const eventRef = (
  session: ClaudeSessionContext,
  event: { readonly externalSessionId: string },
): AgentSessionLiveRef => ({
  runnerId: session.input.runnerId,
  workspaceId: session.input.workspaceId,
  runtimeKind: "claude",
  workingDirectory: session.input.workingDirectory,
  externalSessionId: event.externalSessionId,
});

export const subagentStartedAt = (
  part: Pick<Extract<AgentStreamPart, { kind: "subagent" }>, "startedAtMs">,
  fallback: string,
): string => (part.startedAtMs === undefined ? fallback : new Date(part.startedAtMs).toISOString());
