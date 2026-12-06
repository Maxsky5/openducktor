import type { WorkspaceSession } from "@openducktor/contracts";
import type { WorkflowRoleId } from "@openducktor/workflows";
import { useMemo } from "react";
import { matchesAgentSessionIdentity } from "../../lib/agent-session-identity";
import type { AgentSessionIdentity } from "../../types/agent-orchestrator";
import { useRuntimeHandoff } from "./runtime-handoff";
import { useTaskRuntimeHandoff } from "./use-task-runtime-handoff";

export type SessionHandoffOwner =
  | {
      readonly kind: "chat";
      readonly workspaceId: string;
      readonly repoPath: string;
      readonly record: WorkspaceSession;
    }
  | {
      readonly kind: "task";
      readonly workspaceId: string;
      readonly repoPath: string;
      readonly taskId: string;
      readonly role: WorkflowRoleId;
    };

export type SessionHandoffEditability = {
  handoff: ReturnType<typeof useRuntimeHandoff>;
  taskHandoff: ReturnType<typeof useTaskRuntimeHandoff>;
  isHistoricalRuntime: boolean;
  acceptedLink: ReturnType<typeof useRuntimeHandoff>["acceptedLink"];
  hasActiveHandoffGrace: boolean;
  /** True when the session points at a superseded runtime outside any active handoff grace period. */
  isReadOnlyByHandoff: boolean;
};

/**
 * Computes runtime handoff state, historical-runtime status, and whether handoff blocks draft
 * editing for one chat or task session.
 */
export function useSessionHandoffEditability(
  owner: SessionHandoffOwner | null,
  identity: AgentSessionIdentity | null,
  followsHandoff: boolean,
): SessionHandoffEditability {
  const taskScope = useMemo(
    () =>
      owner?.kind === "task"
        ? {
            workspaceId: owner.workspaceId,
            repoPath: owner.repoPath,
            taskId: owner.taskId,
            role: owner.role,
          }
        : null,
    [owner],
  );
  const taskHandoff = useTaskRuntimeHandoff(taskScope, identity);
  const taskChat = taskHandoff?.chat ?? null;
  const handoffChat = useMemo(
    () =>
      owner?.kind === "chat"
        ? {
            kind: "workspace_session" as const,
            workspaceId: owner.workspaceId,
            repoPath: owner.repoPath,
            sessionId: owner.record.id,
          }
        : taskChat,
    [owner, taskChat],
  );
  const handoff = useRuntimeHandoff(handoffChat, identity);
  let isHistoricalRuntime = false;
  if (identity !== null) {
    if (owner?.kind === "chat") {
      isHistoricalRuntime =
        owner.record.handoff?.links.some(({ from }) =>
          matchesAgentSessionIdentity(from, identity),
        ) ?? false;
    } else if (taskHandoff) {
      isHistoricalRuntime = !matchesAgentSessionIdentity(taskHandoff.savedActive, identity);
    }
  }
  const acceptedLink = followsHandoff && !handoff.committedLink ? handoff.acceptedLink : undefined;
  const hasActiveHandoffGrace = acceptedLink !== undefined || handoff.waitingForLocalDraft;
  return {
    handoff,
    taskHandoff,
    isHistoricalRuntime,
    acceptedLink,
    hasActiveHandoffGrace,
    isReadOnlyByHandoff: isHistoricalRuntime && !hasActiveHandoffGrace,
  };
}
