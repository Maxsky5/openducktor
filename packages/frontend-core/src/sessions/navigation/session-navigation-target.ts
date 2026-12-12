import type { SessionAddress, SessionDirectoryEntry } from "@openducktor/contracts";
import type { WorkflowRoleId as AgentRole } from "@openducktor/workflows";
import { agentSessionIdentityKey } from "../../lib/agent-session-identity";
import type { AgentSessionIdentity } from "../../types/agent-orchestrator";

/**
 * A conversation or context that the Sessions page can open.
 *
 * A task session uses its native ID within the workspace and task. A task target without a
 * session opens the task context and never starts a session. Its optional role opens the view
 * of that role.
 */
export type SessionNavigationTarget =
  | {
      kind: "task_session";
      workspaceId: string;
      taskId: string;
      role: AgentRole;
      identity: AgentSessionIdentity;
    }
  | { kind: "task"; workspaceId: string; taskId: string; role: AgentRole | null }
  | { kind: "workspace_session"; workspaceId: string; sessionId: string }
  | { kind: "workspace_session_draft"; workspaceId: string; draftId: string };

/**
 * One key for a sidebar entry and for the content on screen, so that selection compares one
 * format. A task context has one key for all its roles.
 */
export const sessionNavigationTargetKey = (target: SessionNavigationTarget): string => {
  if (target.kind === "task_session") {
    return `task_session:${target.workspaceId}:${agentSessionIdentityKey(target.identity)}`;
  }
  if (target.kind === "task") return `task:${target.workspaceId}:${target.taskId}`;
  if (target.kind === "workspace_session_draft") {
    return `workspace_session_draft:${target.draftId}`;
  }
  return `workspace_session:${target.workspaceId}:${target.sessionId}`;
};

/**
 * The target that opens the session of a directory entry. The entry names the active session of a
 * runtime handoff chain, so a chip always opens the active session.
 */
export const sessionNavigationTargetOfEntry = (
  entry: Pick<SessionDirectoryEntry, "address" | "runnerId" | "runtimeKind" | "workingDirectory">,
): SessionNavigationTarget => {
  const { address } = entry;
  if (address.kind === "workspace") {
    return {
      kind: "workspace_session",
      workspaceId: address.workspaceId,
      sessionId: address.workspaceSessionId,
    };
  }
  return {
    kind: "task_session",
    workspaceId: address.workspaceId,
    taskId: address.taskId,
    role: address.role,
    identity: {
      runnerId: entry.runnerId,
      externalSessionId: address.externalSessionId,
      runtimeKind: entry.runtimeKind,
      workingDirectory: entry.workingDirectory,
    },
  };
};

/** The address of the session that a target opens, or null for a task or a draft target. */
export const sessionAddressOfNavigationTarget = (
  target: SessionNavigationTarget,
): SessionAddress | null => {
  if (target.kind === "workspace_session") {
    return {
      workspaceId: target.workspaceId,
      kind: "workspace",
      workspaceSessionId: target.sessionId,
    };
  }
  if (target.kind !== "task_session") return null;
  return {
    workspaceId: target.workspaceId,
    kind: "task",
    taskId: target.taskId,
    role: target.role,
    externalSessionId: target.identity.externalSessionId,
  };
};
