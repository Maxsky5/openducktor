import type { SubagentRun } from "@openducktor/contracts";
import { useMemo } from "react";
import { agentChatKey } from "../../lib/agent-session-identity";
import type { SubagentChat } from "../../queries/subagents";
import type { AgentChatMessage } from "../../types/agent-orchestrator";
import { useAgentSession } from "../session-store-hooks";
import { useSessionMentionScope } from "../composer/session-mentions";
import { activeSideChatSession } from "../side-chat-model";
import { useChatSubagentRuns } from "../subagent-live";
import { toAgentChatTranscriptSession } from "../transcript/agent-chat-transcript-session";
import { useRuntimeHandoffTranscript } from "../transcript/use-runtime-handoff-transcript";

/** The child's own prompts include earlier handoff members. Nested cards belong to other runs. */
export function childRuns(
  subagentId: string,
  messages: readonly AgentChatMessage[],
  live: readonly SubagentRun[],
) {
  const prompts = new Map<string, string>();
  const byId = new Map<string, SubagentRun>();
  const userText = new Map<string, string>();
  for (const { id, role, content, meta } of messages) {
    if (role !== "user") continue;
    userText.set(id, content);
    const run = meta?.kind === "user" && meta.delegatedRun;
    if (run && run.subagentId === subagentId) {
      byId.set(run.runId, run);
      prompts.set(run.runId, content);
    }
  }
  for (const run of live) if (run.subagentId === subagentId) byId.set(run.runId, run);
  return [...byId.values()]
    .sort((a, b) => Date.parse(a.startedAt) - Date.parse(b.startedAt))
    .map((run, index) => ({
      run,
      number: index + 1,
      prompt: prompts.get(run.runId) ?? (run.promptMessageId && userText.get(run.promptMessageId)),
    }))
    .reverse();
}

export function useChildRuns(chat: SubagentChat) {
  const { identity, links } = useMemo(() => activeSideChatSession(chat), [chat]);
  const scope = { runnerId: identity.runnerId, workspaceId: chat.parent.workspaceId };
  const runs = useChatSubagentRuns(scope, agentChatKey(chat.parent));
  const session = useAgentSession(identity);
  const active = useMemo(() => session && toAgentChatTranscriptSession(session), [session]);
  const transcript = useRuntimeHandoffTranscript({
    session: active,
    links,
    workspaceId: scope.workspaceId,
    scope:
      session && session.sessionAssociation.kind !== "unbound" ? session.sessionAssociation : null,
  });
  const messages = transcript?.messages.items;
  const details = useMemo(
    () => childRuns(chat.subagentId, messages ?? [], runs),
    [chat.subagentId, messages, runs],
  );
  const modelScope = useSessionMentionScope(
    scope.workspaceId,
    null,
    identity.workingDirectory,
    identity.runnerId,
  );
  return { scope, details, modelScope };
}
