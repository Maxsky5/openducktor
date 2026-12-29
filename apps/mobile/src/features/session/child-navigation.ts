import { sideChatTitle } from "@openducktor/frontend-core/sessions/side-chat-model";
import type { AgentChatRef, SessionDirectoryEntry, SideChat } from "@openducktor/contracts";
import {
  agentChatKey,
  matchesAgentSessionIdentity,
} from "@openducktor/frontend-core/lib/agent-session-identity";
import { useClientConnection } from "@openducktor/frontend-core/connection/client-connection-react";
import { errorMessage } from "@openducktor/frontend-core/lib/errors";
import { hasSideChatContext, useSideChats } from "@openducktor/frontend-core/sessions/side-chats";
import { useSubagentHistoryPreload } from "@openducktor/frontend-core/sessions/readonly-transcript/use-subagent-history-preload";
import type { AgentSessionTranscriptTarget } from "@openducktor/frontend-core/sessions/transcript/agent-session-transcript-target";
import { usePreventRemove, useRouter } from "expo-router";
import {
  createContext,
  use,
  useCallback,
  useEffect,
  useEffectEvent,
  useMemo,
  useState,
} from "react";
import { blurFocusedField } from "@/ui/keyboard-dismiss";
import { useSessionTarget } from "./session-target";
import { useSessionSelector } from "@openducktor/frontend-core/sessions/use-session-selector";

export type SubagentViewTarget = AgentSessionTranscriptTarget & { title?: string };
type Child =
  | { kind: "side_chat"; id: string }
  | { kind: "subagent"; target: AgentSessionTranscriptTarget; title: string };

const routeChild = (id: string | undefined): Child | null =>
  id ? { kind: "side_chat", id } : null;

export type ChildNavigation = {
  openSideChat: (chat: SideChat) => void;
  openLinkedChild: (root: SessionDirectoryEntry, id: string) => boolean;
  openSubagent: (target: SubagentViewTarget) => void;
  /** Starts the history read of a child when the finger touches its row. */
  preload: (target: AgentSessionTranscriptTarget) => void;
  close: () => void;
};

export const ChildNavigationContext = createContext<ChildNavigation | null>(null);
export function useChildNavigation(): ChildNavigation {
  const value = use(ChildNavigationContext);
  if (!value) throw new Error("Open a child from its parent session.");
  return value;
}

export function useSessionChildren(
  parent: AgentChatRef | null,
  routeSideChatId: string | undefined,
  taskClosed: boolean,
  wide: boolean,
) {
  const router = useRouter();
  const { identity, owner, readOnly, runtimeProfileId, workspace } = useSessionTarget();
  const preload = useSubagentHistoryPreload(workspace.workspaceId);
  const { feedback } = useClientConnection();
  const [routeId, setRouteId] = useState(routeSideChatId);
  const [child, setChild] = useState(() => routeChild(routeSideChatId));
  if (routeId !== routeSideChatId) {
    setRouteId(routeSideChatId);
    setChild(routeChild(routeSideChatId));
  }
  const openSideChat = useCallback(({ id }: Pick<SideChat, "id">) => {
    blurFocusedField();
    setChild({ kind: "side_chat", id });
  }, []);
  const openLinkedChild = useCallback(
    (root: SessionDirectoryEntry, id: string) => {
      if (
        root.address.workspaceId !== parent?.workspaceId ||
        !matchesAgentSessionIdentity(identity, root)
      )
        return false;
      openSideChat({ id });
      return true;
    },
    [identity, openSideChat, parent?.workspaceId],
  );
  const openSubagent = useCallback(({ title, subagentId, ...target }: SubagentViewTarget) => {
    blurFocusedField();
    setChild(
      subagentId
        ? { kind: "side_chat", id: subagentId }
        : { kind: "subagent", target, title: title ?? "Subagent" },
    );
  }, []);
  const parentReadOnly =
    readOnly || taskClosed || (owner.kind === "chat" && owner.record.archivedAt !== null);
  const hasMessages = useSessionSelector(identity, hasSideChatContext);
  const sideChats = useSideChats({
    parent,
    identity: { ...identity, runtimeProfileId },
    hasMessages,
    readOnly: parentReadOnly,
    onOpen: openSideChat,
  });
  const id = child?.kind === "side_chat" ? child.id : null;
  const row = sideChats.all.find((entry) => entry.sideChat.id === id);
  const previous = row && sideChats.tree.byChild.get(agentChatKey(row.sideChat.parent));
  const previousTitle = previous ? sideChatTitle(previous) : null;
  const previousId = previous?.id;
  const close = useCallback(() => {
    blurFocusedField();
    if (routeSideChatId) router.setParams({ sideChatId: previousId });
    setChild(routeChild(previousId));
  }, [previousId, routeSideChatId, router]);
  const discardUnused = useEffectEvent((previousId: string) => {
    const chat = sideChats.all.find((entry) => entry.sideChat.id === previousId)?.sideChat;
    if (chat && !chat.used) {
      void sideChats.discard(chat).catch((cause: unknown) => {
        feedback.show("error", "Could not discard side chat", {
          description: errorMessage(cause),
        });
      });
    }
  });
  useEffect(() => {
    if (id) return () => discardUnused(id);
  }, [id]);

  // Back from a phone child returns to its parent. Replacements (including links) still navigate.
  const fullScreen = !wide && child !== null;
  usePreventRemove(fullScreen, ({ data, repeat }) => {
    if (data.action.type === "POP" || data.action.type === "GO_BACK") close();
    else repeat();
  });
  return {
    child,
    row,
    previousTitle,
    fullScreen,
    parentReadOnly,
    sideChats,
    navigation: useMemo(
      () => ({ openSideChat, openLinkedChild, openSubagent, preload, close }),
      [openSideChat, openLinkedChild, openSubagent, preload, close],
    ),
  };
}
