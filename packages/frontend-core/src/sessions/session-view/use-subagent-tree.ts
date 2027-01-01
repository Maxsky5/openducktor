import { REMOTE_HISTORY_SUBAGENTS_CAPABILITY } from "@openducktor/contracts";
import { useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useRef, useSyncExternalStore } from "react";
import { useClientConnection } from "../../connection/client-connection-react";
import { useHostCapability } from "../../connection/use-host-capability";
import { agentChatKey, agentSessionIdentityKey } from "../../lib/agent-session-identity";
import { errorMessage } from "../../lib/errors";
import { groupByKey } from "../../lib/group-by-key";
import { sameItems } from "../../lib/same-items";
import { refreshSubagentInventory, useSubagentInventory } from "../../queries/subagents";
import { createSessionMessagesState } from "../agent-orchestrator/support/messages";
import { useAgentOperationsContext, useAgentSessionsContext } from "../session-contexts";
import { subagentLive } from "../subagent-live";
import type { AgentSessionTranscriptTarget } from "../transcript/agent-session-transcript-target";
import { projectManagedSubagents } from "../transcript/managed-subagents";
import { createSubagentReads } from "./subagent-reads";
import {
  buildSubagentTree,
  createSubagentTreeMemo,
  type SubagentTreeLevel,
  subagentTreeReadOrder,
} from "./subagent-tree";
import {
  createLiveSubagentReader,
  createManagedSubagentReader,
  handoffSegments,
  handoffSessionsOf,
} from "./subagent-tree-sources";
import {
  LOADING_SUBAGENT_TREE,
  type SubagentRootLoad,
  type SubagentTree,
  type SubagentTreeFailure,
  type SubagentTreeRoot,
  toSubagentTree,
} from "./subagent-tree-status";

export type { SubagentTreeCounts, SubagentTreeRow } from "./subagent-tree";
export type { SubagentTree, SubagentTreeRoot } from "./subagent-tree-status";

const UPDATE_NOTICE = "Update the host to see the subagents of subagents.";
const NO_SESSIONS: readonly AgentSessionTranscriptTarget[] = [];

type TreeSnapshot = {
  root: SubagentTreeRoot;
  level: SubagentTreeLevel;
  notice: string | null;
  inventoryFailure: SubagentTreeFailure | null;
  load: SubagentRootLoad;
  tree: SubagentTree;
  /** The sessions that the tree reads, upper levels first. */
  sessions: readonly AgentSessionTranscriptTarget[];
  /** The sessions of the tree that are live in the store now. */
  live: readonly AgentSessionTranscriptTarget[];
};

/**
 * The subagents of a session and their subagents, at all depths, or only its direct subagents. Rows show as soon as their data
 * is known: the live store, the OpenDucktor runs of the host, and one subagent read for each
 * session, with at most four reads in flight. A change rebuilds only the levels whose data changed.
 */
