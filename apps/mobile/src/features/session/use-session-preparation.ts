import { useHostClient } from "@openducktor/frontend-core/connection/client-connection-react";
import {
  useChatSessionPreparation,
  useTaskReattach,
} from "@openducktor/frontend-core/sessions/composer/use-chat-session-preparation";
import { useAgentSessionsContext } from "@openducktor/frontend-core/sessions/session-contexts";
import { startWorkspaceSessionRuntime } from "@openducktor/frontend-core/workspace-sessions/create/launch-workspace-session";
import { useQueryClient } from "@tanstack/react-query";
import { useCallback } from "react";
import { useScreenOpening } from "@/navigation/screen-settled";
import type { SessionTarget } from "./session-target";

/**
 * Attaches the open session to its live runtime, as desktop does when it selects a session. A
 * task session reattaches; a chat starts or reuses its runtime session. A Read-only Session View
 * sends no command.
 */
export function useSessionPreparation(
  target: SessionTarget,
  enabled: boolean,
): { ready: boolean; error: string | null } {
  const host = useHostClient();
  const store = useAgentSessionsContext();
  const queryClient = useQueryClient();
  const { workspace, identity, owner } = target;
  const { workspaceId } = workspace;
  const chatId = owner.kind === "chat" ? owner.record.id : null;
  const chatArchived = owner.kind === "chat" && owner.record.archivedAt !== null;
  const taskId = owner.kind === "task" ? owner.taskId : null;
  const role = owner.kind === "task" ? owner.role : null;
  const reattach = useTaskReattach({ workspaceId, identity, taskId, role });
  const opening = useScreenOpening();
  const prepare = useCallback(async (): Promise<void> => {
    const attach =
      chatId === null
        ? reattach()
        : startWorkspaceSessionRuntime({
            host,
            store,
            queryClient,
            workspace: { workspaceId },
            sessionId: chatId,
          });
    // The result renders the whole session screen, so it waits for the end of the slide.
    await attach.finally(() => opening);
  }, [chatId, host, opening, queryClient, reattach, store, workspaceId]);
  return useChatSessionPreparation({
    workspaceId,
    identity,
    targetKey: JSON.stringify([workspaceId, target.sessionKey, chatId, taskId, role]),
    enabled: enabled && !target.readOnly && !chatArchived && owner.kind !== "none",
    prepare,
  });
}
