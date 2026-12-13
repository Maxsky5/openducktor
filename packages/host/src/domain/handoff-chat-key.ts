import type { AgentChatRef } from "@openducktor/contracts";

/** Stable across profile, repository path and active native session changes. */
export const handoffChatKey = (chat: AgentChatRef) =>
  JSON.stringify(
    chat.kind === "workspace_session"
      ? { workspaceId: chat.workspaceId, kind: chat.kind, sessionId: chat.sessionId }
      : {
          workspaceId: chat.workspaceId,
          kind: chat.kind,
          taskId: chat.taskId,
          role: chat.role,
          first: {
            runtimeKind: chat.first.runtimeKind,
            workingDirectory: chat.first.workingDirectory,
            externalSessionId: chat.first.externalSessionId,
          },
        },
  );