export function useSubagentTree(
  root: SubagentTreeRoot | null,
  { directOnly = false }: { directOnly?: boolean } = {},
): SubagentTree {
  const queryClient = useQueryClient();
  const store = useAgentSessionsContext();
  const { loadAgentSessionHistory, readSessionSubagentHistory: readSubagentHistory } =
    useAgentOperationsContext();
  const readsEnabled = useHostCapability(REMOTE_HISTORY_SUBAGENTS_CAPABILITY);
  const { links, error: inventoryError } = useSubagentInventory(
    root ? { workspaceId: root.workspaceId } : null,
  );
  const liveRuns = subagentLive(useClientConnection());
  const linksByChat = useMemo(
    () => groupByKey(links, (link) => agentChatKey(link.parent)),
    [links],
  );
  const linksById = useMemo(
    () => new Map(links.map((link) => [link.subagentId, link] as const)),
    [links],
  );
  const rootParent = root?.parent;
  const rootLinks = root?.links;
  const rootSegments = useMemo(
    () => (rootParent ? handoffSegments(rootParent, rootLinks) : NO_SESSIONS),
    [rootLinks, rootParent],
  );
  const workspaceId = root?.workspaceId ?? "";
  const inventoryFailure = useMemo(
    (): SubagentTreeFailure | null =>
      inventoryError && {
        kind: "children_failed",
        key: "saved-subagents:failed",
        depth: 0,
        reason: errorMessage(inventoryError),
        retry: () => void refreshSubagentInventory(queryClient, workspaceId),
      },
    [inventoryError, queryClient, workspaceId],
  );
  // The memo keeps rows that retry through these reads, so both have the same lifetime.
  const { reads, memo, readLive, readManaged } = useMemo(
    () => ({
      reads: createSubagentReads({ queryClient, workspaceId, readSubagentHistory }),
      memo: createSubagentTreeMemo(),
      readLive: createLiveSubagentReader(),
      readManaged: createManagedSubagentReader(),
    }),
    [queryClient, readSubagentHistory, workspaceId],
  );
  const last = useRef<TreeSnapshot | null>(null);

  const readTree = (): TreeSnapshot | null => {
    if (!root) return null;
    const live: AgentSessionTranscriptTarget[] = [];
    const runsScope = { runnerId: root.parent.runnerId, workspaceId };
    const level = buildSubagentTree(
      {
        root: root.parent,
        rootChat: root.chat,
        rootSegments,
        readsEnabled,
        directOnly,
        read: (session) => {
          const state = reads.state(session);
          return { messages: state?.data, error: state?.error ?? null };
        },
        live: (session) => {
          const current = store.getSessionSnapshot(session);
          if (!current) return null;
          if (current.livePresence === "present") live.push(session);
          return readLive(session, current.messages);
        },
        pendingCount: (target) => {
          const pending = store.getVisiblePendingInputSnapshot(target);
          return pending.pendingApprovals.length + pending.pendingQuestions.length;
        },
        managed: (chat) => {
          const chatKey = agentChatKey(chat);
          return readManaged(
            chatKey,
            liveRuns.readChat(runsScope, chatKey),
            linksByChat.get(chatKey),
          );
        },
        projectManaged: (messages, source, parent) =>
          projectManagedSubagents(
            createSessionMessagesState(parent.externalSessionId, messages),
            source.runs,
            source.links,
            {
              runnerId: parent.runnerId,
              workspaceId: parent.sessionScope?.workspaceId ?? workspaceId,
            },
          ).items,
        handoffSessions: (meta) => {
          const link = meta.managed && linksById.get(meta.managed.subagentId);
          return link ? handoffSessionsOf(link) : NO_SESSIONS;
        },
        retry: reads.retry,
      },
      memo,
    );
    const rootSession = store.getSessionSnapshot(root.parent);
    const load: SubagentRootLoad = {
      history: rootSession?.historyLoadState,
      historyFailure: rootSession?.historyLoadFailure?.summary,
      waits:
        readsEnabled &&
        [...rootSegments, root.parent].some((session) => reads.state(session)?.data === undefined),
    };
    const notice = readsEnabled ? null : UPDATE_NOTICE;
    const previous = last.current;
    if (
      previous?.level === level &&
      previous.root === root &&
      previous.notice === notice &&
      previous.inventoryFailure === inventoryFailure &&
      previous.load.history === load.history &&
      previous.load.historyFailure === load.historyFailure &&
      previous.load.waits === load.waits &&
      sameItems(previous.live, live)
    ) {
      return previous;
    }
    const sessions = subagentTreeReadOrder(level);
    const snapshot: TreeSnapshot = {
      root,
      level,
      notice,
      inventoryFailure,
      load,
      tree: toSubagentTree(
        level,
        load,
        notice,
        inventoryFailure,
        () => void loadAgentSessionHistory(root.parent),
      ),
      sessions: previous && sameItems(previous.sessions, sessions) ? previous.sessions : sessions,
      live,
    };
    last.current = snapshot;
    return snapshot;
  };
  const subscribe = useCallback(
    (listener: () => void) => {
      const stopStore = store.subscribe(listener);
      const stopReads = reads.subscribe(listener);
      const stopRuns = liveRuns.subscribe(listener);
      return () => {
        stopRuns();
        stopStore();
        stopReads();
      };
    },
    [liveRuns, reads, store],
  );
  const current = useSyncExternalStore(subscribe, readTree, readTree);

  const sessions = current?.sessions ?? NO_SESSIONS;
  useEffect(() => reads.follow(sessions), [reads, sessions]);
  useEffect(() => () => reads.follow(NO_SESSIONS), [reads]);

  // A session that leaves the live store keeps no live state, so its read must catch up.
  const wasLive = useRef(NO_SESSIONS);
  const live = current?.live ?? NO_SESSIONS;
  useEffect(() => {
    const stillLive = new Set(live.map(agentSessionIdentityKey));
    const left = wasLive.current.filter(
      (session) => !stillLive.has(agentSessionIdentityKey(session)),
    );
    wasLive.current = live;
    if (left.length > 0) reads.readAgain(left);
  }, [live, reads]);

  return current?.tree ?? LOADING_SUBAGENT_TREE;
}
