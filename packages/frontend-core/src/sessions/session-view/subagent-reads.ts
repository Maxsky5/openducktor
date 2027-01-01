import { resolveRuntimeProfileId } from "@openducktor/contracts";
import {
  hashKey,
  type Query,
  type QueryClient,
  QueryObserver,
  type QueryState,
  queryOptions,
} from "@tanstack/react-query";
import { normalizeWorkingDirectory } from "../../lib/working-directory";
import { runtimeSessionHistoryRefQueryOptions } from "../../queries/agent-session-history";
import { settingsSnapshotQueryOptions } from "../../queries/workspace";
import type { AgentChatMessage } from "../../types/agent-orchestrator";
import type { AgentOperationsContextValue } from "../../types/session-slices";
import { historyToChatMessages } from "../agent-orchestrator/support/session-history-chat-messages";
import type { SubagentMeta } from "../messages/agent-chat-message-card-model.types";
import type { AgentSessionTranscriptTarget } from "../transcript/agent-session-transcript-target";

/** The subagent reads of one tree that run at the same time. */
const READS_IN_FLIGHT = 4;

type SubagentMessages = readonly AgentChatMessage[];
type SubagentReadState = QueryState<SubagentMessages>;

type SubagentReadsInput = {
  queryClient: QueryClient;
  /** The workspace of the sessions that have no scope. */
  workspaceId: string;
  readSubagentHistory: AgentOperationsContextValue["readSessionSubagentHistory"];
  /** The version of the transcript of a session in the store. */
  transcriptVersion: (session: AgentSessionTranscriptTarget) => number;
};

/** Names the session of a read in its subagent messages, so that each subagent resolves in it. */
const withSourceSession = (
  messages: SubagentMessages,
  sourceSession: NonNullable<SubagentMeta["sourceSession"]>,
): SubagentMessages =>
  messages.map((message) =>
    message.meta?.kind === "subagent"
      ? { ...message, meta: { ...message.meta, sourceSession } }
      : message,
  );

/**
 * Reads only the subagent messages of one session. The read never goes stale by time: the tree
 * reads it again when its session leaves the live store, when its session ran while no tree
 * followed it, when the connection comes back, or when the user retries.
 */
const subagentReadOptions = (
  { queryClient, workspaceId: treeWorkspaceId, readSubagentHistory }: SubagentReadsInput,
  session: AgentSessionTranscriptTarget,
) => {
  const sessionScope = session.sessionScope ?? null;
  const workspaceId = sessionScope?.workspaceId ?? treeWorkspaceId;
  return queryOptions({
    queryKey: [
      "agent-session-subagents",
      session.runnerId,
      workspaceId,
      session.runtimeKind,
      resolveRuntimeProfileId(session.runtimeKind, session.runtimeProfileId),
      normalizeWorkingDirectory(session.workingDirectory),
      session.externalSessionId,
      sessionScope,
    ] as const,
    queryFn: async (): Promise<SubagentMessages> => {
      const ref = await queryClient.fetchQuery(
        runtimeSessionHistoryRefQueryOptions({ ...session, workspaceId, sessionScope }, () =>
          queryClient.ensureQueryData(settingsSnapshotQueryOptions()),
        ),
      );
      const history = await readSubagentHistory(ref);
      const messages = historyToChatMessages(history, {
        role: sessionScope?.kind === "workflow" ? sessionScope.role : null,
      });
      return withSourceSession(messages, { ...session, sessionScope });
    },
    staleTime: Number.POSITIVE_INFINITY,
    // A list that is not on screen has no observer. It shows the same rows when it returns.
    gcTime: Number.POSITIVE_INFINITY,
  });
};

type Followed = { read: () => void; stop: () => void; isLive: boolean };

/**
 * The transcript version of a session when a tree stopped to follow it, or null when the session was
 * live or waited for another read then. Another version at the next follow means that the session ran
 * in the meantime.
 */
const leftVersions = new WeakMap<Query, number | null>();

type SubagentReads = {
  /** The state of the read of a session, or undefined before its first read. */
  state: (session: AgentSessionTranscriptTarget) => SubagentReadState | undefined;
  /** Calls the listener when the messages or the error of a followed session change. */
  subscribe: (listener: () => void) => () => void;
  /**
   * Reads each of these sessions once, in this order, and keeps their results in the cache. Reads a
   * session again when it is no longer in `live`, as it then keeps no live state.
   */
  follow: (
    sessions: readonly AgentSessionTranscriptTarget[],
    live?: readonly AgentSessionTranscriptTarget[],
  ) => void;
  /** An action that reads one session again. The last messages stay until the new ones arrive. */
  retry: (session: AgentSessionTranscriptTarget) => () => void;
};

