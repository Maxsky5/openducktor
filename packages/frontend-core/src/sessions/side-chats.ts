import { useRunners } from "../queries/runners";
import { runnerBlockReason } from "../connection/runner-selection";
import type { AgentSessionIdentity } from "../types/agent-orchestrator";
import {
  REMOTE_SIDE_CHAT_TITLES_CAPABILITY,
  type AgentChatRef,
  type HandoffNativeSession,
  type LiveSubagentRun,
  type SideChat,
} from "@openducktor/contracts";
import { createContext, use, useMemo, useSyncExternalStore, useCallback } from "react";
import { useHostCapability } from "../connection/use-host-capability";
import { useSingleFlightMutation } from "../lib/use-single-flight";
import { useClientConnection } from "../connection/client-connection-react";
import type { AgentChatComposerDraft } from "../drafts/agent-chat-composer-draft";
import { isSubagentChat, useSubagentInventory } from "../queries/subagents";
import { useSideChatInventory } from "../queries/side-chats";
import { AgentMessageQueuesContext } from "./session-contexts";
import { WorkspaceActivityContext } from "../workspace-activity/workspace-activity-context";
import {
  childRef,
  createDelegationReader,
  type SubagentAlert,
  childTree,
  sideChatIdentity,
  sideChatRow,
  type SideChatRow,
} from "./side-chat-model";
import { subagentLive } from "./subagent-live";
import { agentChatKey } from "../lib/agent-session-identity";
import { sideChatStarts, startSideChat } from "./side-chat-start";

export { useSideChatInventory } from "../queries/side-chats";
export {
  addSideChatToDraft,
  hasSideChatContext,
  sideChatAddress,
  sideChatIdentity,
  type SideChatRow,
} from "./side-chat-model";

type SideChatOptions = {
  model?: import("@openducktor/core").AgentModelSelection | null | undefined;
  parent: AgentChatRef | null;
  identity: (HandoffNativeSession & AgentSessionIdentity) | null;
  hasMessages: boolean;
  readOnly: boolean;
  onOpen: (sideChat: SideChat) => void;
};

const noSubscription = () => () => {};
const EMPTY_DELEGATION_ALERTS: SubagentAlert[] = [];
const NO_RUNS: readonly LiveSubagentRun[] = [];

function sideChatBlockedReason(
  { parent, identity, hasMessages, readOnly }: SideChatOptions,
  { supported, error, ready }: ReturnType<typeof useSideChatInventory>,
  starting: boolean,
  hasOutstanding: boolean,
): string | null {
  if (!supported) return "This host does not support side chats.";
  if (readOnly) return "Side chats cannot start from a read-only session.";
  if (!hasMessages || !parent || !identity)
    return "Send a first message before you start a side chat.";
  if (starting) return "A side chat is already starting.";
  if (hasOutstanding)
    return "Resolve the pending side chat delivery before starting another side chat.";
  if (error) return error.message;
  return ready ? null : "Wait for the side chat list to load.";
}

