import type {
  AgentChatRef,
  HandoffLink,
  RuntimeKind,
  RuntimeProfileId,
  SessionAddress,
  SideChat,
} from "@openducktor/contracts";
import {
  type AgentChatComposerDraft,
  createSessionMentionSegment,
  normalizeComposerDraft,
} from "../drafts/agent-chat-composer-draft";
import {
  agentSessionIdentityKey,
  matchesAgentSessionIdentity,
  handoffLinkIdentities,
  toAgentSessionIdentity,
} from "../lib/agent-session-identity";
import { normalizeWorkingDirectory } from "../lib/working-directory";
import type { AgentSessionIdentity, AgentSessionState } from "../types/agent-orchestrator";
import type { WorkspaceSessionLiveState } from "../workspace-activity/workspace-activity-state";
import {
  workspaceSessionIdentity,
  workspaceSessionTitle,
} from "./agent-orchestrator/session-read-model/workspace-session-records";
import type { AgentChatDraftStore } from "../drafts/agent-chat-draft-store";
import { createAgentStudioChatDraftPersistence } from "./composer/agent-studio-chat-draft";
import { createWorkspaceSessionChatDraftPersistence } from "./composer/workspace-session-chat-draft";

export type SideChatRow = {
  sideChat: SideChat;
  identity: AgentSessionIdentity;
  links: readonly HandoffLink[] | undefined;
  title: string;
  runtimeKind: RuntimeKind;
  runtimeProfileId?: RuntimeProfileId | undefined;
  pendingCount: number;
  state: "running" | "waiting_for_input" | "idle" | "failed" | "archived";
  lastActivityAt: number;
};

export function hasSideChatContext(session: AgentSessionState | null) {
  return (
    session?.messages.items.some(
      (message) =>
        message.role === "user" && (message.meta?.kind !== "user" || message.meta.state === "read"),
    ) ?? false
  );
}

export function sideChatParentKey(parent: AgentChatRef) {
  return JSON.stringify(
    parent.kind === "workspace_session"
      ? [parent.workspaceId, parent.sessionId]
      : [
          parent.workspaceId,
          parent.taskId,
          parent.role,
          parent.first.runtimeKind,
          parent.first.externalSessionId,
          normalizeWorkingDirectory(parent.first.workingDirectory),
        ],
  );
}

function activeTaskSession(sideChat: Extract<SideChat, { kind: "task_session" }>) {
  const links = sideChat.records.find((record) => record.handoff?.links.length)?.handoff?.links;
  const last = links?.at(-1);
  const active = last && handoffLinkIdentities(last).to;
  const record = active
    ? sideChat.records.find((entry) => matchesAgentSessionIdentity(entry, active))
    : sideChat.records[0];
  if (!record) throw new Error("The side chat has no active task session. Reload the workspace.");
  return { record, identity: toAgentSessionIdentity(record), links };
}

function activeSideChatSession(sideChat: SideChat) {
  if (sideChat.kind === "task_session") return activeTaskSession(sideChat);
  const { record } = sideChat;
  const identity = workspaceSessionIdentity(record);
  if (!identity) throw new Error("The side chat has no runtime session. Reload the workspace.");
  return { record, identity, links: record.handoff?.links };
}

export function sideChatIdentity(sideChat: SideChat): AgentSessionIdentity {
  return activeSideChatSession(sideChat).identity;
}

export function sideChatAddress(sideChat: SideChat): SessionAddress {
  const { parent } = sideChat;
  if (sideChat.kind === "workspace_session")
    return {
      kind: "workspace",
      workspaceId: parent.workspaceId,
      workspaceSessionId: sideChat.record.id,
    };
  if (parent.kind !== "task_session") throw new Error("The side chat has no parent task.");
  const { role, externalSessionId } = activeTaskSession(sideChat).record;
  return {
    kind: "task",
    workspaceId: parent.workspaceId,
    taskId: parent.taskId,
    role,
    externalSessionId,
  };
}

export function sideChatTitle(sideChat: SideChat) {
  return sideChat.kind === "task_session" ? sideChat.title : workspaceSessionTitle(sideChat.record);
}

export function sideChatRow(
  sideChat: SideChat,
  live: WorkspaceSessionLiveState | undefined,
): SideChatRow {
  const { identity, record, links } = activeSideChatSession(sideChat);
  const key = agentSessionIdentityKey(identity);
  const facts = live?.kind !== "unknown" ? live?.sessions.get(key) : undefined;
  const pendingCount = facts?.pendingInputs.size ?? 0;
  let state: SideChatRow["state"] = "idle";
  if (sideChat.readOnly) state = "archived";
  else if (pendingCount) state = "waiting_for_input";
  else if (
    facts?.activityState === "error" ||
    facts?.fault ||
    (live?.kind !== "unknown" && live?.faults.has(key))
  )
    state = "failed";
  else if (facts?.activityState === "running" || facts?.activityState === "starting")
    state = "running";
  return {
    sideChat,
    identity,
    links,
    title: sideChatTitle(sideChat),
    runtimeKind: identity.runtimeKind,
    runtimeProfileId: record.runtimeProfileId,
    pendingCount,
    state,
    lastActivityAt:
      record.lastActivityAt ??
      ("createdAt" in record ? record.createdAt : Date.parse(record.startedAt)),
  };
}

export async function addSideChatToDraft(
  sideChat: SideChat,
  drafts: AgentChatDraftStore,
): Promise<void> {
  if (!sideChat.used || sideChat.readOnly)
    throw new Error("Select a used side chat of an editable session.");
  const { parent } = sideChat;
  const persistence =
    parent.kind === "workspace_session"
      ? createWorkspaceSessionChatDraftPersistence(drafts, parent.workspaceId, parent.sessionId)
      : createAgentStudioChatDraftPersistence({
          drafts,
          workspaceId: parent.workspaceId,
          taskId: parent.taskId,
          session: { ...parent.first, runnerId: sideChatIdentity(sideChat).runnerId },
        });
  const segment = createSessionMentionSegment(sideChatAddress(sideChat), sideChatTitle(sideChat));
  if (
    !persistence?.updateExternal?.((draft) =>
      normalizeComposerDraft({ ...draft, segments: [...draft.segments, segment] }),
    )
  ) {
    throw new Error("Open an editable parent draft to add the side chat.");
  }
  await persistence.flush();
}

/** A missing command is distinct from an empty question. Keep chips and attachments intact. */
export function sideChatQuestion(draft: AgentChatComposerDraft): AgentChatComposerDraft | null {
  for (const [index, segment] of draft.segments.entries()) {
    if (segment.kind === "text" && !segment.text.trim()) continue;
    const rest = draft.segments.slice(index + 1);
    if (segment.kind === "slash_command" && segment.command.trigger.toLowerCase() === "side") {
      const first = rest[0];
      if (first?.kind === "text") rest[0] = { ...first, text: first.text.trimStart() };
    } else if (segment.kind === "text" && /^\s*\/side(?=\s|$)/i.test(segment.text)) {
      rest.unshift({ ...segment, text: segment.text.replace(/^\s*\/side\s*/i, "") });
    } else return null;
    return normalizeComposerDraft({ ...draft, segments: rest });
  }
  return null;
}
