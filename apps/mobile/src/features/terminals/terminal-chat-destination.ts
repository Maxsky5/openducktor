import type { AgentSessionAssociation } from "@openducktor/contracts";
import type { AgentChatDraftIdentity } from "@openducktor/frontend-core/drafts/agent-chat-draft-storage";
import type { AgentSessionIdentity } from "@openducktor/frontend-core/types/agent-orchestrator";
import type { WorkOwnerRef } from "@/features/work-owner/work-owner-params";
import type { TerminalRouteContext } from "@/navigation/terminal-route-params";

export type ResolvedTerminalChatDestination = Readonly<{
  identity: AgentChatDraftIdentity;
  taskId: string | null;
}>;

export type ResolveTerminalChatDestinationInput = {
  ownerRef: WorkOwnerRef;
  chatRecordId: string | null;
  chatArchived: boolean;
  routeContext: TerminalRouteContext;
  sessionAssociation: AgentSessionAssociation | null;
  isWaitingInput: boolean;
  isReadOnlyByHandoff: boolean;
  taskDraftAnchor: AgentSessionIdentity | null;
};

/** Returns true when `association` is a workflow session belonging to `ownerRef`. */
export const matchesTaskWorkflowAssociation = (
  association: AgentSessionAssociation | null,
  ownerRef: Extract<WorkOwnerRef, { kind: "task" }>,
): association is Extract<AgentSessionAssociation, { kind: "workflow" }> =>
  association?.kind === "workflow" &&
  association.workspaceId === ownerRef.workspaceId &&
  association.taskId === ownerRef.taskId;

/** Resolves the candidate session identity for a mobile terminal view, honoring read-only routes. */
export const resolveTerminalCandidateSession = (
  ownerRef: WorkOwnerRef,
  routeContext: TerminalRouteContext,
): AgentSessionIdentity | null => {
  if (routeContext.readOnly) return null;
  return ownerRef.kind === "chat" ? ownerRef : routeContext.originSession;
};

/**
 * Resolves the editable destination draft identity for a mobile terminal view.
 * Verifies task-origin membership, honors read-only / archive / handoff / waiting-input policy,
 * and returns null whenever the destination is missing, mismatched, or non-editable.
 */
export const resolveTerminalChatDestination = ({
  ownerRef,
  chatRecordId,
  chatArchived,
  routeContext,
  sessionAssociation,
  isWaitingInput,
  isReadOnlyByHandoff,
  taskDraftAnchor,
}: ResolveTerminalChatDestinationInput): ResolvedTerminalChatDestination | null => {
  const candidateSession = resolveTerminalCandidateSession(ownerRef, routeContext);
  if (!candidateSession || isReadOnlyByHandoff || isWaitingInput) return null;

  if (ownerRef.kind === "chat") {
    if (!chatRecordId || chatArchived) return null;
    return {
      identity: {
        workspaceId: ownerRef.workspaceId,
        workspaceSessionId: chatRecordId,
      },
      taskId: null,
    };
  }

  if (!matchesTaskWorkflowAssociation(sessionAssociation, ownerRef)) return null;
  const session = taskDraftAnchor ?? candidateSession;
  return {
    identity: {
      workspaceId: ownerRef.workspaceId,
      runnerId: session.runnerId,
      externalSessionId: session.externalSessionId,
      runtimeKind: session.runtimeKind,
      workingDirectory: session.workingDirectory,
    },
    taskId: ownerRef.taskId,
  };
};
