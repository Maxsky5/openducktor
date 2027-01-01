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
import { createStore, type StoreApi } from "zustand/vanilla";
import { SessionViewShownActivity } from "@/features/session-navigation/session-view-visibility";
import { useLiveNativeRow } from "./session-child-rows";
import { sideChatSubagentRoot, useChildTabs, useDirectSubagentRows } from "./session-child-tabs";
import type { ResolvedPanelTab } from "./session-panel-layout";

/** The states of the OpenDucktor subagents of one chat, by subagent ID. */
type ChatStates = { byId: ReadonlyMap<string, SubagentRowState>; isLoading: boolean };
type StatesByChat = ReadonlyMap<string, ChatStates>;

type ChildTabStatesValue = {
  store: StoreApi<StatesByChat>;
  /** Reads the subagents of a chat while a tab of this chat is mounted. Returns the release. */
  follow: (chatKey: string) => () => void;
};
const ChildTabStatesContext = createContext<ChildTabStatesValue | null>(null);

const withCount = (
  counts: ReadonlyMap<string, number>,
  key: string,
  change: 1 | -1,
): ReadonlyMap<string, number> => {
  const next = new Map(counts);
  const count = (counts.get(key) ?? 0) + change;
  if (count > 0) next.set(key, count);
  else next.delete(key);
  return next;
};

/**
 * Reads the OpenDucktor subagents of each chat once for all its mounted tabs. Each tab then renders
 * only when its own state changes. A closed panel mounts no tabs, so it reads nothing. A session
 * that is not on screen reads nothing either, and its tabs keep their last states.
 */
export function ChildTabStates({ children }: { children: ReactNode }): ReactElement {
  const [tabCounts, setTabCounts] = useState<ReadonlyMap<string, number>>(() => new Map());
  const [value] = useState<ChildTabStatesValue>(() => ({
    store: createStore<StatesByChat>(() => new Map()),
    follow: (chatKey) => {
      setTabCounts((counts) => withCount(counts, chatKey, 1));
      return () => setTabCounts((counts) => withCount(counts, chatKey, -1));
    },
  }));
  return (
    <ChildTabStatesContext value={value}>
      {children}
      <SessionViewShownActivity>
        {Array.from(tabCounts.keys(), (chatKey) => (
          <ChatStatesReader key={chatKey} chatKey={chatKey} store={value.store} />
        ))}
      </SessionViewShownActivity>
    </ChildTabStatesContext>
  );
}

type ReaderProps = { chatKey: string; store: StoreApi<StatesByChat> };

function ChatStatesReader(props: ReaderProps): ReactElement | null {
  const tabs = useChildTabs();
  const owner = tabs?.sideChats.tree.byChild.get(props.chatKey);
  if (owner) return <NestedStatesReader {...props} owner={owner} />;
  return tabs?.subagentRoot ? <PageStatesReader {...props} root={tabs.subagentRoot} /> : null;
}

/** Gives the states to the tabs before the browser paints, so no tab shows an old state. */
const usePublishedStates = (
  { chatKey, store }: ReaderProps,
  byId: ChatStates["byId"],
  isLoading: boolean,
): void => {
  useLayoutEffect(() => {
    const states: ChatStates = { byId, isLoading };
    store.setState((current) => new Map(current).set(chatKey, states), true);
  }, [byId, chatKey, isLoading, store]);
};

const isHistoryLoading = (session: AgentSessionState | null): boolean => {
  const history = session?.historyLoadState;
  return !history || history === "not_requested" || history === "loading";
};

function PageStatesReader({ root, ...props }: ReaderProps & { root: SubagentTreeRoot }): null {
  const rows = useDirectSubagentRows(root);
  const isLoading = useSessionSelector(root.parent, isHistoryLoading);
  const byId = useMemo(() => {
    const states = new Map<string, SubagentRowState>();
    for (const { target, state } of rows) {
      if (target?.subagentId) states.set(target.subagentId, state);
    }
    return states;
  }, [rows]);
  usePublishedStates(props, byId, isLoading);
  return null;
}

/** The page session does not hold the runs of a deeper subagent, so its own parent gives them. */
function NestedStatesReader({ owner, ...props }: ReaderProps & { owner: SideChat }): null {
  const root = useMemo(() => sideChatSubagentRoot(owner), [owner]);
  const { rows, isRootLoading } = useSubagentTree(root);
  const byId = useMemo(() => {
    const states = new Map<string, SubagentRowState>();
    for (const row of rows) {
      if (row.kind !== "subagent" || row.depth > 0 || !row.meta.managed) continue;
      states.set(row.meta.managed.subagentId, row.state);
    }
    return states;
  }, [rows]);
  usePublishedStates(props, byId, isRootLoading);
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
  if (tab.kind === "subagent") {
    return (
      <SessionViewShownActivity>
        <LiveNativeTab tab={tab}>{children}</LiveNativeTab>
      </SessionViewShownActivity>
    );
  }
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

function LiveManagedTab({
  tab,
  chat,
  children,
}: {
  tab: ManagedTab;
  chat: SubagentChat;
  children: RenderTab;
}): ReactElement {
  const states = use(ChildTabStatesContext);
  if (!states) throw new Error("A subagent tab must be used inside ChildTabStates.");
  const { store, follow } = states;
  const chatKey = agentChatKey(chat.parent);
  useLayoutEffect(() => follow(chatKey), [chatKey, follow]);
  const subagentState = useStore(store, (byChat) =>
    knownState(byChat.get(chatKey), chat.subagentId),
  );
  return children({ ...tab, subagentState });
}
