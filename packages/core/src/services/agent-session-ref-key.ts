import type { AgentChatRef, RunnerWorkspaceRef } from "@openducktor/contracts";
import { trimTrailingPathSeparators } from "@openducktor/path-support";
import type { AgentEvent, SessionRef } from "../types/agent-orchestrator";

const SESSION_REF_KEY_SEPARATOR = "|";

const normalizeSessionRefPath = (value: string): string => trimTrailingPathSeparators(value.trim());

/** The key of a conversation. It stays the same across runtime handoffs. */
export function agentChatKey(parent: AgentChatRef) {
  return JSON.stringify(
    parent.kind === "workspace_session"
      ? [parent.workspaceId, parent.sessionId]
      : [
          parent.workspaceId,
          parent.taskId,
          parent.role,
          parent.first.runtimeKind,
          parent.first.externalSessionId,
          normalizeSessionRefPath(parent.first.workingDirectory),
        ],
  );
}

type SessionRuntimeStreamRef = Pick<SessionRef, "runnerId" | "workspaceId" | "runtimeKind">;

/** The key of the checkout of a workspace on one runner. */
export const runnerWorkspaceKey = ({ runnerId, workspaceId }: RunnerWorkspaceRef): string =>
  [encodeURIComponent(runnerId), encodeURIComponent(workspaceId)].join(SESSION_REF_KEY_SEPARATOR);

export const agentSessionRefKey = ({
  runnerId,
  workspaceId,
  runtimeKind,
  workingDirectory,
  externalSessionId,
}: SessionRef): string =>
  [
    runnerWorkspaceKey({ runnerId, workspaceId }),
    encodeURIComponent(runtimeKind),
    encodeURIComponent(normalizeSessionRefPath(workingDirectory)),
    encodeURIComponent(externalSessionId),
  ].join(SESSION_REF_KEY_SEPARATOR);

export const agentSessionRefsEqual = (first: SessionRef, second: SessionRef): boolean =>
  agentSessionRefKey(first) === agentSessionRefKey(second);

export const agentSessionRefsShareRuntimeStream = (
  first: SessionRuntimeStreamRef,
  second: SessionRuntimeStreamRef,
): boolean =>
  first.runnerId === second.runnerId &&
  first.workspaceId === second.workspaceId &&
  first.runtimeKind === second.runtimeKind;

export const withAgentSessionRef = <Event extends AgentEvent>(
  sessionRef: SessionRef,
  event: Event,
): Event => ({
  ...event,
  sessionRef,
});
