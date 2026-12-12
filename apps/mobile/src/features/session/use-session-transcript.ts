import { toAgentChatTranscriptSession } from "@openducktor/frontend-core/sessions/transcript/agent-chat-transcript-session";
import { workspaceSessionTitle } from "@openducktor/frontend-core/sessions/agent-orchestrator/session-read-model/workspace-session-records";
import { useTaskRuntimeHandoff } from "@openducktor/frontend-core/sessions/send/use-task-runtime-handoff";
import { useRuntimeHandoffTranscript } from "@openducktor/frontend-core/sessions/transcript/use-runtime-handoff-transcript";
import type { AgentSessionState } from "@openducktor/frontend-core/types/agent-orchestrator";
import { useMemo } from "react";
import { useSessionTarget } from "./session-target";

/** Both the transcript and its Subagents sheet include earlier runtime segments. */
export function useSessionTranscript(session: AgentSessionState | null) {
  const target = useSessionTarget();
  const { identity, owner, sessionScope } = target;
  const { workspaceId } = target.workspace;
  const chatTitle = owner.kind === "chat" ? workspaceSessionTitle(owner.record) : null;
  const baseSession = useMemo(() => {
    if (!session) return null;
    const transcriptSession = toAgentChatTranscriptSession(session);
    return chatTitle ? { ...transcriptSession, title: chatTitle } : transcriptSession;
  }, [chatTitle, session]);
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
  return useRuntimeHandoffTranscript({
    session: baseSession,
    workspaceId,
    scope: sessionScope,
    links: owner.kind === "chat" ? owner.record.handoff?.links : taskHandoff?.links,
  });
}