/**
 * The subagent reads of one tree, with at most four in flight. Each followed session has one query
 * observer for as long as the tree lists it, so a change of one session costs nothing for the
 * others.
 */
export const createSubagentReads = (input: SubagentReadsInput): SubagentReads => {
  const cache = input.queryClient.getQueryCache();
  const listeners = new Set<() => void>();
  const hashes = new WeakMap<AgentSessionTranscriptTarget, string>();
  // The followed sessions, in read order.
  let followed = new Map<string, Followed>();
  const readAgainHashes = new Set<string>();

  const hashOf = (session: AgentSessionTranscriptTarget): string => {
    let hash = hashes.get(session);
    if (hash === undefined) {
      hash = hashKey(subagentReadOptions(input, session).queryKey);
      hashes.set(session, hash);
    }
    return hash;
  };
  let stopInvalidations: (() => void) | null = null;
  const stateOf = (hash: string) => cache.get<SubagentMessages>(hash)?.state;

  const needsRead = (hash: string, state: SubagentReadState | undefined): boolean => {
    if (!state || state.status === "pending" || readAgainHashes.has(hash)) return true;
    // A reconnect invalidates the reads. A failed read is invalidated too, and waits for a retry.
    return state.status === "success" && state.isInvalidated;
  };

  const startReads = () => {
    let free = READS_IN_FLIGHT;
    const waiting: string[] = [];
    for (const hash of followed.keys()) {
      const state = stateOf(hash);
      // A read that waits for the connection also holds its slot, so a reconnect starts four.
      if (state && state.fetchStatus !== "idle") free -= 1;
      else if (needsRead(hash, state)) waiting.push(hash);
    }
    for (const hash of waiting.slice(0, Math.max(0, free))) {
      readAgainHashes.delete(hash);
      // The query keeps an error, and the tree shows it with a retry.
      followed.get(hash)?.read();
    }
  };

  const observe = (session: AgentSessionTranscriptTarget): Followed => {
    const hash = hashOf(session);
    // The reader starts each read itself, so the observer only keeps the query and reports it.
    const observer = new QueryObserver(input.queryClient, {
      ...subagentReadOptions(input, session),
      enabled: false,
    });
    let last = stateOf(hash);
    const stop = observer.subscribe(() => {
      const state = stateOf(hash);
      const changed = state?.data !== last?.data || state?.error !== last?.error;
      last = state;
      if (state?.fetchStatus === "idle") startReads();
      if (changed) for (const listener of listeners) listener();
    });
    return {
      read: () => void observer.refetch(),
      stop: () => {
        const query = cache.get(hash);
        const missesEnd = followed.get(hash)?.isLive || readAgainHashes.has(hash);
        if (query) leftVersions.set(query, missesEnd ? null : input.transcriptVersion(session));
        stop();
      },
      isLive: false,
    };
  };

  // The observers are disabled, so the client does not read an invalidated query itself.
  const watchInvalidations = () =>
    cache.subscribe((event) => {
      if (event.type !== "updated" || event.action.type !== "invalidate") return;
      if (followed.has(event.query.queryHash)) startReads();
    });

  const ranSinceLeft = (hash: string, session: AgentSessionTranscriptTarget): boolean => {
    const query = cache.get(hash);
    const left = query && leftVersions.get(query);
    return left !== undefined && left !== input.transcriptVersion(session);
  };

  return {
    state: (session) => stateOf(hashOf(session)),
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    follow: (sessions, live = []) => {
      const liveHashes = new Set(live.map(hashOf));
      const next = new Map<string, Followed>();
      for (const session of sessions) {
        const hash = hashOf(session);
        if (next.has(hash)) continue;
        const current = followed.get(hash);
        const entry = current ?? observe(session);
        const isLive = liveHashes.has(hash);
        const missedEnd = current ? current.isLive : ranSinceLeft(hash, session);
        if (!isLive && missedEnd) readAgainHashes.add(hash);
        entry.isLive = isLive;
        next.set(hash, entry);
      }
      for (const [hash, { stop }] of followed) {
        if (next.has(hash)) continue;
        stop();
        readAgainHashes.delete(hash);
      }
      followed = next;
      if (followed.size > 0) {
        stopInvalidations ??= watchInvalidations();
      } else {
        stopInvalidations?.();
        stopInvalidations = null;
      }
      startReads();
    },
    retry: (session) => () => {
      const hash = hashOf(session);
      if (followed.has(hash)) readAgainHashes.add(hash);
      startReads();
    },
  };
};
