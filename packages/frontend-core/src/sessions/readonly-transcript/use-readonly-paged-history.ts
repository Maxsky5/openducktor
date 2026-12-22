import type {
  AgentSessionHistoryMessage,
  AgentSessionHistoryPage,
  PolicyBoundSessionRef,
} from "@openducktor/core";
import {
  type InfiniteData,
  infiniteQueryOptions,
  type QueryClient,
  type QueryKey,
  replaceEqualDeep,
  skipToken,
  useInfiniteQuery,
} from "@tanstack/react-query";
import { useCallback, useMemo, useState } from "react";
import { agentSessionIdentityKey } from "../../lib/agent-session-identity";
import {
  DEFAULT_REMOTE_HISTORY_PAGING,
  SESSION_HISTORY_STALE_TIME_MS,
  sessionHistoryPagesQueryOptions,
} from "../../queries/agent-session-history";
import type {
  AgentChatMessage,
  AgentQuestionRequest,
  SessionHistoryPaginationState,
} from "../../types/agent-orchestrator";
import type { AgentOperationsContextValue } from "../../types/session-slices";
import type { SessionHistoryPagingOptions } from "../agent-orchestrator/history/session-history-loader";
import { historyToChatMessages } from "../agent-orchestrator/support/session-history-chat-messages";
import { errorMessageFromUnknown } from "./runtime-transcript-error";

const SKIPPED_PAGES_KEY = ["runtime-transcript-session-history-pages", "skipped"] as const;

const skippedSessionHistoryPagesQueryOptions = infiniteQueryOptions<
  AgentSessionHistoryPage,
  Error,
  InfiniteData<AgentSessionHistoryPage, string | undefined>,
  QueryKey,
  string | undefined
>({
  queryKey: SKIPPED_PAGES_KEY,
  initialPageParam: undefined,
  queryFn: skipToken,
  getNextPageParam: () => undefined,
  staleTime: SESSION_HISTORY_STALE_TIME_MS,
  refetchOnWindowFocus: false,
});

type ReadonlyPagedHistoryResult = {
  messages: AgentSessionHistoryMessage[] | undefined;
  /** Converted chat messages with unchanged tail message references preserved across prepends. */
  chatMessages: AgentChatMessage[] | undefined;
  pendingQuestions: AgentQuestionRequest[] | undefined;
  historyPagination: SessionHistoryPaginationState | undefined;
  initialError: Error | null;
  isFetching: boolean;
  refetch: () => Promise<void>;
  loadEarlier: (() => void) | null;
};

const hasSubagentPart = (message: AgentSessionHistoryMessage): boolean =>
  message.role === "assistant" && message.parts.some((part) => part.kind === "subagent");

const mergeReadonlyHistoryPages = (
  pages: readonly AgentSessionHistoryPage[],
): AgentSessionHistoryMessage[] => {
  const ordered: AgentSessionHistoryMessage[] = [];
  const seenAcrossPages = new Set<string>();
  for (let index = pages.length - 1; index >= 0; index -= 1) {
    const page = pages[index];
    if (!page) continue;
    const pageNonSubagentIds: string[] = [];
    for (const message of page.messages) {
      // Codex legitimately emits start and completion subagent records with the same messageId;
      // preserve every record within a page and across subagent lifecycle updates so
      // `historyToChatMessages` merges them into one final card.
      if (!hasSubagentPart(message)) {
        if (seenAcrossPages.has(message.messageId)) continue;
        pageNonSubagentIds.push(message.messageId);
      }
      ordered.push(message);
    }
    for (const id of pageNonSubagentIds) {
      seenAcrossPages.add(id);
    }
  }
  return ordered;
};

const preserveUnchangedChatMessages = (
  previous: readonly AgentChatMessage[] | undefined,
  next: readonly AgentChatMessage[],
): AgentChatMessage[] => {
  if (!previous || previous.length === 0) return [...next];
  const byId = new Map<string, AgentChatMessage>();
  for (const item of previous) {
    if (!byId.has(item.id)) byId.set(item.id, item);
  }
  return next.map((item) => {
    const existing = byId.get(item.id);
    return existing ? replaceEqualDeep(existing, item) : item;
  });
};

type StableReadonlyChatMessagesState = {
  readonly sessionKey: string | null;
  readonly history: readonly AgentSessionHistoryMessage[] | undefined;
  readonly chatMessages: AgentChatMessage[] | undefined;
};