export function useSideChats(options: SideChatOptions) {
  const { parent, identity, model, readOnly, onOpen } = options;
  const connection = useClientConnection();
  const inventory = useSideChatInventory(parent);
  const delegated = useSubagentInventory(parent);
  const { sideChats, supported, ready, error } = inventory;
  const activity = use(WorkspaceActivityContext);
  const queues = use(AgentMessageQueuesContext);
  const key = parent && agentChatKey(parent);
  const workspaceId = parent?.workspaceId ?? null;
  const starts = sideChatStarts(connection);
  const read = () => (key ? starts.getState().get(key)?.phase : null);
  const phase = useSyncExternalStore(starts.subscribe, read, read);
  const starting = !!phase;
  const { tree, workspaceSideChatIds } = useMemo(() => {
    const chats = [...sideChats, ...delegated.children];
    return { tree: childTree(chats), workspaceSideChatIds: new Set(chats.map((chat) => chat.id)) };
  }, [sideChats, delegated.children]);
  // The rows keep their identity until the state of a side chat changes, so a status change of
  // another session in the workspace does not render the page that shows them.
  const readAll = useMemo(() => {
    const chats = tree.descendants(key);
    let previous: SideChatRow[] = [];
    return () => {
      const live =
        workspaceId === null
          ? undefined
          : activity?.getSessionLiveSnapshot().statesByWorkspaceId.get(workspaceId);
      const next = chats
        .map((chat) => sideChatRow(chat, live))
        .sort((a, b) => b.lastActivityAt - a.lastActivityAt);
      const same =
        next.length === previous.length &&
        next.every((row, index) => {
          const before = previous[index];
          return (
            before?.sideChat === row.sideChat &&
            before.state === row.state &&
            before.pendingCount === row.pendingCount
          );
        });
      if (!same) previous = next;
      return previous;
    };
  }, [activity, key, tree, workspaceId]);
  const all = useSyncExternalStore(activity?.subscribe ?? noSubscription, readAll, readAll);

  const liveRuns = subagentLive(connection);
  const runsRunnerId = parent && identity ? identity.runnerId : null;
  const readDelegation = useMemo(() => {
    const readRuns = createDelegationReader(tree, onOpen);
    return () =>
      readRuns(
        workspaceId !== null && runsRunnerId !== null
          ? liveRuns.read({ workspaceId, runnerId: runsRunnerId }).runs
          : NO_RUNS,
      );
  }, [liveRuns, onOpen, runsRunnerId, tree, workspaceId]);
  const { stopTargets, alertsByParent } = useSyncExternalStore(
    liveRuns.subscribe,
    readDelegation,
    readDelegation,
  );

  // A queued first question is still recoverable even though the child is not used yet.
  const readOutstanding = useMemo(() => {
    const unused = all.filter(({ sideChat }) => !sideChat.used);
    let previous = new Set<string>();
    return () => {
      const ids = unused
        .filter(
          ({ sideChat, identity }) =>
            queues?.getQueue({ ...identity, workspaceId: sideChat.parent.workspaceId })?.entries
              .length,
        )
        .map(({ sideChat }) => sideChat.id);
      if (ids.length !== previous.size || ids.some((id) => !previous.has(id)))
        previous = new Set(ids);
      return previous;
    };
  }, [all, queues]);
  const outstanding = useSyncExternalStore(
    queues?.subscribe ?? noSubscription,
    readOutstanding,
    readOutstanding,
  );
  const rows = useMemo(
    () =>
      all.filter(
        ({ sideChat }) =>
          !isSubagentChat(sideChat) && (sideChat.used || outstanding.has(sideChat.id)),
      ),
    [all, outstanding],
  );

  const runnerList = useRunners();
  const unavailable = identity ? runnerBlockReason(runnerList.data, identity.runnerId) : null;
  const blockedReason =
    unavailable ??
    (phase === "recovering"
      ? "Side chat result unknown. Reconnect its runner to check the start."
      : sideChatBlockedReason(options, inventory, starting, outstanding.size > 0));

  const start = useCallback(
    async (draft?: AgentChatComposerDraft, confirm?: () => void, open = onOpen) => {
      if (blockedReason || !parent || !identity)
        throw new Error(blockedReason ?? "Select a parent session.");
      await startSideChat({
        connection,
        parent,
        expectedActive: identity,
        model,
        open,
        draft,
        confirm,
        queues,
      });
    },
    [blockedReason, connection, identity, model, onOpen, parent, queues],
  );
  const discard = useCallback(
    async (chat: SideChat) => {
      if (chat.used || unavailable || phase === "recovering") return;
      const { workspaceId } = chat.parent;
      if (queues?.getQueue({ ...sideChatIdentity(chat), workspaceId })?.entries.length) return;
      await connection.host.client.sideChatDiscardUnused({ workspaceId, id: chat.id });
    },
    [connection, queues, unavailable, phase],
  );
  // The page that shows the side chats renders again only when one of them changes.
  return useMemo(
    () => ({
      kind: "parent" as const,
      canStopDelegation: !readOnly && key !== null && stopTargets.has(key),
      stopTargets,
      alertsByParent,
      alerts: (key && alertsByParent.get(key)) || EMPTY_DELEGATION_ALERTS,
      tree,
      all,
      rows,
      workspaceSideChatIds,
      supported,
      ready: ready && delegated.ready,
      error: error ?? delegated.error,
      starting,
      blockedReason,
      start,
      discard,
    }),
    [
      all,
      alertsByParent,
      delegated.error,
      delegated.ready,
      key,
      readOnly,
      stopTargets,
      tree,
      blockedReason,
      discard,
      error,
      ready,
      rows,
      start,
      starting,
      supported,
      workspaceSideChatIds,
    ],
  );
}

type ParentScope = ReturnType<typeof useSideChats>;
type ChildScope = {
  kind: "child" | "delegated";
  canStopDelegation: boolean;
  alerts: ParentScope["alerts"];
};
export function childScope(chat: SideChat | undefined, parent?: ParentScope): ChildScope {
  const key = chat && agentChatKey(childRef(chat));
  return {
    kind: chat && isSubagentChat(chat) ? "delegated" : "child",
    canStopDelegation: !!key && !chat.readOnly && !!parent?.stopTargets.has(key),
    alerts: (key && parent?.alertsByParent.get(key)) || EMPTY_DELEGATION_ALERTS,
  };
}
export type SideChatScope = ParentScope | ChildScope | null;
export const isChildChat = (scope: SideChatScope): scope is ChildScope =>
  !!scope && scope.kind !== "parent";
export const SideChatContext = createContext<SideChatScope>(null);

export function useSideChatTitle(chat: SideChat | undefined) {
  const { host } = useClientConnection();
  const supported = useHostCapability(REMOTE_SIDE_CHAT_TITLES_CAPABILITY);
  const available = supported && !!chat?.used && !chat.readOnly && !isSubagentChat(chat);
  const mutation = useSingleFlightMutation({
    mutationFn: async (change: { action: "rename"; title: string } | { action: "regenerate" }) => {
      if (!available || !chat) throw new Error("Open an editable side chat with a sent message.");
      await host.client.sideChatUpdateTitle({
        workspaceId: chat.parent.workspaceId,
        id: chat.id,
        ...change,
      });
    },
  });
  return {
    available,
    isPending: mutation.isPending,
    error: mutation.error,
    reset: mutation.reset,
    rename: (title: string) => mutation.mutateAsync({ action: "rename", title }),
    regenerate: () => mutation.mutateAsync({ action: "regenerate" }),
  };
}
