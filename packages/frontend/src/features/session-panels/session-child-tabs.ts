import type { AgentChatRef, HandoffLink, SideChat } from "@openducktor/contracts";
import { useRuntimeHandoffTranscript } from "@openducktor/frontend-core/sessions/transcript/use-runtime-handoff-transcript";
import { usePanelContentFocus } from "./panel-content-focus";
import { toAgentSessionIdentity } from "@openducktor/frontend-core/lib/agent-session-identity";
import { agentChatKey } from "@openducktor/frontend-core/lib/agent-session-identity";
import { errorMessage } from "@openducktor/frontend-core/lib/errors";
import { useAgentSessionSelector } from "@openducktor/frontend-core/sessions/session-store-hooks";
import { useAgentOperationsContext } from "@openducktor/frontend-core/sessions/session-contexts";
import type {
  SubagentRootStatus,
  SubagentTreeRoot,
} from "@openducktor/frontend-core/sessions/session-view/use-subagent-tree";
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
  openChildPanelTabIn,
  showSubagentsPanelTab,
  removePanelEntry,
  replacePanelEntry,
  sideChatEntry,
  type ChildPanelEntry,
  type SessionPanelOwner,
} from "./session-panel-layout";
import { useSessionPanelLayoutStore } from "./session-panel-layout-store";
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
  | "sessionAssociation"
>;

type ChildTabsSession = ChildRowsSession &
  Pick<AgentSessionState, "historyLoadState"> & {
    historyLoadFailure: AgentSessionState["historyLoadFailure"] | undefined;
    hasSideChatContext: boolean;
  };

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
    sessionAssociation: session.sessionAssociation,
    historyLoadState: session.historyLoadState,
    historyLoadFailure: session.historyLoadFailure,
    hasSideChatContext: hasSideChatContext(session),
  };
};

