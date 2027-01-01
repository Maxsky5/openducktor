import type { SideChat } from "@openducktor/contracts";
import { agentChatKey } from "@openducktor/frontend-core/lib/agent-session-identity";
import { isSubagentChat, type SubagentChat } from "@openducktor/frontend-core/queries/subagents";
import {
  type SubagentTreeRoot,
  type SubagentTreeRow,
  useSubagentTree,
} from "@openducktor/frontend-core/sessions/session-view/use-subagent-tree";
import { sideChatSubagentRoot } from "@openducktor/frontend-core/sessions/session-view/subagent-tree-sources";
import type { SubagentRowState } from "@openducktor/frontend-core/sessions/session-view/subagent-list";
import { useSessionSelector } from "@openducktor/frontend-core/sessions/use-session-selector";
import type { AgentSessionState } from "@openducktor/frontend-core/types/agent-orchestrator";
import {
  createContext,
  memo,
  type ReactElement,
  type ReactNode,
  use,
  useLayoutEffect,
  useMemo,
  useState,
} from "react";
import { useStore } from "zustand";
import { createStore, type StoreApi } from "zustand/vanilla";
import { SessionViewShownActivity } from "@/features/session-navigation/session-view-visibility";
import { type NativeRow, useLiveNativeRow } from "./session-child-rows";
import { useChildTabs, useDirectSubagentRows } from "./session-child-tabs";
import type { ResolvedPanelTab } from "./session-panel-layout";

/** The states of the OpenDucktor subagents of one chat, by subagent ID. */
type ChatStates = { byId: ReadonlyMap<string, SubagentRowState>; isLoading: boolean };
type StatesByChat = ReadonlyMap<string, ChatStates>;

const StatesContext = createContext<StoreApi<StatesByChat> | null>(null);

const isManagedTab = (tab: ResolvedPanelTab): tab is ManagedTab =>
  tab.kind === "side_chat" && tab.sideChatId !== null && isSubagentChat(tab.row.sideChat);

/**
 * Reads the OpenDucktor subagents of each chat once for all its tabs in `shownTabs`, the tabs of
 * the panels that are not closed. Each tab then renders only when its own state changes. A session
 * that is not on screen reads nothing, and its tabs keep their last states.
 */
export function ChildTabStates({
  shownTabs,
  children,
}: {
  shownTabs: readonly ResolvedPanelTab[];
  children: ReactNode;
}): ReactElement {
  const [store] = useState(() => createStore<StatesByChat>(() => new Map()));
  const chatKeys = new Set(
    shownTabs.filter(isManagedTab).map((tab) => agentChatKey(tab.row.sideChat.parent)),
  );
  return (
    <StatesContext value={store}>
      {children}
      <SessionViewShownActivity>
        {Array.from(chatKeys, (chatKey) => (
          <ChatStatesReader key={chatKey} chatKey={chatKey} store={store} />
        ))}
      </SessionViewShownActivity>
    </StatesContext>
  );
}

type ReaderProps = { chatKey: string; store: StoreApi<StatesByChat> };

// The panels render for each move of a dragged tab.
const ChatStatesReader = memo(function ChatStatesReader(props: ReaderProps): ReactElement | null {
  const tabs = useChildTabs();
  const owner = tabs?.sideChats.tree.byChild.get(props.chatKey);
  if (owner) return <NestedStatesReader {...props} owner={owner} />;
  if (tabs?.subagentRoot) return <PageStatesReader {...props} root={tabs.subagentRoot} />;
  return <UnknownStates {...props} />;
});

/** Gives the states to the tabs before the browser paints, so no tab shows an old state. */
const usePublishedStates = (
  { chatKey, store }: ReaderProps,
  rows: readonly (NativeRow | SubagentTreeRow)[],
  isLoading: boolean,
): void => {
  useLayoutEffect(() => {
    const byId = new Map<string, SubagentRowState>();
    for (const row of rows) {
      if ("target" in row && row.target?.subagentId) byId.set(row.target.subagentId, row.state);
    }
    store.setState((current) => new Map(current).set(chatKey, { byId, isLoading }), true);
  }, [chatKey, isLoading, rows, store]);
};

const isHistoryLoading = (session: AgentSessionState | null): boolean => {
  const history = session?.historyLoadState;
  return !history || history === "not_requested" || history === "loading";
};

function PageStatesReader({ root, ...props }: ReaderProps & { root: SubagentTreeRoot }): null {
  const isLoading = useSessionSelector(root.parent, isHistoryLoading);
  usePublishedStates(props, useDirectSubagentRows(root), isLoading);
  return null;
}

const NO_ROWS: readonly NativeRow[] = [];

/** The page has no session yet, such as during a handoff, so its tabs show no old state. */
function UnknownStates(props: ReaderProps): null {
  usePublishedStates(props, NO_ROWS, true);
  return null;
}

/** The page session does not hold the runs of a deeper subagent, so its own parent gives them. */
function NestedStatesReader({ owner, ...props }: ReaderProps & { owner: SideChat }): null {
  const root = useMemo(() => sideChatSubagentRoot(owner), [owner]);
  const { rows, isRootLoading } = useSubagentTree(root, { directOnly: true });
  usePublishedStates(props, rows, isRootLoading);
  return null;
}

type RenderTab = (tab: ResolvedPanelTab) => ReactElement;
type NativeTab = Extract<ResolvedPanelTab, { kind: "subagent" }>;
/** The tab of an OpenDucktor subagent. */
type ManagedTab = Extract<ResolvedPanelTab, { kind: "side_chat"; sideChatId: string }> & {
  row: { sideChat: SubagentChat };
};

/** Gives the tab of a subagent the state that the subagent lists show. */
export function LiveChildTab({
  tab,
  children,
}: {
  tab: ResolvedPanelTab;
  children: RenderTab;
}): ReactElement {
  if (tab.kind === "subagent") {
    return (
      <SessionViewShownActivity>
        <LiveNativeTab tab={tab}>{children}</LiveNativeTab>
      </SessionViewShownActivity>
    );
  }
  if (isManagedTab(tab)) return <LiveManagedTab tab={tab}>{children}</LiveManagedTab>;
  return children(tab);
}

function LiveNativeTab({ tab, children }: { tab: NativeTab; children: RenderTab }): ReactElement {
  return children({ ...tab, row: useLiveNativeRow(tab.row) });
}

/**
 * The state that a tab shows, or null while it is not known. The saved link of a subagent has no
 * result, so its state is unknown until its parent loads.
 */
const knownState = (
  states: ChatStates | undefined,
  subagentId: string,
): SubagentRowState | null | undefined => {
  if (!states) return null;
  const state = states.byId.get(subagentId);
  return states.isLoading && (!state || state === "unknown") ? null : state;
};

function LiveManagedTab({ tab, children }: { tab: ManagedTab; children: RenderTab }): ReactElement {
  const store = use(StatesContext);
  if (!store) throw new Error("A subagent tab must be used inside ChildTabStates.");
  const { parent, subagentId } = tab.row.sideChat;
  const chatKey = agentChatKey(parent);
  const subagentState = useStore(store, (byChat) => knownState(byChat.get(chatKey), subagentId));
  return children({ ...tab, subagentState });
}
