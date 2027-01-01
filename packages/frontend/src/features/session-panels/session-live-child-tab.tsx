import type { SideChat } from "@openducktor/contracts";
import { agentChatKey } from "@openducktor/frontend-core/lib/agent-session-identity";
import { isSubagentChat, type SubagentChat } from "@openducktor/frontend-core/queries/subagents";
import {
  type SubagentTreeRoot,
  useSubagentTree,
} from "@openducktor/frontend-core/sessions/session-view/use-subagent-tree";
import type { SubagentRowState } from "@openducktor/frontend-core/sessions/session-view/subagent-list";
import { useSessionSelector } from "@openducktor/frontend-core/sessions/use-session-selector";
import type { AgentSessionState } from "@openducktor/frontend-core/types/agent-orchestrator";
import {
  createContext,
  type ReactElement,
  type ReactNode,
  use,
  useLayoutEffect,
  useMemo,
  useState,
} from "react";
import { useStore } from "zustand";
import { createStore } from "zustand/vanilla";
import { type NativeRow, nativeRow, useLiveNativeRow } from "./session-child-rows";
import { sideChatSubagentRoot, useChildTabs, useDirectSubagentRows } from "./session-child-tabs";
import type { ResolvedPanelTab } from "./session-panel-layout";

type DirectRows = readonly NativeRow[];
const NO_ROWS: DirectRows = [];
const createRowsStore = () => createStore<DirectRows>(() => NO_ROWS);
const DirectRowsContext = createContext(createRowsStore());

/**
 * Reads the direct subagents of the page once for all its tabs, and only while a tab shows an
 * OpenDucktor subagent. Each tab then renders only when its own state changes.
 */
export function ChildTabStates({
  tabs,
  children,
}: {
  tabs: readonly ResolvedPanelTab[];
  children: ReactNode;
}): ReactElement {
  const [store] = useState(createRowsStore);
  const root = useChildTabs()?.subagentRoot;
  const hasManagedTab = tabs.some(
    (tab) =>
      tab.kind === "side_chat" && tab.sideChatId !== null && isSubagentChat(tab.row.sideChat),
  );
  return (
    <DirectRowsContext value={store}>
      {children}
      {root && hasManagedTab && <DirectRowsReader root={root} store={store} />}
    </DirectRowsContext>
  );
}

function DirectRowsReader({
  root,
  store,
}: {
  root: SubagentTreeRoot;
  store: ReturnType<typeof createRowsStore>;
}): null {
  const rows = useDirectSubagentRows(root);
  // The tabs show the state in the same frame as the rows.
  useLayoutEffect(() => store.setState(rows, true), [rows, store]);
  useLayoutEffect(() => () => store.setState(NO_ROWS, true), [store]);
  return null;
}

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
  const owner = tabs?.sideChats.tree.byChild.get(agentChatKey(chat.parent));
  if (owner) {
    return (
      <NestedManagedTab tab={tab} chat={chat} owner={owner}>
        {children}
      </NestedManagedTab>
    );
  }
  return (
    <DirectManagedTab tab={tab} chat={chat} root={tabs?.subagentRoot ?? null}>
      {children}
    </DirectManagedTab>
  );
}

const isHistoryLoading = (session: AgentSessionState | null): boolean => {
  const history = session?.historyLoadState;
  return !history || history === "not_requested" || history === "loading";
};

function DirectManagedTab({
  tab,
  chat,
  root,
  children,
}: ManagedTabProps & { root: SubagentTreeRoot | null }): ReactElement {
  const isLoading = useSessionSelector(root?.parent ?? null, isHistoryLoading);
  const state = useStore(
    use(DirectRowsContext),
    (rows) => rows.find(({ target }) => target?.subagentId === chat.subagentId)?.state,
  );
  return children({ ...tab, subagentState: knownState(state, isLoading) });
}

/** The page session does not hold the runs of a deeper subagent, so its own parent gives them. */
function NestedManagedTab({
  tab,
  chat,
  owner,
  children,
}: ManagedTabProps & { owner: SideChat }): ReactElement {
  const root = useMemo(() => sideChatSubagentRoot(owner), [owner]);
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