const sameChildTabsSession = (
  previous: ChildTabsSession | null,
  next: ChildTabsSession | null,
): boolean => {
  if (previous === null || next === null) return previous === next;
  const previousItems = previous.messages.items;
  const nextItems = next.messages.items;
  return (
    previous.runnerId === next.runnerId &&
    previous.externalSessionId === next.externalSessionId &&
    previous.runtimeKind === next.runtimeKind &&
    previous.workingDirectory === next.workingDirectory &&
    previous.pendingApprovals === next.pendingApprovals &&
    previous.pendingQuestions === next.pendingQuestions &&
    previous.runtimeProfileId === next.runtimeProfileId &&
    previous.sessionAssociation === next.sessionAssociation &&
    previous.historyLoadState === next.historyLoadState &&
    previous.historyLoadFailure === next.historyLoadFailure &&
    previous.hasSideChatContext === next.hasSideChatContext &&
    previousItems.length === nextItems.length &&
    previousItems.every((message, index) => message === nextItems[index])
  );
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
  const source = useSessionSubagentSource(session, parent, links);
  const rows = source.rows;
  const { loadAgentSessionHistory } = useAgentOperationsContext();
  const historyLoadState = session?.historyLoadState;
  const historyFailure = session?.historyLoadFailure;
  const subagentRoot = useMemo<SubagentTreeRoot | null>(() => {
    if (!parent || !source.parent || !identity) return null;
    const status: SubagentRootStatus =
      historyLoadState === "failed"
        ? {
            kind: "failed",
            reason: historyFailure?.summary ?? "Could not load the session history.",
            retry: () => void loadAgentSessionHistory(identity),
          }
        : { kind: historyLoadState === "loading" ? "loading" : "ready" };
    return {
      workspaceId: parent.workspaceId,
      parent: source.parent,
      chat: parent,
      links,
      status,
    };
  }, [
    historyFailure,
    historyLoadState,
    identity,
    loadAgentSessionHistory,
    parent,
    links,
    source.parent,
  ]);
  const owner = useMemo<SessionPanelOwner | null>(() => {
    if (!parent) return null;
    return parent.kind === "workspace_session"
      ? { kind: "chat", workspaceId: parent.workspaceId, sessionId: parent.sessionId }
      : { kind: "task", workspaceId: parent.workspaceId, taskId: parent.taskId };
  }, [parent]);
  const selection = parent?.kind === "task_session" ? parent.role : "chat";
  const openPanel = useCallback(
    (panel: PanelId) => {
      if (!owner) return;
      if (panel === "right") store.setRightOpen(owner, true);
      else store.setBottomState(owner, "open");
    },
    [owner, store],
  );
  /** Without a panel, an open tab keeps its panel, and a new tab opens in the right panel. */
  const show = useCallback(
    (entry: ChildPanelEntry, panel?: PanelId) => {
      if (!owner) return;
      const shownIn = panel ?? findPanelTab(store.read(owner), entry.id)?.panel ?? "right";
      store.update(owner, (current) =>
        panel
          ? openChildPanelTabIn(current, owner.kind, selection, entry, panel)
          : openChildPanelTab(current, owner.kind, selection, entry),
      );
      openPanel(shownIn);
      contentFocus.request(entry.id);
    },
    [owner, selection, store, contentFocus, openPanel],
  );
  const openSubagentsTab = useCallback(() => {
    if (!owner) return;
    let shownIn: PanelId = "right";
    store.update(owner, (current) => {
      const shown = showSubagentsPanelTab(current, owner.kind, selection);
      shownIn = shown.panel;
      return shown.layout;
    });
    openPanel(shownIn);
    contentFocus.request("subagents");
  }, [owner, selection, store, contentFocus, openPanel]);
  const open = useCallback(
    (row: SessionChildRow | { sideChat: SideChat }, placement?: { panel: PanelId }) => {
      show(
        "sideChat" in row
          ? sideChatEntry(row.sideChat.id)
          : row.target?.subagentId
            ? sideChatEntry(row.target.subagentId)
            : {
                kind: "subagent",
                id: `subagent:${parentKey}:${row.targetKey}`,
                parentKey,
                row,
              },
        placement?.panel,
      );
    },
    [parentKey, show],
  );
  const runtimeProfileId = session?.runtimeProfileId;
  const sideChatIdentity = useMemo(
    () => identity && { ...identity, runtimeProfileId },
    [identity, runtimeProfileId],
  );
  const openSideChat = useCallback((sideChat: SideChat) => open({ sideChat }), [open]);
  const sideChats = useSideChats({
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
        runtime: { runtimeKind: identity.runtimeKind, runtimeProfileId },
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

/** The direct subagent rows of a session, and the transcript and session that they come from. */
function useSessionSubagentSource(
  session: ChildRowsSession | null,
  chat: AgentChatRef | null,
  links: readonly HandoffLink[] | undefined,
) {
  const transcript = useRuntimeHandoffTranscript({
    session,
    chat,
    workspaceId: chat?.workspaceId ?? null,
    links,
    scope:
      session && session.sessionAssociation.kind !== "unbound" ? session.sessionAssociation : null,
  });
  const pending = useSubagentPendingInputCounts({
    sessionIdentity: session,
    pendingApprovals: session?.pendingApprovals ?? [],
    pendingQuestions: session?.pendingQuestions ?? [],
  });
  const { runnerId, externalSessionId, runtimeKind, workingDirectory } = session ?? {};
  const runtimeProfileId = session?.runtimeProfileId;
  const association = session?.sessionAssociation;
  // The session object changes with each subagent message. The parent changes only with its fields,
  // so the subagent tree keeps its levels.
  const parent = useMemo<AgentSessionTranscriptTarget | null>(
    () =>
      runnerId && externalSessionId && runtimeKind && workingDirectory !== undefined && association
        ? {
            ...toAgentSessionIdentity({
              runnerId,
              externalSessionId,
              runtimeKind,
              workingDirectory,
            }),
            runtimeProfileId,
            sessionScope: association.kind === "unbound" ? null : association,
          }
        : null,
    [association, externalSessionId, runnerId, runtimeKind, runtimeProfileId, workingDirectory],
  );
  const messages = transcript?.messages.items;
  const rows = useMemo(() => nativeRows(messages, parent, pending), [messages, parent, pending]);
  return { rows, parent };
}
