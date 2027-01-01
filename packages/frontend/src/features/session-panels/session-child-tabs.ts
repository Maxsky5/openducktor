import type { AgentChatRef, HandoffLink, SideChat } from "@openducktor/contracts";
import { agentSessionScopeForChat } from "@openducktor/core";
import {
  activeSideChatSession,
  childRef,
} from "@openducktor/frontend-core/sessions/side-chat-model";
import { useRuntimeHandoffTranscript } from "@openducktor/frontend-core/sessions/transcript/use-runtime-handoff-transcript";
import { usePanelContentFocus } from "./panel-content-focus";
import {
  agentChatKey,
  matchesAgentSessionIdentity,
  toAgentSessionIdentity,
} from "@openducktor/frontend-core/lib/agent-session-identity";
import { errorMessage } from "@openducktor/frontend-core/lib/errors";
import { useSessionSelector } from "@openducktor/frontend-core/sessions/use-session-selector";
import { sameItems } from "@openducktor/frontend-core/lib/same-items";
import { useStableAgentSessionIdentity } from "@openducktor/frontend-core/lib/use-stable-agent-session-identity";
import { resolveSessionRuntimeScope } from "@openducktor/frontend-core/sessions/agent-orchestrator/support/session-runtime-scope";
import { subagentMessagesOf } from "@openducktor/frontend-core/sessions/session-view/subagent-activity";
import type { SubagentTreeRoot } from "@openducktor/frontend-core/sessions/session-view/use-subagent-tree";
import type { PanelId } from "./panel-tab-kinds";
import { createSessionMessagesState } from "@openducktor/frontend-core/sessions/agent-orchestrator/support/messages";
import {
  hasSideChatContext,
  useSideChats,
  type SideChatRow,
} from "@openducktor/frontend-core/sessions/side-chats";
import { useSubagentPendingInputCounts } from "@openducktor/frontend-core/sessions/transcript/subagent-pending-input-counts";
import type {
  AgentSessionIdentity,
  AgentSessionState,
} from "@openducktor/frontend-core/types/agent-orchestrator";
import { createContext, type ReactNode, use, useCallback, useMemo } from "react";
import { toast } from "sonner";
import {
  findPanelTab,
  openChildPanelTab,
  showUniquePanelTab,
  removePanelEntry,
  replacePanelEntry,
  sideChatEntry,
  type ChildPanelEntry,
  type SessionPanelLayout,
  type SessionPanelOwner,
} from "./session-panel-layout";
import { revealPanelTab, useSessionPanelLayoutStore } from "./session-panel-layout-store";
import { type NativeRow, nativeRows, type SessionChildRow } from "./session-child-rows";

/** The parts of a session that its page reads for the child tabs. Streamed messages change none. */
const selectChildTabsSession = (session: AgentSessionState | null) =>
  session && {
    runtimeProfileId: session.runtimeProfileId,
    selectedModel: session.selectedModel,
    sessionAssociation: session.sessionAssociation,
    hasSideChatContext: hasSideChatContext(session),
  };

/** The parts of a session that its subagent rows read. */
type SubagentRowsSession = AgentSessionIdentity &
  Pick<
    AgentSessionState,
    "messages" | "historyPagination" | "pendingApprovals" | "pendingQuestions"
  >;

const selectSubagentRowsSession = (
  session: AgentSessionState | null,
): SubagentRowsSession | null => {
  if (!session) return null;
  return {
    ...toAgentSessionIdentity(session),
    messages: createSessionMessagesState(
      session.messages.externalSessionId,
      [...subagentMessagesOf(session.messages)],
      session.messages.version,
    ),
    historyPagination: session.historyPagination,
    pendingApprovals: session.pendingApprovals,
    pendingQuestions: session.pendingQuestions,
  };
};

const sameSubagentRowsSession = (
  previous: SubagentRowsSession | null,
  next: SubagentRowsSession | null,
): boolean => {
  if (previous === null || next === null) return previous === next;
  return (
    matchesAgentSessionIdentity(previous, next) &&
    previous.historyPagination === next.historyPagination &&
    previous.pendingApprovals === next.pendingApprovals &&
    previous.pendingQuestions === next.pendingQuestions &&
    sameItems(previous.messages.items, next.messages.items)
  );
};

