import {
  REMOTE_HISTORY_SUBAGENTS_CAPABILITY,
  resolveRuntimeProfileId,
  type AgentChatRef,
  type SubagentLink,
} from "@openducktor/contracts";
import { agentSessionScopeForChat } from "@openducktor/core";
import {
  type QueryClient,
  type QueryState,
  queryOptions,
  useQueries,
  useQueryClient,
} from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useSyncExternalStore } from "react";
import { useHostCapability } from "../../connection/use-host-capability";
import { agentChatKey, handoffLinkIdentities } from "../../lib/agent-session-identity";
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
  type SubagentSessionRead,
  type SubagentTreeCounts,
  type SubagentTreeReadNode,
  type SubagentTreeRow,
} from "./subagent-tree";

export type { SubagentTreeRow, SubagentTreeCounts } from "./subagent-tree";

export type SubagentRootStatus =
  | { kind: "loading" }
  | { kind: "failed"; reason: string; retry: () => void }
  | { kind: "ready" };

export type SubagentTreeRoot = {
  workspaceId: string;
  parent: AgentSessionTranscriptTarget;
  /** The transcript of the session, with its earlier handoff segments. */
  messages: readonly AgentChatMessage[] | undefined;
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
const NO_MESSAGES: readonly AgentChatMessage[] = [];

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

type LiveEntry = { session: AgentSessionState | null; subagents: readonly AgentChatMessage[] };

const liveSubagents = new WeakMap<AgentSessionState["messages"], readonly AgentChatMessage[]>();

const liveEntry = (session: AgentSessionState | null): LiveEntry => {
  if (!session) return { session, subagents: NO_MESSAGES };
  let subagents = liveSubagents.get(session.messages);
  if (!subagents) {
    subagents = session.messages.items.filter((message) => message.meta?.kind === "subagent");
    liveSubagents.set(session.messages, subagents);
  }
  return { session, subagents };
};

const workspaceOf = (session: AgentSessionTranscriptTarget, fallback: string) =>
  session.sessionScope?.workspaceId ?? fallback;

/**
 * The subagents of a session and their subagents, at all depths. Rows show as soon as their data
 * is known: the live store, the transcript of the root, and one subagent read for each session,
 * with at most four reads in flight.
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
  const linksById = useMemo(
    () => new Map(links.map((link) => [link.subagentId, link] as const)),
    [links],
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
  const projectChat = (
    messages: readonly AgentChatMessage[],
    chat: AgentChatRef,
    parent: AgentSessionTranscriptTarget,
  ) => {
    const key = agentChatKey(chat);
    return projectManagedSubagents(
      createSessionMessagesState(parent.externalSessionId, messages),
      runs.filter((item) => agentChatKey(item.parent) === key).map((item) => item.run),
      links.filter((item) => agentChatKey(item.parent) === key),
      { runnerId: parent.runnerId, workspaceId: workspaceOf(parent, workspaceId) },
    ).items;
  };

  // The tree reads the store and the query cache. The store subscription and the query observers
  // below render it again when one of them changes. Each value that the build reads is an input,
  // so the tree keeps its identity while they stay the same.
  const built = useRef<{ inputs: unknown[]; result: BuiltTree } | null>(null);
  const readTree = (): BuiltTree | null => {
    if (!root) return null;
    const inputs: unknown[] = [root, readsEnabled, links, runs];
    const readState = (session: AgentSessionTranscriptTarget) => {
      const state = queryClient.getQueryState<readonly AgentChatMessage[]>(
        subagentReadKey(workspaceOf(session, root.workspaceId), session),
      );
      inputs.push(state);
      return state;
    };
    const tree = buildSubagentTree({
      rootParent: root.parent,
      rootMessages: root.messages,
      readsEnabled,
      read: (session): SubagentSessionRead => {
        const state = readState(session);
        return { messages: state?.data, error: state?.error ?? null };
      },
      live: (session) => {
        const entry = liveEntry(store.getSessionSnapshot(session));
        inputs.push(entry.subagents, entry.session?.livePresence);
        return entry.session ? entry.subagents : null;
      },
      pendingCount: (target) => {
        const pending = store.getVisiblePendingInputSnapshot(target);
        inputs.push(pending);
        return pending.pendingApprovals.length + pending.pendingQuestions.length;
      },
      projectManaged: projectChat,
      handoffSessions: (meta) => {
        const link = meta.managed && linksById.get(meta.managed.subagentId);
        return link ? handoffSessionsOf(link) : [];
      },
      retry: (session) => () => refetch(session),
    });
    const rootRead = readsEnabled ? readState(root.parent) : undefined;
    const previous = built.current;
    if (
      previous &&
      previous.inputs.length === inputs.length &&
      previous.inputs.every((value, index) => value === inputs[index])
    ) {
      return previous.result;
    }
    const result: BuiltTree = {
      tree: toSubagentTree(tree, root, rootRead, () => refetch(root.parent)),
      reads: tree.reads,
    };
    if (!readsEnabled) result.tree.notice = UPDATE_NOTICE;
    built.current = { inputs, result };
    return result;
  };
  const current = useSyncExternalStore(store.subscribe, readTree, readTree);
  const reads = current?.reads ?? NO_READS;

  // At most four reads run at a time, in breadth-first order, so upper levels show first.
  let slots = READS_IN_FLIGHT;
  for (const node of reads) {
    if (queryClient.getQueryState(optionsFor(node.session).queryKey)?.fetchStatus === "fetching") {
      slots -= 1;
    }
  }
  useQueries({
    queries: reads.map((node) => {
      const options = optionsFor(node.session);
      const state = queryClient.getQueryState(options.queryKey);
      const settled = state?.data !== undefined || state?.status === "error";
      const fetching = state?.fetchStatus === "fetching";
      const enabled = readsEnabled && !settled && (fetching || slots > 0);
      if (enabled && !fetching) slots -= 1;
      return { ...options, enabled };
    }),
    combine: (results) => results.map((result) => result.fetchStatus + result.status).join(),
  });

  // A session that leaves the live store keeps no live state, so its read must catch up.
  const wasLive = useRef(new Map<string, boolean>());
  useEffect(() => {
    const next = new Map<string, boolean>();
    for (const node of reads) {
      const isLive = store.getSessionSnapshot(node.session)?.livePresence === "present";
      next.set(node.key, isLive);
      if (wasLive.current.get(node.key) && !isLive) refetch(node.session);
    }
    wasLive.current = next;
  });

  return current?.tree ?? LOADING_TREE;
}

type BuiltTree = { tree: SubagentTree; reads: readonly SubagentTreeReadNode[] };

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

/**
 * The status of a tree. Without known rows, the tree loads while the root history or the root
 * read runs, and fails when one of them failed.
 */
const toSubagentTree = (
  built: ReturnType<typeof buildSubagentTree>,
  root: SubagentTreeRoot,
  rootRead: QueryState<readonly AgentChatMessage[]> | undefined,
  retryRootRead: () => void,
): SubagentTree => {
  const tree = { notice: null, rows: built.rows, counts: built.counts };
  if (built.counts.total > 0) return { ...tree, status: { kind: "ready" } };
  if (root.status.kind === "failed") return { ...tree, rows: NO_ROWS, status: root.status };
  if (rootRead?.status === "error") {
    return {
      ...tree,
      rows: NO_ROWS,
      status: {
        kind: "failed",
        reason: rootRead.error?.message ?? "Could not load the subagents.",
        retry: retryRootRead,
      },
    };
  }
  const loading =
    root.status.kind === "loading" || (rootRead !== undefined && rootRead.data === undefined);
  return { ...tree, rows: NO_ROWS, status: loading ? { kind: "loading" } : { kind: "ready" } };
};

/** The earlier sessions of an OpenDucktor subagent that changed its runtime, oldest first. */
const handoffSessionsOf = (link: SubagentLink): AgentSessionTranscriptTarget[] => {
  const handoff = activeSideChatSession(link).links ?? [];
  const sessionScope = agentSessionScopeForChat(link.child);
  return handoff.map((item) => ({
    ...handoffLinkIdentities(item).from,
    runtimeProfileId: item.from.runtimeProfileId,
    sessionScope,
  }));
};
