import type { SideChat } from "@openducktor/contracts";
import { agentSessionIdentityKey } from "../../../lib/agent-session-identity";
import type { AgentSessionState } from "../../../types/agent-orchestrator";
import {
  type AgentSessionCollection,
  areAgentSessionStatesEquivalent,
} from "../../agent-session-collection";
import { toPersistedSessionView } from "../support/persistence";
import { rebuildProjectedPendingInput } from "./agent-session-live-projection";
import { projectWorkspaceSessionRecord } from "./workspace-session-records";

/** An event only replaces its own linked records. A complete inventory replaces all of them. */
export function applySideChatRecords(
  current: AgentSessionCollection,
  sideChats: readonly SideChat[],
  workspaceId: string,
  changedId?: string,
): AgentSessionCollection {
  let next: Map<string, AgentSessionState> | undefined;
  const retained = new Set<string>();
  const retain = (key: string, session: AgentSessionState) => {
    retained.add(key);
    const existing = (next ?? current).get(key);
    if (existing && areAgentSessionStatesEquivalent(existing, session)) return;
    next ??= new Map(current);
    next.set(key, session);
  };

  for (const chat of sideChats) {
    if (chat.kind === "workspace_session") {
      const session = projectWorkspaceSessionRecord(next ?? current, chat.record, workspaceId);
      if (session) retain(agentSessionIdentityKey(session), { ...session, sideChatId: chat.id });
    } else if (chat.parent.kind === "task_session") {
      for (const record of chat.records) {
        const key = agentSessionIdentityKey(record);
        const session = toPersistedSessionView({
          workspaceId,
          taskId: chat.parent.taskId,
          record,
          current: (next ?? current).get(key),
        });
        retain(key, { ...session, title: chat.title, sideChatId: chat.id });
      }
    }
  }
  for (const [key, session] of current) {
    if (
      session.sideChatId !== undefined &&
      (changedId === undefined || changedId === session.sideChatId) &&
      !retained.has(key)
    ) {
      next ??= new Map(current);
      next.delete(key);
    }
  }
  return next ? rebuildProjectedPendingInput(next) : current;
}