/** The tab of a row. An OpenDucktor subagent opens as the side chat of its session. */
const childEntryOf = (
  row: SessionChildRow | { sideChat: SideChat },
  parentKey: string,
): ChildPanelEntry => {
  if ("sideChat" in row) return sideChatEntry(row.sideChat.id);
  if (row.target?.subagentId) return sideChatEntry(row.target.subagentId);
  return { kind: "subagent", id: `subagent:${parentKey}:${row.targetKey}`, parentKey, row };
};

export function useSessionChildTabs(
  parent: AgentChatRef | null,
  selectedIdentity: AgentSessionIdentity | null,
  readOnly: boolean,
  links?: readonly HandoffLink[] | undefined,
) {
  const contentFocus = usePanelContentFocus();
  const store = useSessionPanelLayoutStore();
  const identity = useStableAgentSessionIdentity(selectedIdentity);
  const session = useSessionSelector(identity, selectChildTabsSession);
  const parentKey = parent ? agentChatKey(parent) : "";
  const runtimeProfileId = session?.runtimeProfileId;
  const sessionAssociation = session?.sessionAssociation;
  const subagentRoot = useMemo<SubagentTreeRoot | null>(
    () =>
      parent && identity && sessionAssociation
        ? {
            workspaceId: parent.workspaceId,
            parent: {
              ...identity,
              runtimeProfileId,
              sessionScope: resolveSessionRuntimeScope(sessionAssociation),
            },
            chat: parent,
            links,
          }
        : null,
    [identity, links, parent, runtimeProfileId, sessionAssociation],
  );
  const owner = useMemo<SessionPanelOwner | null>(() => {
    if (!parent) return null;
    return parent.kind === "workspace_session"
      ? { kind: "chat", workspaceId: parent.workspaceId, sessionId: parent.sessionId }
      : { kind: "task", workspaceId: parent.workspaceId, taskId: parent.taskId };
  }, [parent]);
  const selection = parent?.kind === "task_session" ? parent.role : "chat";
  /** Shows a tab in its panel and gives it the focus. */
  const reveal = useCallback(
    (
      entryId: string,
      change: (layout: SessionPanelLayout, owner: SessionPanelOwner) => SessionPanelLayout,
    ) => {
      if (!owner) return;
      revealPanelTab(store, owner, entryId, (current) => change(current, owner));
      contentFocus.request(entryId);
    },
    [contentFocus, owner, store],
  );
  const show = useCallback(
    (entry: ChildPanelEntry, panel?: PanelId) =>
      reveal(entry.id, (layout, { kind }) =>
        openChildPanelTab(layout, kind, selection, entry, panel),
      ),
    [reveal, selection],
  );
  const openSubagentsTab = useCallback(
    () =>
      reveal("subagents", (layout, { kind }) =>
        showUniquePanelTab(layout, { ownerKind: kind, selectionKey: selection }, "subagents"),
      ),
    [reveal, selection],
  );
  const open = useCallback(
    (row: SessionChildRow | { sideChat: SideChat }, panel?: PanelId) =>
      show(childEntryOf(row, parentKey), panel),
    [parentKey, show],
  );
  const sideChatIdentity = useMemo(
    () => identity && { ...identity, runtimeProfileId },
    [identity, runtimeProfileId],
  );
  const openSideChat = useCallback((sideChat: SideChat) => open({ sideChat }), [open]);
  const sideChats = useSideChats({
    model: session?.selectedModel,
    parent,
    identity: sideChatIdentity,
    readOnly,
    hasMessages: session?.hasSideChatContext ?? false,
    onOpen: openSideChat,
  });
  const start = useCallback<typeof sideChats.start>(
    async (draft, confirm) => {
      if (!owner || !identity || sideChats.blockedReason) return sideChats.start(draft, confirm);
      const id = `starting:${crypto.randomUUID()}`;
      show({
        id,
        kind: "side_chat",
        sideChatId: null,
        parentKey,
        runtime: {
          runnerId: identity.runnerId,
          runtimeKind: identity.runtimeKind,
          runtimeProfileId,
        },
      });
      let failed = false;
      try {
        await sideChats.start(draft, confirm, (sideChat) => {
          // A reconnect can confirm a submission after the initial request failed.
          if (failed) return open({ sideChat });
          const layout = store.read(owner);
          const pending = findPanelTab(layout, id);
          if (!pending) {
            void sideChats
              .discard(sideChat)
              .catch((error) =>
                toast.error("Could not close side chat", { description: errorMessage(error) }),
              );
            return;
          }
          const entry = sideChatEntry(sideChat.id);
          store.update(owner, (current) => replacePanelEntry(current, pending, entry));
          if (layout.selectedRight[selection] === id) contentFocus.request(entry.id);
        });
      } catch (error) {
        failed = true;
        store.update(owner, (current) => removePanelEntry(current, id));
        throw error;
      }
    },
    [
      contentFocus,
      identity,
      open,
      owner,
      parentKey,
      runtimeProfileId,
      selection,
      show,
      sideChats,
      store,
    ],
  );
  // The panels of the page read these tabs, so keep their identity while nothing changes.
  return useMemo(
    () => ({
      contentFocus,
      parentKey,
      open,
      openSubagentsTab,
      subagentRoot,
      sideChats: { ...sideChats, start },
    }),
    [contentFocus, open, openSubagentsTab, parentKey, sideChats, start, subagentRoot],
  );
}

