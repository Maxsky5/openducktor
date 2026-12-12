import type { AgentChatRef, SideChat } from "@openducktor/contracts";
import { useClientConnection } from "@openducktor/frontend-core/connection/client-connection-react";
import { errorMessage } from "@openducktor/frontend-core/lib/errors";
import { hasSideChatContext, useSideChats } from "@openducktor/frontend-core/sessions/side-chats";
import type { AgentSessionTranscriptTarget } from "@openducktor/frontend-core/sessions/transcript/agent-session-transcript-target";
import { usePreventRemove } from "expo-router";
import { createContext, use, useCallback, useEffect, useEffectEvent, useState } from "react";
import { blurFocusedField } from "@/ui/keyboard-dismiss";
import { useSessionTarget } from "./session-target";
import { useSessionSelector } from "./use-session-selector";

export type SubagentViewTarget = AgentSessionTranscriptTarget & { title?: string };
type Child =
  | { kind: "side_chat"; id: string }
  | { kind: "subagent"; target: AgentSessionTranscriptTarget; title: string };

export type ChildNavigation = {
  openSideChat: (chat: SideChat) => void;
  openSubagent: (target: SubagentViewTarget) => void;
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
  initialSideChatId: string | undefined,
  taskClosed: boolean,
  wide: boolean,
) {
  const { identity, owner, readOnly, runtimeProfileId } = useSessionTarget();
  const { feedback } = useClientConnection();
  const [child, setChild] = useState<Child | null>(() =>
    initialSideChatId ? { kind: "side_chat", id: initialSideChatId } : null,
  );
  const openSideChat = useCallback((chat: SideChat) => {
    blurFocusedField();
    setChild({ kind: "side_chat", id: chat.id });
  }, []);
  const openSubagent = useCallback(({ title, ...target }: SubagentViewTarget) => {
    blurFocusedField();
    setChild({ kind: "subagent", target, title: title ?? "Subagent" });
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
  const close = useCallback(() => {
    blurFocusedField();
    setChild(null);
  }, []);
  const id = child?.kind === "side_chat" ? child.id : null;
  const row = sideChats.all.find((entry) => entry.sideChat.id === id);
  const discardUnused = useEffectEvent((previousId: string) => {
    const chat = sideChats.all.find((entry) => entry.sideChat.id === previousId)?.sideChat;
    if (chat && !chat.used) {
      void sideChats.discard(chat).catch((cause: unknown) => {
        feedback.show("error", "Could not discard the unused side chat.", {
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
    close();
    if (data.action.type !== "POP" && data.action.type !== "GO_BACK") repeat();
  });
  return {
    child,
    row,
    fullScreen,
    parentReadOnly,
    sideChats,
    navigation: { openSideChat, openSubagent, close },
  };
}
