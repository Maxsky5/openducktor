import { toAgentChatTranscriptSession } from "@openducktor/frontend-core/sessions/transcript/agent-chat-transcript-session";
import { workspaceSessionTitle } from "@openducktor/frontend-core/sessions/agent-orchestrator/session-read-model/workspace-session-records";
import { useTaskRuntimeHandoff } from "@openducktor/frontend-core/sessions/send/use-task-runtime-handoff";
import { useRuntimeHandoffTranscript } from "@openducktor/frontend-core/sessions/transcript/use-runtime-handoff-transcript";
import type { AgentSessionState } from "@openducktor/frontend-core/types/agent-orchestrator";
import type { AgentChatRef } from "@openducktor/contracts";
import { useMemo } from "react";
import { useSessionRoute } from "./session-target";

/** The chat of the session and its runtime handoffs. */
export function useSessionChat() {
  const { target } = useSessionRoute();
  const { identity, owner } = target;
  const { workspaceId } = target.workspace;
  const taskHandoff = useTaskRuntimeHandoff(
    owner.kind === "task"
      ? {
          workspaceId,
          taskId: owner.taskId,
          role: owner.role,
        }
      : null,
    identity,
  );
  const chat: AgentChatRef | null | undefined =
    owner.kind === "chat"
      ? { workspaceId, kind: "workspace_session", sessionId: owner.record.id }
      : taskHandoff?.chat;
  const links = owner.kind === "chat" ? owner.record.handoff?.links : taskHandoff?.links;
  return { chat: chat ?? null, links };
}

/** Both the transcript and its Subagents sheet include earlier runtime segments. */
export function useSessionTranscript(session: AgentSessionState | null) {
  const { target, archive } = useSessionRoute();
  const { owner, sessionScope } = target;
  const { workspaceId } = target.workspace;
  const chatTitle = owner.kind === "chat" ? workspaceSessionTitle(owner.record) : null;
  const baseSession = useMemo(() => {
    const transcriptSession = archive
      ? archive.session
      : session && toAgentChatTranscriptSession(session);
    if (!transcriptSession) return null;
    return chatTitle ? { ...transcriptSession, title: chatTitle } : transcriptSession;
  }, [archive, chatTitle, session]);
  const { chat, links } = useSessionChat();
  return useRuntimeHandoffTranscript({
    session: baseSession,
    chat,
    workspaceId,
    scope: sessionScope,
    links,
  });
}
