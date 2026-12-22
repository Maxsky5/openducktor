import { agentSessionScopeForChat } from "@openducktor/core";
import type { SideChat } from "@openducktor/contracts";
import { agentChatKey } from "@openducktor/frontend-core/lib/agent-session-identity";
import { isSubagentChat, type SubagentChat } from "@openducktor/frontend-core/queries/subagents";
import {
  activeSideChatSession,
  childRef,
} from "@openducktor/frontend-core/sessions/side-chat-model";
import {
  type SubagentTreeRoot,
  useSubagentTree,
} from "@openducktor/frontend-core/sessions/session-view/use-subagent-tree";
import type { SubagentRowState } from "@openducktor/frontend-core/sessions/session-view/subagent-list";
import { useAgentSessionField } from "@openducktor/frontend-core/sessions/session-store-hooks";
import { type ReactElement, useMemo } from "react";
import { nativeRow, useLiveNativeRow } from "./session-child-rows";
import { useChildTabs } from "./session-child-tabs";
import type { ResolvedPanelTab } from "./session-panel-layout";

type RenderTab = (tab: ResolvedPanelTab) => ReactElement;
type NativeTab = Extract<ResolvedPanelTab, { kind: "subagent" }>;
type ManagedTab = Extract<ResolvedPanelTab, { kind: "side_chat"; sideChatId: string }>;

/** Gives the tab of a subagent the state that the subagent lists show. */
export function LiveChildTab({
  tab,
  children,
}: {
  tab: ResolvedPanelTab;
  children: RenderTab;
}): ReactElement {
  if (tab.kind === "subagent") return <LiveNativeTab tab={tab}>{children}</LiveNativeTab>;
  if (tab.kind === "side_chat" && tab.sideChatId !== null && isSubagentChat(tab.row.sideChat)) {
    return (
      <LiveManagedTab tab={tab} chat={tab.row.sideChat}>
        {children}
      </LiveManagedTab>
    );
  }
  return children(tab);
}

function LiveNativeTab({ tab, children }: { tab: NativeTab; children: RenderTab }): ReactElement {
  return children({ ...tab, row: useLiveNativeRow(tab.row) });
}

type ManagedTabProps = { tab: ManagedTab; chat: SubagentChat; children: RenderTab };

/** The saved link of a subagent has no result, so its state is unknown until its parent loads. */
const knownState = (state: SubagentRowState | undefined, isLoading: boolean) =>
  isLoading && (!state || state === "unknown") ? null : state;

function LiveManagedTab({ tab, chat, children }: ManagedTabProps): ReactElement {
  const tabs = useChildTabs();
  const history = useAgentSessionField(tabs?.subagentRoot?.parent ?? null, "historyLoadState");
  const owner = tabs?.sideChats.tree.byChild.get(agentChatKey(chat.parent));
  if (owner) {
    return (
      <NestedManagedTab tab={tab} chat={chat} owner={owner}>
        {children}
      </NestedManagedTab>
    );
  }
  const row = tabs?.nativeRows.find(({ target }) => target?.subagentId === chat.subagentId);
  const isLoading = !history || history === "not_requested" || history === "loading";
  return children({ ...tab, subagentState: knownState(row?.state, isLoading) });
}

/** The page session does not hold the runs of a deeper subagent, so its own parent gives them. */
function NestedManagedTab({
  tab,
  chat,
  owner,
  children,
}: ManagedTabProps & { owner: SideChat }): ReactElement {
  const root = useMemo<SubagentTreeRoot>(() => {
    const { identity, record, links } = activeSideChatSession(owner);
    const ownerChat = childRef(owner);
    return {
      workspaceId: ownerChat.workspaceId,
      parent: {
        ...identity,
        runtimeProfileId: record.runtimeProfileId,
        sessionScope: agentSessionScopeForChat(ownerChat),
      },
      chat: ownerChat,
      links,
    };
  }, [owner]);
  const tree = useSubagentTree(root);
  const row = tree.rows.find(
    (item) =>
      item.kind === "subagent" &&
      item.depth === 0 &&
      item.meta.managed?.subagentId === chat.subagentId,
  );
  const state =
    row?.kind === "subagent"
      ? nativeRow(row.meta, row.parent, () => row.pendingCount).state
      : undefined;
  return children({
    ...tab,
    subagentState: knownState(state, tree.isRootLoading),
  });
}
