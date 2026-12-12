import type { RunnerWorkspaceRef } from "@openducktor/contracts";
import { trimTrailingPathSeparators } from "@openducktor/path-support";
import type { AgentEvent, SessionRef } from "../types/agent-orchestrator";

const SESSION_REF_KEY_SEPARATOR = "|";

const encodeSessionRefKeyPart = (value: string): string => encodeURIComponent(value);

const normalizeSessionRefPath = (value: string): string => trimTrailingPathSeparators(value.trim());

type SessionRuntimeStreamRef = Pick<SessionRef, "runnerId" | "workspaceId" | "runtimeKind">;

/** The key of the checkout of a workspace on one runner. */
export const runnerWorkspaceKey = ({ runnerId, workspaceId }: RunnerWorkspaceRef): string =>
  [encodeSessionRefKeyPart(runnerId), encodeSessionRefKeyPart(workspaceId)].join(
    SESSION_REF_KEY_SEPARATOR,
  );

const agentSessionRuntimeStreamKey = (ref: SessionRuntimeStreamRef): string =>
  [runnerWorkspaceKey(ref), encodeSessionRefKeyPart(ref.runtimeKind)].join(
    SESSION_REF_KEY_SEPARATOR,
  );

export const agentSessionRefKey = ({
  runnerId,
  workspaceId,
  runtimeKind,
  workingDirectory,
  externalSessionId,
}: SessionRef): string =>
  [
    runnerWorkspaceKey({ runnerId, workspaceId }),
    encodeSessionRefKeyPart(runtimeKind),
    encodeSessionRefKeyPart(normalizeSessionRefPath(workingDirectory)),
    encodeSessionRefKeyPart(externalSessionId),
  ].join(SESSION_REF_KEY_SEPARATOR);

export const agentSessionRefsEqual = (first: SessionRef, second: SessionRef): boolean =>
  agentSessionRefKey(first) === agentSessionRefKey(second);

export const agentSessionRefsShareRuntimeStream = (
  first: SessionRuntimeStreamRef,
  second: SessionRuntimeStreamRef,
): boolean => agentSessionRuntimeStreamKey(first) === agentSessionRuntimeStreamKey(second);

export const withAgentSessionRef = <Event extends AgentEvent>(
  sessionRef: SessionRef,
  event: Event,
): Event => ({
  ...event,
  sessionRef,
});