export type SessionChildTabs = ReturnType<typeof useSessionChildTabs>;
export type ChildSurface = {
  renderChat: (row: SideChatRow) => ReactNode;
  openFile: (
    file: import("@openducktor/frontend-core/sessions/messages/chat-file-link").ChatLinkedFile,
  ) => void;
};
export const ChildSurfaceContext = createContext<ChildSurface | null>(null);
export const ChildTabsContext = createContext<SessionChildTabs | null>(null);
export const useChildTabs = () => use(ChildTabsContext);

export function startSideChat(tabs: SessionChildTabs) {
  void tabs.sideChats
    .start()
    .catch((error) =>
      toast.error("Could not start side chat", { description: errorMessage(error) }),
    );
}

/** The subagents of a side chat, or of an OpenDucktor subagent. */
export const sideChatSubagentRoot = (sideChat: SideChat): SubagentTreeRoot => {
  const { identity, record, links } = activeSideChatSession(sideChat);
  const chat = childRef(sideChat);
  return {
    workspaceId: chat.workspaceId,
    parent: {
      ...identity,
      runtimeProfileId: record.runtimeProfileId,
      sessionScope: agentSessionScopeForChat(chat),
    },
    chat,
    links,
  };
};

const EMPTY_PENDING_APPROVALS: AgentSessionState["pendingApprovals"] = [];
const EMPTY_PENDING_QUESTIONS: AgentSessionState["pendingQuestions"] = [];

/**
 * The direct subagent rows of a session. Call it in the view that shows the rows, not in the page:
 * each change of a subagent renders the caller again.
 */
export function useDirectSubagentRows(root: SubagentTreeRoot | null): NativeRow[] {
  const parent = root?.parent ?? null;
  const session = useSessionSelector(parent, selectSubagentRowsSession, sameSubagentRowsSession);
  const transcript = useRuntimeHandoffTranscript({
    session,
    chat: root?.chat,
    workspaceId: root?.workspaceId ?? null,
    links: root?.links,
    scope: parent?.sessionScope ?? null,
  });
  const pending = useSubagentPendingInputCounts({
    sessionIdentity: parent,
    pendingApprovals: session?.pendingApprovals ?? EMPTY_PENDING_APPROVALS,
    pendingQuestions: session?.pendingQuestions ?? EMPTY_PENDING_QUESTIONS,
  });
  const messages = transcript?.messages.items;
  return useMemo(() => nativeRows(messages, parent, pending), [messages, parent, pending]);
}
