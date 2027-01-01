import type {
  LiveSubagentRun,
  SubagentRun,
  SubagentLink,
  HandoffLink,
  RuntimeKind,
  RuntimeProfileId,
  SessionAddress,
  SideChat,
} from "@openducktor/contracts";
import { type childTree, hasActiveSubagentDelivery, isSubagentChat } from "@openducktor/core";
import {
  type AgentChatComposerDraft,
  createSessionMentionSegment,
  normalizeComposerDraft,
} from "../drafts/agent-chat-composer-draft";
import {
  agentChatKey,
  agentSessionIdentityKey,
  matchesAgentSessionIdentity,
  handoffLinkIdentities,
  toAgentSessionIdentity,
} from "../lib/agent-session-identity";
import type { AgentSessionIdentity, AgentSessionState } from "../types/agent-orchestrator";
import {
  runnerSessionLiveState,
  type WorkspaceLiveStates,
} from "../workspace-activity/workspace-activity-state";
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
  runnerId: AgentSessionIdentity["runnerId"];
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
        message.role === "user" &&
        (message.meta?.kind !== "user" ||
          (message.meta.state === "read" && !message.meta.unconfirmed)),
    ) ?? false
  );
}

function activeTaskSession(sideChat: Extract<SideChat | SubagentLink, { kind: "task_session" }>) {
  const links = sideChat.records.find((record) => record.handoff?.links.length)?.handoff?.links;
  const last = links?.at(-1);
  const active = last && handoffLinkIdentities(last).to;
  const record = active
    ? sideChat.records.find((entry) => matchesAgentSessionIdentity(entry, active))
    : sideChat.records[0];
  if (!record) throw new Error("The side chat has no active task session. Reload the workspace.");
  return { record, identity: toAgentSessionIdentity(record), links };
}

export function activeSideChatSession(sideChat: SideChat | SubagentLink) {
  if (sideChat.kind === "task_session") return activeTaskSession(sideChat);
  const { record } = sideChat;
  const identity = workspaceSessionIdentity(record);
  if (!identity) throw new Error("The side chat has no runtime session. Reload the workspace.");
  return { record, identity, links: record.handoff?.links };
}

export { childRef, childTree } from "@openducktor/core";

export function sideChatIdentity(sideChat: SideChat): AgentSessionIdentity {
  return activeSideChatSession(sideChat).identity;
}

export function hasActiveDelegation(run: SubagentRun) {
  return (
    ["starting", "active", "waiting", "stopping"].includes(run.status) ||
    hasActiveSubagentDelivery(run)
  );
}

/** Stop crosses delegation links but leaves independent side chats running. */
export function delegationStopTargets(
  runs: readonly LiveSubagentRun[],
  tree: ReturnType<typeof childTree>,
) {
  const targets = new Set<string>();
  for (const { parent, run } of runs) {
    if (
      !hasActiveDelegation(run) &&
      run.status !== "delivery_unknown" &&
      run.status !== "unconfirmed"
    )
      continue;
    let key = agentChatKey(parent);
    while (!targets.has(key)) {
      targets.add(key);
      const owner = tree.byChild.get(key);
      if (!owner || !isSubagentChat(owner)) break;
      key = agentChatKey(owner.parent);
    }
  }
  return targets;
}

export type SubagentAlert = {
  id: string;
  runtimeKind: RuntimeKind;
  title: string;
  label: string;
  open?: () => void;
};

/** Only unanswered requests need a shortcut above the transcript. Outcomes stay on their cards. */
export function delegationAlerts(
  runs: readonly LiveSubagentRun[],
  tree: ReturnType<typeof childTree>,
  onOpen: (chat: SideChat) => void,
) {
  const targets = new Map(Array.from(tree.byChild.values(), (chat) => [chat.id, chat]));
  const byParent = new Map<string, SubagentAlert[]>();
  const pending = new Set<string>();
  for (const { parent, run } of runs) {
    const [input] = run.pendingInput;
    if (!input || pending.has(run.subagentId)) continue;
    const label =
      run.pendingInput.length > 1
        ? `${run.pendingInput.length} requests`
        : input.kind === "question"
          ? "Question"
          : "Approval";
    pending.add(run.subagentId);
    const id = run.subagentId;
    let key = agentChatKey(parent);
    let chat = targets.get(id);
    const seen = new Set<string>();
    while (!seen.has(key)) {
      seen.add(key);
      const target = chat;
      const alerts = byParent.get(key) ?? [];
      const alert: SubagentAlert = {
        id,
        title: run.title,
        runtimeKind: run.model.runtimeKind,
        label,
      };
      if (target) alert.open = () => onOpen(target);
      alerts.push(alert);
      byParent.set(key, alerts);
      const owner = tree.byChild.get(key);
      if (!owner) break;
      chat ??= owner;
      key = agentChatKey(owner.parent);
    }
  }
  return byParent;
}

