import type { AgentSessionIdentity } from "../types/agent-orchestrator";
import {
  REMOTE_SIDE_CHAT_TITLES_CAPABILITY,
  type AgentChatRef,
  type HandoffNativeSession,
  type SideChat,
} from "@openducktor/contracts";
import { createContext, use, useMemo, useSyncExternalStore } from "react";
import { useHostCapability } from "../connection/use-host-capability";
import { useSingleFlightMutation } from "../lib/use-single-flight";
import { useClientConnection } from "../connection/client-connection-react";
import type { AgentChatComposerDraft } from "../drafts/agent-chat-composer-draft";
import { useSideChatInventory } from "../queries/side-chats";
import { AgentMessageQueuesContext } from "./session-contexts";
import { WorkspaceActivityContext } from "../workspace-activity/workspace-activity-context";
import { sideChatIdentity, sideChatRow } from "./side-chat-model";
import { agentChatKey } from "../lib/agent-session-identity";
import { sideChatStarts, startSideChat } from "./side-chat-start";

export { useSideChatInventory } from "../queries/side-chats";
export {
  addSideChatToDraft,
  hasSideChatContext,
  sideChatAddress,
  sideChatIdentity,
  type SideChatRow,
} from "./side-chat-model";

type SideChatOptions = {
  parent: AgentChatRef | null;
  identity: (HandoffNativeSession & AgentSessionIdentity) | null;
  hasMessages: boolean;
  readOnly: boolean;
  onOpen: (sideChat: SideChat) => void;
};

const noSubscription = () => () => {};

export function useSideChats({ parent, identity, hasMessages, readOnly, onOpen }: SideChatOptions) {
  const connection = useClientConnection();
  const inventory = useSideChatInventory(parent);
  const { sideChats, supported, ready, error } = inventory;
  const activity = use(WorkspaceActivityContext);
  const readLive = () =>
    parent
      ? activity?.getSessionLiveSnapshot().statesByWorkspaceId.get(parent.workspaceId)
      : undefined;
  const live = useSyncExternalStore(activity?.subscribe ?? noSubscription, readLive, readLive);
  const queues = use(AgentMessageQueuesContext);
  const key = parent && agentChatKey(parent);
  const starts = sideChatStarts(connection);
  const read = () => key !== null && starts.getState().has(key);
  const starting = useSyncExternalStore(starts.subscribe, read, read);
  const { all, workspaceSideChatIds } = useMemo(() => {
    const all = sideChats
      .filter((chat) => agentChatKey(chat.parent) === key)
      .map((chat) => sideChatRow(chat, live))
      .sort((a, b) => b.lastActivityAt - a.lastActivityAt);
    return {
      all,
      workspaceSideChatIds: new Set(sideChats.map((chat) => chat.id)),
    };
  }, [key, live, sideChats]);

  // A queued first question is still recoverable even though the child is not used yet.
  const readOutstanding = useMemo(() => {
    const unused = all.filter(({ sideChat }) => !sideChat.used);
    let previous = new Set<string>();
    return () => {
      const ids = unused
        .filter(
          ({ sideChat, identity }) =>
            queues?.getQueue({ ...identity, workspaceId: sideChat.parent.workspaceId })?.entries
              .length,
        )
        .map(({ sideChat }) => sideChat.id);
      if (ids.length !== previous.size || ids.some((id) => !previous.has(id)))
        previous = new Set(ids);
      return previous;
    };
  }, [all, queues]);
  const outstanding = useSyncExternalStore(
    queues?.subscribe ?? noSubscription,
    readOutstanding,
    readOutstanding,
  );
  const rows = useMemo(
    () => all.filter(({ sideChat }) => sideChat.used || outstanding.has(sideChat.id)),
    [all, outstanding],
  );

  let blockedReason: string | null = null;
  if (!supported) blockedReason = "This host does not support side chats.";
  else if (readOnly) blockedReason = "Side chats cannot start from a read-only session.";
  else if (!hasMessages || !parent || !identity)
    blockedReason = "Send a first message before you start a side chat.";
  else if (starting) blockedReason = "A side chat is already starting.";
  else if (outstanding.size)
    blockedReason = "Resolve the pending side chat delivery before starting another side chat.";
  else if (error) blockedReason = error.message;
  else if (!ready) blockedReason = "Wait for the side chat list to load.";

  return {
    all,
    rows,
    workspaceSideChatIds,
    supported,
    ready,
    error,
    starting,
    blockedReason,
    start: async (draft?: AgentChatComposerDraft, confirm?: () => void, open = onOpen) => {
      if (blockedReason || !parent || !identity)
        throw new Error(blockedReason ?? "Select a parent session.");
      await startSideChat({
        connection,
        parent,
        expectedActive: identity,
        open,
        draft,
        confirm,
        queues,
      });
    },
    discard: async (chat: SideChat) => {
      if (chat.used) return;
      const { workspaceId } = chat.parent;
      if (queues?.getQueue({ ...sideChatIdentity(chat), workspaceId })?.entries.length) return;
      await connection.host.client.sideChatDiscardUnused({ workspaceId, id: chat.id });
    },
  };
}

export type SideChatScope = ReturnType<typeof useSideChats> | "child" | null;
export const SideChatContext = createContext<SideChatScope>(null);

export function useSideChatTitle(chat: SideChat | undefined) {
  const { host } = useClientConnection();
  const supported = useHostCapability(REMOTE_SIDE_CHAT_TITLES_CAPABILITY);
  const available = supported && !!chat?.used && !chat.readOnly;
  const mutation = useSingleFlightMutation({
    mutationFn: async (change: { action: "rename"; title: string } | { action: "regenerate" }) => {
      if (!available || !chat) throw new Error("Open an editable side chat with a sent message.");
      await host.client.sideChatUpdateTitle({
        workspaceId: chat.parent.workspaceId,
        id: chat.id,
        ...change,
      });
    },
  });
  return {
    available,
    isPending: mutation.isPending,
    error: mutation.error,
    reset: mutation.reset,
    rename: (title: string) => mutation.mutateAsync({ action: "rename", title }),
    regenerate: () => mutation.mutateAsync({ action: "regenerate" }),
  };
}
