import type { AgentChatRef, HandoffLink, SideChat } from "@openducktor/contracts";
import { useRuntimeHandoffTranscript } from "@openducktor/frontend-core/sessions/transcript/use-runtime-handoff-transcript";
import { usePanelContentFocus } from "./panel-content-focus";
import { agentChatKey } from "@openducktor/frontend-core/lib/agent-session-identity";
import { errorMessage } from "@openducktor/frontend-core/lib/errors";
import { useAgentSessionSelector } from "@openducktor/frontend-core/sessions/session-store-hooks";
import { sameItems } from "@openducktor/frontend-core/lib/same-items";
import { useStableAgentSessionIdentity } from "@openducktor/frontend-core/lib/use-stable-agent-session-identity";
import { resolveSessionRuntimeScope } from "@openducktor/frontend-core/sessions/agent-orchestrator/support/session-runtime-scope";
import type { SubagentTreeRoot } from "@openducktor/frontend-core/sessions/session-view/use-subagent-tree";
import type { AgentSessionTranscriptTarget } from "@openducktor/frontend-core/sessions/transcript/agent-session-transcript-target";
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
import { nativeRows, type SessionChildRow } from "./session-child-rows";

/** The parts of a session that its subagent rows and side chats read. */
type ChildRowsSession = Pick<
  AgentSessionState,
  | "runnerId"
  | "externalSessionId"
  | "runtimeKind"
  | "workingDirectory"
  | "messages"
  | "pendingApprovals"
  | "pendingQuestions"
  | "runtimeProfileId"
  | "selectedModel"
  | "sessionAssociation"
>;

type ChildTabsSession = ChildRowsSession & { hasSideChatContext: boolean };

/**
 * The session as the child tabs read it, with only its subagent messages. The page that shows the
 * tabs then renders again for a new or changed subagent, not for each streamed part or status.
 */
const selectChildTabsSession = (session: AgentSessionState | null): ChildTabsSession | null => {
  if (!session) return null;
  const subagents = session.messages.items.filter((message) => message.meta?.kind === "subagent");
  return {
    runnerId: session.runnerId,
    externalSessionId: session.externalSessionId,
    runtimeKind: session.runtimeKind,
    workingDirectory: session.workingDirectory,
    messages: createSessionMessagesState(
      session.messages.externalSessionId,
      subagents,
      session.messages.version,
    ),
    pendingApprovals: session.pendingApprovals,
    pendingQuestions: session.pendingQuestions,
    runtimeProfileId: session.runtimeProfileId,
    selectedModel: session.selectedModel,
    sessionAssociation: session.sessionAssociation,
    hasSideChatContext: hasSideChatContext(session),
  };
};

const sameChildTabsSession = (
  previous: ChildTabsSession | null,
  next: ChildTabsSession | null,
): boolean => {
  if (previous === null || next === null) return previous === next;
  return (
    previous.runnerId === next.runnerId &&
    previous.externalSessionId === next.externalSessionId &&
    previous.runtimeKind === next.runtimeKind &&
    previous.workingDirectory === next.workingDirectory &&
    previous.pendingApprovals === next.pendingApprovals &&
    previous.pendingQuestions === next.pendingQuestions &&
    previous.runtimeProfileId === next.runtimeProfileId &&
    previous.selectedModel === next.selectedModel &&
    previous.sessionAssociation === next.sessionAssociation &&
    previous.hasSideChatContext === next.hasSideChatContext &&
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
  identity: AgentSessionIdentity | null,
  readOnly: boolean,
  links?: readonly HandoffLink[] | undefined,
) {
  const contentFocus = usePanelContentFocus();
  const store = useSessionPanelLayoutStore();
  const session = useAgentSessionSelector(identity, selectChildTabsSession, sameChildTabsSession);
  const parentKey = parent ? agentChatKey(parent) : "";
  const { rows, parent: subagentParent } = useSessionSubagentSource(session, parent, links);
  const subagentRoot = useMemo<SubagentTreeRoot | null>(
    () =>
      parent && subagentParent
        ? { workspaceId: parent.workspaceId, parent: subagentParent, chat: parent, links }
        : null,
    [links, parent, subagentParent],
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
  const runtimeProfileId = session?.runtimeProfileId;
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
      nativeRows: rows,
    }),
    [contentFocus, open, openSubagentsTab, parentKey, rows, sideChats, start, subagentRoot],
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

export function useSessionNativeRows(
  session: ChildRowsSession | null,
  chat: AgentChatRef | null,
  links: readonly HandoffLink[] | undefined,
) {
  return useSessionSubagentSource(session, chat, links).rows;
}

const EMPTY_PENDING_APPROVALS: readonly import("@openducktor/frontend-core/types/agent-orchestrator").AgentApprovalRequest[] =
  [];
const EMPTY_PENDING_QUESTIONS: readonly import("@openducktor/frontend-core/types/agent-orchestrator").AgentQuestionRequest[] =
  [];

/** The direct subagent rows of a session, and the transcript and session that they come from. */
function useSessionSubagentSource(
  session: ChildRowsSession | null,
  chat: AgentChatRef | null,
  links: readonly HandoffLink[] | undefined,
) {
  const sessionScope = session && resolveSessionRuntimeScope(session.sessionAssociation);
  const transcript = useRuntimeHandoffTranscript({
    session,
    chat,
    workspaceId: chat?.workspaceId ?? null,
    links,
    scope: sessionScope,
  });
  const pending = useSubagentPendingInputCounts({
    sessionIdentity: session,
    pendingApprovals: session?.pendingApprovals ?? EMPTY_PENDING_APPROVALS,
    pendingQuestions: session?.pendingQuestions ?? EMPTY_PENDING_QUESTIONS,
  });
  // The session object changes with each subagent message. The parent changes only with its fields,
  // so the subagent tree keeps its levels.
  const identity = useStableAgentSessionIdentity(session);
  const runtimeProfileId = session?.runtimeProfileId;
  const parent = useMemo<AgentSessionTranscriptTarget | null>(
    () => identity && { ...identity, runtimeProfileId, sessionScope },
    [identity, runtimeProfileId, sessionScope],
  );
  const messages = transcript?.messages.items;
  const rows = useMemo(() => nativeRows(messages, parent, pending), [messages, parent, pending]);
  return { rows, parent };
}
