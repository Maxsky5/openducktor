import type { AgentChatRef, HandoffLink, SideChat } from "@openducktor/contracts";
import { toAgentChatTranscriptSession } from "@openducktor/frontend-core/sessions/transcript/agent-chat-transcript-session";
import { useRuntimeHandoffTranscript } from "@openducktor/frontend-core/sessions/transcript/use-runtime-handoff-transcript";
import { usePanelContentFocus } from "./panel-content-focus";
import { toAgentSessionIdentity } from "@openducktor/frontend-core/lib/agent-session-identity";
import { sideChatParentKey } from "@openducktor/frontend-core/sessions/side-chat-model";
import { errorMessage } from "@openducktor/frontend-core/lib/errors";
import { useAgentSession } from "@openducktor/frontend-core/sessions/session-store-hooks";
import {
  hasSideChatContext,
  SideChatContext,
  useSideChats,
  type SideChatRow,
} from "@openducktor/frontend-core/sessions/side-chats";
import { useSubagentPendingInputCounts } from "@openducktor/frontend-core/sessions/transcript/subagent-pending-input-counts";
import type { AgentSessionIdentity } from "@openducktor/frontend-core/types/agent-orchestrator";
import {
  createContext,
  type PropsWithChildren,
  type ReactNode,
  use,
  useCallback,
  useMemo,
} from "react";
import { toast } from "sonner";
import {
  findPanelTab,
  openChildPanelTab,
  removePanelEntry,
  replacePanelEntry,
  sideChatEntry,
  type ChildPanelEntry,
  type SessionPanelOwner,
} from "./session-panel-layout";
import { useSessionPanelLayoutStore } from "./session-panel-layout-store";
import { OpenSubagentContext, nativeRows, type SessionChildRow } from "./session-child-rows";

export function useSessionChildTabs(
  parent: AgentChatRef | null,
  identity: AgentSessionIdentity | null,
  readOnly: boolean,
  links?: readonly HandoffLink[] | undefined,
) {
  const contentFocus = usePanelContentFocus();
  const store = useSessionPanelLayoutStore();
  const session = useAgentSession(identity);
  const parentKey = parent ? sideChatParentKey(parent) : "";
  const rows = useSessionNativeRows(session, parent?.workspaceId ?? null, links);
  const owner = useMemo<SessionPanelOwner | null>(() => {
    if (!parent) return null;
    return parent.kind === "workspace_session"
      ? { kind: "chat", workspaceId: parent.workspaceId, sessionId: parent.sessionId }
      : { kind: "task", workspaceId: parent.workspaceId, taskId: parent.taskId };
  }, [parent]);
  const selection = parent?.kind === "task_session" ? parent.role : "chat";
  const show = useCallback(
    (entry: ChildPanelEntry) => {
      if (!owner) return;
      store.update(owner, (current) => openChildPanelTab(current, owner.kind, selection, entry));
      store.setRightOpen(owner, true);
      contentFocus.request(entry.id);
    },
    [owner, selection, store, contentFocus],
  );
  const open = useCallback(
    (row: SessionChildRow | { sideChat: SideChat }) => {
      show(
        "sideChat" in row
          ? sideChatEntry(row.sideChat.id)
          : {
              kind: "subagent",
              id: `subagent:${parentKey}:${row.targetKey}`,
              parentKey,
              row,
            },
      );
    },
    [parentKey, show],
  );
  const sideChats = useSideChats({
    parent,
    identity: identity && { ...identity, runtimeProfileId: session?.runtimeProfileId },
    readOnly,
    hasMessages: hasSideChatContext(session),
    onOpen: (sideChat) => open({ sideChat }),
  });
  const start: typeof sideChats.start = async (draft, confirm) => {
    if (!owner || !identity || sideChats.blockedReason) return sideChats.start(draft, confirm);
    const id = `starting:${crypto.randomUUID()}`;
    show({
      id,
      kind: "side_chat",
      sideChatId: null,
      parentKey,
      runtime: { runtimeKind: identity.runtimeKind, runtimeProfileId: session?.runtimeProfileId },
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
  };
  return { contentFocus, parentKey, open, sideChats: { ...sideChats, start }, nativeRows: rows };
}

export type SessionChildTabs = ReturnType<typeof useSessionChildTabs>;
type ChildSurface = {
  renderChat: (row: SideChatRow) => ReactNode;
  openFile: (
    file: import("@openducktor/frontend-core/sessions/messages/chat-file-link").ChatLinkedFile,
  ) => void;
};
export const ChildSurfaceContext = createContext<ChildSurface | null>(null);
const ChildTabsContext = createContext<SessionChildTabs | null>(null);
export const useChildTabs = () => use(ChildTabsContext);

export function SessionChildTabsProvider({
  tabs,
  children,
}: PropsWithChildren<{
  tabs: SessionChildTabs;
}>) {
  const { sideChats } = tabs;
  return (
    <ChildTabsContext value={tabs}>
      <OpenSubagentContext value={tabs.open}>
        <SideChatContext value={sideChats}>
          {sideChats.error && (
            <p role="alert" className="shrink-0 px-3 py-1 text-xs text-destructive">
              Could not load side chats. {errorMessage(sideChats.error)}
            </p>
          )}
          {children}
        </SideChatContext>
      </OpenSubagentContext>
    </ChildTabsContext>
  );
}

export function startSideChat(tabs: SessionChildTabs) {
  void tabs.sideChats
    .start()
    .catch((error) =>
      toast.error("Could not start side chat", { description: errorMessage(error) }),
    );
}

export function useSessionNativeRows(
  session: ReturnType<typeof useAgentSession>,
  workspaceId: string | null,
  links: readonly HandoffLink[] | undefined,
) {
  const active = useMemo(() => session && toAgentChatTranscriptSession(session), [session]);
  const transcript = useRuntimeHandoffTranscript({
    session: active,
    workspaceId,
    links,
    scope:
      session && session.sessionAssociation.kind !== "unbound" ? session.sessionAssociation : null,
  });
  const pending = useSubagentPendingInputCounts({
    sessionIdentity: session,
    pendingApprovals: session?.pendingApprovals ?? [],
    pendingQuestions: session?.pendingQuestions ?? [],
  });
  return useMemo(
    () =>
      nativeRows(
        transcript?.messages.items,
        session && {
          ...toAgentSessionIdentity(session),
          runtimeProfileId: session.runtimeProfileId,
          sessionScope:
            session.sessionAssociation.kind === "unbound" ? null : session.sessionAssociation,
        },
        pending,
      ),
    [session, pending, transcript],
  );
}
