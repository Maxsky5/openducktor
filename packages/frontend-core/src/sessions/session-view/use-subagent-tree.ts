import {
  REMOTE_HISTORY_SUBAGENTS_CAPABILITY,
  resolveRuntimeProfileId,
  type AgentChatRef,
  type HandoffLink,
  type SubagentLink,
} from "@openducktor/contracts";
import { agentSessionScopeForChat } from "@openducktor/core";
import {
  hashKey,
  type QueryClient,
  type QueryState,
  queryOptions,
  useQueries,
  useQueryClient,
} from "@tanstack/react-query";
import { useEffect, useEffectEvent, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { useHostCapability } from "../../connection/use-host-capability";
import {
  agentChatKey,
  agentSessionIdentityKey,
  handoffLinkIdentities,
  matchesAgentSessionIdentity,
} from "../../lib/agent-session-identity";
import { normalizeWorkingDirectory } from "../../lib/working-directory";
import { runtimeSessionHistoryRefQueryOptions } from "../../queries/agent-session-history";
import { useSubagentInventory } from "../../queries/subagents";
import { settingsSnapshotQueryOptions } from "../../queries/workspace";
import type { AgentChatMessage, AgentSessionState } from "../../types/agent-orchestrator";
import { createSessionMessagesState } from "../agent-orchestrator/support/messages";
import { historyToChatMessages } from "../agent-orchestrator/support/session-history-chat-messages";
import { useAgentOperationsContext, useAgentSessionsContext } from "../session-contexts";
import { activeSideChatSession } from "../side-chat-model";
import { useSubagentRuns } from "../subagent-live";
import type { AgentSessionTranscriptTarget } from "../transcript/agent-session-transcript-target";
import { projectManagedSubagents } from "../transcript/managed-subagents";
import {
  buildSubagentTree,
  createSubagentTreeMemo,
  type ManagedSubagentSource,
  type SubagentTreeCounts,
  type SubagentTreeLevel,
  type SubagentTreeReadNode,
  type SubagentTreeRow,
  subagentTreeReadOrder,
} from "./subagent-tree";

export type { SubagentTreeRow, SubagentTreeCounts } from "./subagent-tree";

export type SubagentRootStatus =
  | { kind: "loading" }
  | { kind: "failed"; reason: string; retry: () => void }
  | { kind: "ready" };

export type SubagentTreeRoot = {
  workspaceId: string;
  parent: AgentSessionTranscriptTarget;
  /** The chat of the session. The tree adds the OpenDucktor subagents of this chat. */
  chat: AgentChatRef | null;
  /** The runtime handoffs of the chat. The tree reads the earlier sessions too. */
  links: readonly HandoffLink[] | undefined;
  /** The history load of the session in the store. */
  status: SubagentRootStatus;
};

export type SubagentTree = {
  status: SubagentRootStatus;
  /** Set when the host cannot read the subagents of subagents. */
  notice: string | null;
  /** Flat, in display order. */
  rows: readonly SubagentTreeRow[];
  counts: SubagentTreeCounts;
};

/** The reads of the subagents of one tree that run at the same time. */
const READS_IN_FLIGHT = 4;
const UPDATE_NOTICE = "Update the host to see the subagents of subagents.";
const NO_ROWS: readonly SubagentTreeRow[] = [];

const subagentReadKey = (workspaceId: string, session: AgentSessionTranscriptTarget) =>
  [
    "agent-session-subagents",
    session.runnerId,
    workspaceId,
    session.runtimeKind,
    resolveRuntimeProfileId(session.runtimeKind, session.runtimeProfileId),
    normalizeWorkingDirectory(session.workingDirectory),
    session.externalSessionId,
    session.sessionScope ?? null,
  ] as const;

/**
 * Reads only the subagent messages of one session. The read never goes stale by time: the tree
 * reads it again when its session leaves the live store, or when the user retries.
 */
const subagentReadOptions = (
  queryClient: QueryClient,
  workspaceId: string,
  session: AgentSessionTranscriptTarget,
  readSubagentHistory: ReturnType<typeof useAgentOperationsContext>["readSessionSubagentHistory"],
) =>
  queryOptions({
    queryKey: subagentReadKey(workspaceId, session),
    queryFn: async (): Promise<readonly AgentChatMessage[]> => {
      const scope = session.sessionScope ?? null;
      const ref = await queryClient.fetchQuery(
        runtimeSessionHistoryRefQueryOptions({ ...session, workspaceId, sessionScope: scope }, () =>
          queryClient.ensureQueryData(settingsSnapshotQueryOptions()),
        ),
      );
      const history = await readSubagentHistory(ref);
      return historyToChatMessages(history, {
        role: scope?.kind === "workflow" ? scope.role : null,
      });
    },
    staleTime: Number.POSITIVE_INFINITY,
    refetchOnWindowFocus: false,
    retry: false,
  });

const workspaceOf = (session: AgentSessionTranscriptTarget, fallback: string) =>
  session.sessionScope?.workspaceId ?? fallback;

const isSubagentMessage = (message: AgentChatMessage) => message.meta?.kind === "subagent";

const sameItems = <Value>(left: readonly Value[], right: readonly Value[]) =>
  left.length === right.length && left.every((value, index) => value === right[index]);

/** The earlier sessions of a chat whose runtime changed, oldest first. */
const handoffSegments = (
  session: AgentSessionTranscriptTarget,
  links: readonly HandoffLink[] | undefined,
): AgentSessionTranscriptTarget[] => {
  const last = links?.at(-1);
  if (!links || !last || !matchesAgentSessionIdentity(session, handoffLinkIdentities(last).to)) {
    return [];
  }
  return links.map((link) => ({
    ...handoffLinkIdentities(link).from,
    runtimeProfileId: link.from.runtimeProfileId,
    sessionScope: session.sessionScope ?? null,
  }));
};

const linkSegments = new WeakMap<SubagentLink, AgentSessionTranscriptTarget[]>();

/** The earlier sessions of an OpenDucktor subagent that changed its runtime, oldest first. */
const handoffSessionsOf = (link: SubagentLink): AgentSessionTranscriptTarget[] => {
  let segments = linkSegments.get(link);
  if (!segments) {
    const sessionScope = agentSessionScopeForChat(link.child);
    segments = (activeSideChatSession(link).links ?? []).map((item) => ({
      ...handoffLinkIdentities(item).from,
      runtimeProfileId: item.from.runtimeProfileId,
      sessionScope,
    }));
    linkSegments.set(link, segments);
  }
  return segments;
};

/** The OpenDucktor runs and links of each chat, by chat key. */
const managedByChat = (
  runs: ReturnType<typeof useSubagentRuns>["runs"],
  links: readonly SubagentLink[],
): Map<string, ManagedSubagentSource> => {
  const byChat = new Map<
    string,
    { runs: ManagedSubagentSource["runs"][number][]; links: SubagentLink[] }
  >();
  const entry = (chat: AgentChatRef) => {
    const key = agentChatKey(chat);
    let found = byChat.get(key);
    if (!found) {
      found = { runs: [], links: [] };
      byChat.set(key, found);
    }
    return found;
  };
  for (const item of runs) entry(item.parent).runs.push(item.run);
  for (const link of links) entry(link.parent).links.push(link);
  return byChat;
};

type TreeSnapshot = {
  tree: SubagentTree;
  reads: readonly SubagentTreeReadNode[];
  /** The sessions of the tree that are live in the store now. */
  live: ReadonlySet<string>;
};

/**
 * The subagents of a session and their subagents, at all depths. Rows show as soon as their data
 * is known: the live store, the OpenDucktor runs of the host, and one subagent read for each
 * session, with at most four reads in flight. A store change rebuilds only the levels whose data
 * changed.
 */
export function useSubagentTree(root: SubagentTreeRoot | null): SubagentTree {
  const queryClient = useQueryClient();
  const store = useAgentSessionsContext();
  const { readSessionSubagentHistory } = useAgentOperationsContext();
  const readsEnabled = useHostCapability(REMOTE_HISTORY_SUBAGENTS_CAPABILITY) && root !== null;
  const { links } = useSubagentInventory(root ? { workspaceId: root.workspaceId } : null);
  const { runs } = useSubagentRuns(
    root ? { runnerId: root.parent.runnerId, workspaceId: root.workspaceId } : null,
  );
  const managed = useMemo(() => managedByChat(runs, links), [runs, links]);
  const linksById = useMemo(
    () => new Map(links.map((link) => [link.subagentId, link] as const)),
    [links],
  );
  const rootSegments = useMemo(
    () => (root ? handoffSegments(root.parent, root.links) : []),
    [root],
  );
  const workspaceId = root?.workspaceId ?? "";
  const optionsFor = (session: AgentSessionTranscriptTarget) =>
    subagentReadOptions(
      queryClient,
      workspaceOf(session, workspaceId),
      session,
      readSessionSubagentHistory,
    );
  const refetch = (session: AgentSessionTranscriptTarget) => {
    void queryClient
      .fetchQuery({ ...optionsFor(session), staleTime: 0 })
      // The query keeps the error, and the tree shows it with a retry.
      .catch(() => undefined);
  };

  // The caches of this tree. They live as long as the tree and need no render.
  const [caches] = useState(() => ({
    memo: createSubagentTreeMemo(),
    hashes: new WeakMap<AgentSessionTranscriptTarget, string>(),
    live: new Map<
      string,
      { messages: AgentSessionState["messages"]; subagents: AgentChatMessage[] }
    >(),
  }));
  const last = useRef<{
    level: SubagentTreeLevel;
    root: SubagentTreeRoot;
    rootReads: readonly RootRead[];
    readsEnabled: boolean;
    snapshot: TreeSnapshot;
  } | null>(null);

  const readState = (session: AgentSessionTranscriptTarget) => {
    let hash = caches.hashes.get(session);
    if (hash === undefined) {
      hash = hashKey(subagentReadKey(workspaceOf(session, workspaceId), session));
      caches.hashes.set(session, hash);
    }
    return queryClient.getQueryCache().get<readonly AgentChatMessage[]>(hash)?.state;
  };

  // The tree reads the store and the query cache. The store subscription and the query observers
  // below render it again when one of them changes.
  const readTree = (): TreeSnapshot | null => {
    if (!root) return null;
    const live = new Set<string>();
    const level = buildSubagentTree(
      {
        root: root.parent,
        rootChat: root.chat,
        rootSegments,
        readsEnabled,
        read: (session) => {
          const state = readState(session);
          return { messages: state?.data, error: state?.error ?? null };
        },
        live: (session) => {
          const current = store.getSessionSnapshot(session);
          if (!current) return null;
          const key = agentSessionIdentityKey(session);
          if (current.livePresence === "present") live.add(key);
          const cached = caches.live.get(key);
          if (cached?.messages === current.messages) return cached.subagents;
          const next = current.messages.items.filter(isSubagentMessage);
          // A streamed text part keeps the same subagent messages, so the level stays the same.
          const subagents = cached && sameItems(cached.subagents, next) ? cached.subagents : next;
          caches.live.set(key, { messages: current.messages, subagents });
          return subagents;
        },
        pendingCount: (target) => {
          const pending = store.getVisiblePendingInputSnapshot(target);
          return pending.pendingApprovals.length + pending.pendingQuestions.length;
        },
        managed: (chat) => managed.get(agentChatKey(chat)) ?? null,
        projectManaged: (messages, source, parent) =>
          projectManagedSubagents(
            createSessionMessagesState(parent.externalSessionId, messages),
            source.runs,
            source.links,
            { runnerId: parent.runnerId, workspaceId: workspaceOf(parent, root.workspaceId) },
          ).items,
        handoffSessions: (meta) => {
          const link = meta.managed && linksById.get(meta.managed.subagentId);
          return link ? handoffSessionsOf(link) : [];
        },
        retry: (session) => () => refetch(session),
      },
      caches.memo,
    );
    // The root and its earlier handoff sessions decide the status of a tree without rows.
    const rootReads: RootRead[] = readsEnabled
      ? [...rootSegments, root.parent].map((session) => ({ session, state: readState(session) }))
      : [];
    const previous = last.current;
    if (
      previous &&
      previous.level === level &&
      previous.root === root &&
      sameItems(
        previous.rootReads.map((read) => read.state),
        rootReads.map((read) => read.state),
      ) &&
      previous.readsEnabled === readsEnabled &&
      sameItems([...previous.snapshot.live], [...live])
    ) {
      return previous.snapshot;
    }
    const tree = toSubagentTree(level, root, rootReads, refetch);
    if (!readsEnabled) tree.notice = UPDATE_NOTICE;
    const snapshot: TreeSnapshot = {
      tree,
      reads: previous?.level === level ? previous.snapshot.reads : subagentTreeReadOrder(level),
      live,
    };
    last.current = { level, root, rootReads, readsEnabled, snapshot };
    return snapshot;
  };
  const current = useSyncExternalStore(store.subscribe, readTree, readTree);
  const reads = current?.reads ?? NO_READS;

  // At most four reads run at a time, in breadth-first order, so upper levels show first.
  let slots = READS_IN_FLIGHT;
  for (const node of reads) {
    if (readState(node.session)?.fetchStatus === "fetching") slots -= 1;
  }
  useQueries({
    queries: reads.map((node) => {
      const state = readState(node.session);
      const settled = state?.data !== undefined || state?.status === "error";
      const fetching = state?.fetchStatus === "fetching";
      const enabled = readsEnabled && !settled && (fetching || slots > 0);
      if (enabled && !fetching) slots -= 1;
      return { ...optionsFor(node.session), enabled };
    }),
    combine: (results) => results.map((result) => result.fetchStatus + result.status).join(),
  });

  // A session that leaves the live store keeps no live state, so its read must catch up.
  const wasLive = useRef<ReadonlySet<string>>(new Set());
  const liveSessions = current?.live;
  const refetchLeft = useEffectEvent((sessions: ReadonlySet<string>) => {
    for (const node of reads) {
      if (wasLive.current.has(node.key) && !sessions.has(node.key)) refetch(node.session);
    }
    wasLive.current = sessions;
  });
  useEffect(() => {
    if (liveSessions) refetchLeft(liveSessions);
  }, [liveSessions]);

  return current?.tree ?? LOADING_TREE;
}

const NO_READS: readonly SubagentTreeReadNode[] = [];

const emptyTreeCounts = (): SubagentTreeCounts => ({
  running: 0,
  waiting_for_input: 0,
  done: 0,
  failed: 0,
  cancelled: 0,
  unknown: 0,
  total: 0,
});

const LOADING_TREE: SubagentTree = {
  status: { kind: "loading" },
  notice: null,
  rows: NO_ROWS,
  counts: emptyTreeCounts(),
};

type RootRead = {
  session: AgentSessionTranscriptTarget;
  state: QueryState<readonly AgentChatMessage[]> | undefined;
};

/**
 * The status of a tree. Without known rows, the tree fails when the root history or a read of the
 * root or of its earlier handoff sessions failed. It loads while one of them has no answer yet,
 * also before its query exists.
 */
const toSubagentTree = (
  built: SubagentTreeLevel,
  root: SubagentTreeRoot,
  rootReads: readonly RootRead[],
  retry: (session: AgentSessionTranscriptTarget) => void,
): SubagentTree => {
  const tree = { notice: null, rows: built.rows, counts: built.counts };
  if (built.counts.total > 0) return { ...tree, status: { kind: "ready" } };
  if (root.status.kind === "failed") return { ...tree, rows: NO_ROWS, status: root.status };
  const failed = rootReads.filter((read) => read.state?.status === "error");
  if (failed.length > 0) {
    return {
      ...tree,
      rows: NO_ROWS,
      status: {
        kind: "failed",
        reason: failed[0]!.state?.error?.message ?? "Could not load the subagents.",
        retry: () => {
          for (const read of failed) retry(read.session);
        },
      },
    };
  }
  const loading =
    root.status.kind === "loading" || rootReads.some((read) => read.state?.data === undefined);
  return { ...tree, rows: NO_ROWS, status: loading ? { kind: "loading" } : { kind: "ready" } };
};