/** The page bounds of a read-only transcript. They are a part of the query key of its pages. */
export const readonlyHistoryPageBounds = (
  options: SessionHistoryPagingOptions | null | undefined,
) => ({
  limit: options?.limit ?? DEFAULT_REMOTE_HISTORY_PAGING.limit,
  maxBytes: options?.maxBytes ?? DEFAULT_REMOTE_HISTORY_PAGING.maxBytes,
  includeSystemPrompt:
    options?.includeSystemPrompt ?? DEFAULT_REMOTE_HISTORY_PAGING.includeSystemPrompt,
});

/** Loads a read-only transcript page by page from a remote host with compact history pagination. */
export const useReadonlyPagedHistory = ({
  enabled,
  runtimeSessionRef,
  readSessionHistoryPage,
  queryClient,
  pagingOptions,
}: {
  enabled: boolean;
  runtimeSessionRef: PolicyBoundSessionRef | null;
  readSessionHistoryPage: AgentOperationsContextValue["readSessionHistoryPage"];
  queryClient: QueryClient;
  pagingOptions?: SessionHistoryPagingOptions | null | undefined;
}): ReadonlyPagedHistoryResult => {
  const canQuery = enabled && runtimeSessionRef !== null;
  const query = useInfiniteQuery(
    canQuery
      ? sessionHistoryPagesQueryOptions(
          {
            ...runtimeSessionRef,
            ...readonlyHistoryPageBounds(pagingOptions),
          },
          readSessionHistoryPage,
          queryClient,
        )
      : skippedSessionHistoryPagesQueryOptions,
  );

  const pages = query.data?.pages;
  const messages = useMemo(() => (pages ? mergeReadonlyHistoryPages(pages) : undefined), [pages]);

  // Preserve tail `AgentChatMessage` object identity across earlier-page prepends so downstream
  // transcript row memoization and mobile `isPureTranscriptPrepend` see unchanged tail rows.
  const sessionKey = runtimeSessionRef ? agentSessionIdentityKey(runtimeSessionRef) : null;
  const [stableChat, setStableChat] = useState<StableReadonlyChatMessagesState>(() => ({
    sessionKey,
    history: undefined,
    chatMessages: undefined,
  }));
  let chatMessages = stableChat.chatMessages;
  if (stableChat.sessionKey !== sessionKey || stableChat.history !== messages) {
    const previousMessages =
      stableChat.sessionKey === sessionKey ? stableChat.chatMessages : undefined;
    const nextChatMessages = messages
      ? preserveUnchangedChatMessages(
          previousMessages,
          historyToChatMessages(messages, { role: null }),
        )
      : undefined;
    chatMessages = nextChatMessages;
    setStableChat({
      sessionKey,
      history: messages,
      chatMessages: nextChatMessages,
    });
  }

  const pendingQuestions = pages?.[0]?.pendingQuestions;
  const historyPagination = useMemo<SessionHistoryPaginationState | undefined>(() => {
    if (!pages || pages.length === 0) return undefined;
    const oldest = pages.at(-1);
    const nextCursor =
      oldest?.hasEarlier && oldest.nextBeforeMessageId ? oldest.nextBeforeMessageId : null;
    return {
      hasEarlier: nextCursor !== null,
      nextBeforeMessageId: nextCursor,
      loadingEarlier: query.isFetchingNextPage,
      earlierError: query.isFetchNextPageError
        ? errorMessageFromUnknown(query.error, "Failed to load earlier messages.")
        : null,
    };
  }, [pages, query.error, query.isFetchNextPageError, query.isFetchingNextPage]);

  const { fetchNextPage, hasNextPage, isFetching, refetch } = query;
  const refetchPages = useCallback(async () => {
    await refetch();
  }, [refetch]);
  const loadEarlier = useCallback(() => {
    if (!hasNextPage || isFetching) return;
    void fetchNextPage();
  }, [fetchNextPage, hasNextPage, isFetching]);

  return {
    messages,
    chatMessages,
    pendingQuestions,
    historyPagination,
    initialError: query.isFetchNextPageError ? null : query.error,
    isFetching: query.isFetching,
    refetch: refetchPages,
    loadEarlier: canQuery ? loadEarlier : null,
  };
};