type Delegation = {
  stopTargets: Set<string>;
  alertsByParent: Map<string, SubagentAlert[]>;
};

const sameAlerts = (
  left: readonly SubagentAlert[],
  right: readonly SubagentAlert[] | undefined,
): boolean =>
  left.length === right?.length &&
  left.every(({ id, title, label, runtimeKind }, index) => {
    const other = right[index]!;
    return (
      id === other.id &&
      title === other.title &&
      label === other.label &&
      runtimeKind === other.runtimeKind
    );
  });

const sameDelegation = (left: Delegation, right: Delegation): boolean =>
  left.stopTargets.size === right.stopTargets.size &&
  left.alertsByParent.size === right.alertsByParent.size &&
  Array.from(left.stopTargets).every((key) => right.stopTargets.has(key)) &&
  Array.from(left.alertsByParent).every(([key, alerts]) =>
    sameAlerts(alerts, right.alertsByParent.get(key)),
  );

/**
 * Reads the stop targets and alerts of the runs of a workspace. The result keeps its identity until
 * one of them changes, so a progress report of a subagent does not render the page that reads it.
 */
export function createDelegationReader(
  tree: ReturnType<typeof childTree>,
  onOpen: (chat: SideChat) => void,
) {
  let last: { runs: readonly LiveSubagentRun[]; delegation: Delegation } | null = null;
  return (runs: readonly LiveSubagentRun[]): Delegation => {
    if (last?.runs === runs) return last.delegation;
    const next: Delegation = {
      stopTargets: delegationStopTargets(runs, tree),
      alertsByParent: delegationAlerts(runs, tree, onOpen),
    };
    const delegation = last && sameDelegation(last.delegation, next) ? last.delegation : next;
    last = { runs, delegation };
    return delegation;
  };
}

export function sideChatAddress(sideChat: SideChat): SessionAddress {
  if (sideChat.kind === "workspace_session")
    return {
      kind: "workspace",
      workspaceId: sideChat.parent.workspaceId,
      workspaceSessionId: sideChat.record.id,
    };
  const { role, externalSessionId } = activeTaskSession(sideChat).record;
  return {
    kind: "task",
    workspaceId: sideChat.parent.workspaceId,
    taskId: sideChat.parent.taskId,
    role,
    externalSessionId,
  };
}

export function sideChatTitle(sideChat: SideChat) {
  return sideChat.kind === "task_session" ? sideChat.title : workspaceSessionTitle(sideChat.record);
}

export function sideChatRow(
  sideChat: SideChat,
  states: WorkspaceLiveStates | undefined,
): SideChatRow {
  const { identity, record, links } = activeSideChatSession(sideChat);
  const live = runnerSessionLiveState(states, identity.runnerId);
  const key = agentSessionIdentityKey(identity);
  const facts = live.kind !== "unknown" ? live.sessions.get(key) : undefined;
  const pendingCount = facts?.pendingInputs.size ?? 0;
  let state: SideChatRow["state"] = "idle";
  if (sideChat.readOnly) state = "archived";
  else if (pendingCount) state = "waiting_for_input";
  else if (
    facts?.activityState === "error" ||
    facts?.fault ||
    (live.kind !== "unknown" && live.faults.has(key))
  )
    state = "failed";
  else if (facts?.activityState === "running" || facts?.activityState === "starting")
    state = "running";
  return {
    sideChat,
    identity,
    links,
    title: sideChatTitle(sideChat),
    runnerId: identity.runnerId,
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
      ? createWorkspaceSessionChatDraftPersistence(
          drafts,
          parent.workspaceId,
          parent.sessionId,
          sideChatIdentity(sideChat).runnerId,
        )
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
