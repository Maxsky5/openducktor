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
import { openChildPanelTab, sideChatEntry, type SessionPanelOwner } from "./session-panel-layout";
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
  const open = useCallback(
    (row: SessionChildRow | { sideChat: SideChat }) => {
      if (!parent) return;
      const owner: SessionPanelOwner =
        parent.kind === "workspace_session"
          ? { kind: "chat", workspaceId: parent.workspaceId, sessionId: parent.sessionId }
          : { kind: "task", workspaceId: parent.workspaceId, taskId: parent.taskId };
      const selection = parent.kind === "task_session" ? parent.role : "chat";
      const entry =
        "sideChat" in row
          ? sideChatEntry(row.sideChat.id)
          : {
              kind: "subagent" as const,
              id: `subagent:${parentKey}:${row.targetKey}`,
              parentKey,
              row,
            };
      store.update(owner, (current) => openChildPanelTab(current, owner.kind, selection, entry));
      store.setRightOpen(owner, true);
      contentFocus.request(entry.id);
    },
    [parent, parentKey, store, contentFocus],
  );
  const sideChats = useSideChats({
    parent,
    identity: identity && { ...identity, runtimeProfileId: session?.runtimeProfileId },
    readOnly,
    hasMessages: hasSideChatContext(session),
    onOpen: (sideChat) => open({ sideChat }),
  });
  return { contentFocus, parentKey, open, sideChats, nativeRows: rows };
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
          {sideChats.starting && (
            <p role="status" className="shrink-0 px-3 py-1 text-xs text-muted-foreground">
              Starting side chat…
            </p>
          )}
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
