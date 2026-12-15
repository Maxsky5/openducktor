import type { AgentChatRef, SideChat, SubagentLink } from "@openducktor/contracts";
import { agentChatKey } from "./agent-session-ref-key";

/** A delegated session is a used child chat as soon as the server links it. */
export function subagentChat(link: SubagentLink) {
  return {
    ...link,
    id: link.subagentId,
    used: true,
    readOnly: link.readOnly ?? false,
  } satisfies SideChat & { subagentId: string };
}
export type SubagentChat = ReturnType<typeof subagentChat>;
export const isSubagentChat = (chat: SideChat): chat is SubagentChat => "subagentId" in chat;

export function childRef(chat: SideChat): AgentChatRef {
  if (isSubagentChat(chat)) return chat.child;
  const { workspaceId } = chat.parent;
  if (chat.kind === "workspace_session")
    return { workspaceId, kind: chat.kind, sessionId: chat.record.id };
  const first = chat.records.find((record) => record.handoff?.links.length) ?? chat.records[0]!;
  const { runtimeKind, workingDirectory, externalSessionId } = first;
  return {
    workspaceId,
    kind: chat.kind,
    taskId: chat.parent.taskId,
    role: first.role,
    first: { runtimeKind, workingDirectory, externalSessionId },
  };
}

/** Resolve children by their logical parent, including side chats and earlier handoff members. */
export function childTree(owners: Iterable<SideChat>) {
  const byChild = new Map<string, SideChat>();
  const byParent = new Map<string, SideChat[]>();
  for (const chat of owners) {
    byChild.set(agentChatKey(childRef(chat)), chat);
    const key = agentChatKey(chat.parent);
    const children = byParent.get(key) ?? [];
    children.push(chat);
    byParent.set(key, children);
  }
  function root(parent: AgentChatRef) {
    const seen = new Set<string>();
    for (
      let owner = byChild.get(agentChatKey(parent));
      owner;
      owner = byChild.get(agentChatKey(parent))
    ) {
      if (seen.has(owner.id))
        throw new Error("The session has a circular parent link. Check its saved owners.");
      seen.add(owner.id);
      parent = owner.parent;
    }
    return parent;
  }
  function descendants(key: string | null) {
    const queue = key ? [...(byParent.get(key) ?? [])] : [];
    const found = new Set<string>();
    for (const chat of queue) {
      if (found.has(chat.id))
        throw new Error("The session has a circular parent link. Check its saved owners.");
      found.add(chat.id);
      const nested = byParent.get(agentChatKey(childRef(chat)));
      if (nested) queue.push(...nested);
    }
    return queue;
  }
  return { root, descendants, byChild };
}
