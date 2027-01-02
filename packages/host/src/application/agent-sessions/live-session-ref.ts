import type { AgentSessionLiveRef, WorkspaceSession } from "@openducktor/contracts";

/** Copies the session identity without the additional fields of a control request. */
export const toLiveSessionRef = (ref: AgentSessionLiveRef): AgentSessionLiveRef => ({
  runnerId: ref.runnerId,
  workspaceId: ref.workspaceId,
  runtimeKind: ref.runtimeKind,
  workingDirectory: ref.workingDirectory,
  externalSessionId: ref.externalSessionId,
});

/** The live session of a Workspace Session. Null: no agent started in it. */
export const chatSessionRef = (
  workspaceId: string,
  chat: WorkspaceSession,
): AgentSessionLiveRef | null =>
  chat.externalSessionId
    ? {
        runnerId: chat.runnerId,
        workspaceId,
        runtimeKind: chat.runtimeKind,
        workingDirectory: chat.executionTarget.workingDirectory,
        externalSessionId: chat.externalSessionId,
      }
    : null;

export const liveSessionRefKey = (ref: AgentSessionLiveRef): string =>
  [
    ref.runnerId,
    ref.workspaceId,
    ref.runtimeKind,
    ref.workingDirectory,
    ref.externalSessionId,
  ].join("\u0000");

export const liveSessionRefsEqual = (
  left: AgentSessionLiveRef,
  right: AgentSessionLiveRef,
): boolean => liveSessionRefKey(left) === liveSessionRefKey(right);
