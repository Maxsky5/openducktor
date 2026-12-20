import type { AgentSessionHistoryPage } from "@openducktor/core";
import type {
  AgentChatMessage,
  AgentSessionState,
  SessionHistoryPaginationState,
} from "../../../types/agent-orchestrator";
import { projectBackgroundQuestions } from "./background-questions";
import { confirmsLocalAcceptedUserMessage, mergeHistoryMessages } from "./history-message-merge";
import { matchesLoadedTool } from "./history-tool-message-merge";
import { settleImageGenerationMessages } from "./image-generation-settlement";
import { createSessionMessagesState, sessionMessageSourceId } from "./messages";
import {
  historyToChatMessages,
  mergeLoadedSessionPendingQuestions,
} from "./session-history-chat-messages";
import { isSessionSystemPromptMessage } from "./session-prompt";
import {
  areDifferentSubagentCalls,
  buildSubagentMessageIndex,
  findCurrentSubagentMessagesForLoadedHistory,
  isSubagentMessage,
  mergeSubagentMessages,
} from "./subagent-messages";

const leadingSystemPromptCount = (items: readonly AgentChatMessage[]): number => {
  let end = 0;
  while (end < items.length) {
    const item = items[end];
    if (!item || !isSessionSystemPromptMessage(item)) break;
    end += 1;
  }
  return end;
};

type TailOverlap =
  | { readonly kind: "none" }
  | { readonly kind: "at_start" }
  | { readonly kind: "after_prefix"; readonly prefixEnd: number };

const matchesLoadedPageItem = ({
  item,
  pageMessageIds,
  loadedSubagentCorrelationKeys,
  loadedSubagentKeysBySessionId,
  loadedUserMessages,
  loadedToolMessages,
}: {
  item: AgentChatMessage;
  pageMessageIds: ReadonlySet<string>;
  loadedSubagentCorrelationKeys: ReadonlySet<string>;
  loadedSubagentKeysBySessionId: ReadonlyMap<string, readonly string[]>;
  loadedUserMessages: readonly AgentChatMessage[];
  loadedToolMessages: readonly AgentChatMessage[];
}): boolean => {
  if (pageMessageIds.has(sessionMessageSourceId(item))) {
    return true;
  }
  if (item.meta?.kind === "user") {
    if (item.meta.state !== "read") return true;
    return loadedUserMessages.some(
      (loaded) => confirmsLocalAcceptedUserMessage(loaded, item) !== null,
    );
  }
  if (item.meta?.kind === "tool") {
    return loadedToolMessages.some((loaded) => matchesLoadedTool(loaded, item));
  }
  if (isSubagentMessage(item)) {
    if (loadedSubagentCorrelationKeys.has(item.meta.correlationKey)) return true;
    const loadedKeysForSession =
      item.meta.externalSessionId !== undefined
        ? loadedSubagentKeysBySessionId.get(item.meta.externalSessionId)
        : undefined;
    return (
      loadedKeysForSession?.some(
        (loadedKey) => !areDifferentSubagentCalls({ correlationKey: loadedKey }, item.meta),
      ) ?? false
    );
  }
  return false;
};

/**
 * Finds where a refreshed latest page overlaps `currentItems`.
 * Returns `none` when no existing non-system row matches the refreshed tail page.
 */
const findTailOverlap = (
  currentItems: readonly AgentChatMessage[],
  page: AgentSessionHistoryPage,
  loadedChatMessages: readonly AgentChatMessage[],
): TailOverlap => {
  const systemPrefixEnd = leadingSystemPromptCount(currentItems);
  if (currentItems.length <= systemPrefixEnd || page.messages.length === 0) {
    return { kind: "none" };
  }

  const pageMessageIds = new Set(page.messages.map((message) => message.messageId));
  const loadedSubagentCorrelationKeys = new Set<string>();
  const loadedSubagentKeysBySessionId = new Map<string, string[]>();
  const loadedUserMessages: AgentChatMessage[] = [];
  const loadedToolMessages: AgentChatMessage[] = [];
  for (const message of loadedChatMessages) {
    if (message.role === "user" && message.meta?.kind === "user") {
      loadedUserMessages.push(message);
    } else if (message.meta?.kind === "tool") {
      loadedToolMessages.push(message);
    } else if (isSubagentMessage(message)) {
      loadedSubagentCorrelationKeys.add(message.meta.correlationKey);
      if (message.meta.externalSessionId) {
        const existing = loadedSubagentKeysBySessionId.get(message.meta.externalSessionId);
        if (existing) existing.push(message.meta.correlationKey);
        else
          loadedSubagentKeysBySessionId.set(message.meta.externalSessionId, [
            message.meta.correlationKey,
          ]);
      }
    }
  }

  for (let index = systemPrefixEnd; index < currentItems.length; index += 1) {
    const item = currentItems[index];
    if (!item) continue;
    if (
      matchesLoadedPageItem({
        item,
        pageMessageIds,
        loadedSubagentCorrelationKeys,
        loadedSubagentKeysBySessionId,
        loadedUserMessages,
        loadedToolMessages,
      })
    ) {
      return index > systemPrefixEnd
        ? { kind: "after_prefix", prefixEnd: index }
        : { kind: "at_start" };
    }
  }
  return { kind: "none" };
};

const resolveRefreshedPagination = (
  previous: SessionHistoryPaginationState | undefined,
  page: AgentSessionHistoryPage,
  overlap: TailOverlap,
): SessionHistoryPaginationState => {
  const retainLoadingEarlier = (nextCursor: string | null): boolean =>
    Boolean(
      previous?.loadingEarlier &&
      nextCursor !== null &&
      previous.nextBeforeMessageId === nextCursor,
    );
  if (!page.hasEarlier) {
    return {
      hasEarlier: false,
      nextBeforeMessageId: null,
      loadingEarlier: false,
      earlierError: null,
    };
  }

  if (overlap.kind === "after_prefix") {
    if (previous === undefined) {
      // A live-streamed session from scratch kept its complete prefix from message 0.
      return {
        hasEarlier: false,
        nextBeforeMessageId: null,
        loadingEarlier: false,
        earlierError: null,
      };
    }
    const nextCursor = previous.hasEarlier ? previous.nextBeforeMessageId : null;
    return {
      hasEarlier: previous.hasEarlier,
      nextBeforeMessageId: nextCursor,
      loadingEarlier: retainLoadingEarlier(nextCursor),
      earlierError: previous.hasEarlier ? previous.earlierError : null,
    };
  }

  const defaultNextCursor = page.nextBeforeMessageId ?? null;
  const nextEarlierError =
    defaultNextCursor !== null && previous?.nextBeforeMessageId === defaultNextCursor
      ? (previous.earlierError ?? null)
      : null;
  return {
    hasEarlier: defaultNextCursor !== null,
    nextBeforeMessageId: defaultNextCursor,
    loadingEarlier: retainLoadingEarlier(defaultNextCursor),
    earlierError: nextEarlierError,
  };
};

const retainUnconfirmedOrPostReadMessages = (
  currentItems: readonly AgentChatMessage[],
  messagesAtReadStart: AgentSessionState["messages"] | undefined,
): AgentChatMessage[] => {
  const readStartIds = new Set((messagesAtReadStart?.items ?? []).map((item) => item.id));
  return currentItems.filter(
    (item) =>
      (item.meta?.kind === "user" && item.meta.state !== "read") ||
      (messagesAtReadStart !== undefined && !readStartIds.has(item.id)),
  );
};

export const applyLoadedSessionHistoryPage = (
  session: AgentSessionState,
  page: AgentSessionHistoryPage,
  messagesAtReadStart?: AgentSessionState["messages"],
  questionsAtReadStart?: AgentSessionState["pendingQuestions"],
): AgentSessionState => {
  const historyMessages = historyToChatMessages(page.messages, {
    role: session.sessionAssociation.kind === "workflow" ? session.sessionAssociation.role : null,
  });
  const loadedMessages = createSessionMessagesState(session.externalSessionId, historyMessages);
  // Only a session that already loaded history (or started live locally with historyLoadState
  // "loaded"/"refreshing") can hold an earlier prefix before a bounded tail page.
  const canPreserveEarlierPrefix = page.hasEarlier && session.historyLoadState !== "loading";
  const overlap: TailOverlap = canPreserveEarlierPrefix
    ? findTailOverlap(session.messages.items, page, historyMessages)
    : { kind: "none" };
  const hasExistingNonSystemMessages =
    session.messages.items.length > leadingSystemPromptCount(session.messages.items);
  // When a reconnect returns a newer tail page with `hasEarlier: true` that no longer overlaps
  // the previously cached history, drop the disconnected older history so the reader does not get
  // stuck with a permanent gap and can page back cleanly through the missed messages.
  const isDisjointTailGap =
    canPreserveEarlierPrefix && overlap.kind === "none" && hasExistingNonSystemMessages;

  let mergedBase: AgentSessionState["messages"];
  if (overlap.kind === "after_prefix") {
    const earlierPrefixEnd = overlap.prefixEnd;
    const earlierPrefix = session.messages.items.slice(0, earlierPrefixEnd);
    const earlierPrefixIds = new Set(earlierPrefix.map((item) => item.id));
    const currentTail = createSessionMessagesState(
      session.externalSessionId,
      session.messages.items.slice(earlierPrefixEnd),
      session.messages.version,
    );
    const readStartTail =
      messagesAtReadStart === undefined
        ? undefined
        : createSessionMessagesState(
            session.externalSessionId,
            messagesAtReadStart.items.filter((item) => !earlierPrefixIds.has(item.id)),
            messagesAtReadStart.version,
          );
    const mergedTail = mergeHistoryMessages(
      session.externalSessionId,
      loadedMessages,
      currentTail,
      readStartTail,
    );
    const earlierHasSystemPrompt = leadingSystemPromptCount(earlierPrefix) > 0;
    const tailItems = earlierHasSystemPrompt
      ? mergedTail.items.filter((message) => !isSessionSystemPromptMessage(message))
      : mergedTail.items;
    const combined = [...earlierPrefix, ...tailItems];
    const unchanged =
      combined.length === session.messages.items.length &&
      combined.every((message, index) => message === session.messages.items[index]);
    mergedBase = unchanged
      ? session.messages
      : createSessionMessagesState(
          session.externalSessionId,
          combined,
          session.messages.version + 1,
        );
  } else if (isDisjointTailGap) {
    const retainedLive = retainUnconfirmedOrPostReadMessages(
      session.messages.items,
      messagesAtReadStart,
    );
    mergedBase = mergeHistoryMessages(
      session.externalSessionId,
      loadedMessages,
      createSessionMessagesState(session.externalSessionId, retainedLive, session.messages.version),
      undefined,
    );
  } else {
    mergedBase = mergeHistoryMessages(
      session.externalSessionId,
      loadedMessages,
      session.messages,
      messagesAtReadStart,
    );
  }

  const mergedMessages = settleImageGenerationMessages({
    ...session,
    messages: mergedBase,
  });
  const historyPagination = resolveRefreshedPagination(session.historyPagination, page, overlap);
  const rawQuestions = page.pendingQuestions ?? projectBackgroundQuestions(page.messages);

  return {
    ...session,
    historyLoadState: "loaded",
    historyLoadFailure: null,
    historyPagination,
    pendingQuestions: mergeLoadedSessionPendingQuestions(
      session,
      rawQuestions,
      questionsAtReadStart,
    ),
    messages: mergedMessages,
  };
};

export const prependEarlierSessionHistoryPage = (
  session: AgentSessionState,
  page: AgentSessionHistoryPage,
  requestedBeforeMessageId: string,
): AgentSessionState => {
  const earlierChatMessages = historyToChatMessages(page.messages, {
    role: session.sessionAssociation.kind === "workflow" ? session.sessionAssociation.role : null,
  });
  const nextCursor =
    page.hasEarlier &&
    page.nextBeforeMessageId &&
    page.nextBeforeMessageId !== requestedBeforeMessageId
      ? page.nextBeforeMessageId
      : null;
  const historyPagination: SessionHistoryPaginationState = {
    hasEarlier: nextCursor !== null,
    nextBeforeMessageId: nextCursor,
    loadingEarlier: false,
    earlierError: null,
  };

  const currentItems = session.messages.items;
  const systemPrefixEnd = leadingSystemPromptCount(currentItems);
  const hasSystemPrompt = systemPrefixEnd > 0;
  const existingIndexById = new Map<string, number>();
  for (let index = 0; index < currentItems.length; index += 1) {
    const item = currentItems[index];
    if (item && !existingIndexById.has(item.id)) {
      existingIndexById.set(item.id, index);
    }
  }
  const subagentIndex = buildSubagentMessageIndex(currentItems);
  const updatedCurrentItems = [...currentItems];
  const absorbedCurrentIds = new Set<string>();
  const uniqueEarlier: AgentChatMessage[] = [];
  let updatedExistingSubagent = false;

  for (const message of earlierChatMessages) {
    if (hasSystemPrompt && isSessionSystemPromptMessage(message)) continue;
    if (isSubagentMessage(message)) {
      const sameIdIndex = existingIndexById.get(message.id);
      const sameIdMessage =
        sameIdIndex !== undefined ? updatedCurrentItems[sameIdIndex] : undefined;
      const matches = findCurrentSubagentMessagesForLoadedHistory({
        subagentIndex,
        loadedMessage: message,
        sameIdCurrentMessage: sameIdMessage,
        absorbedCurrentMessageIds: absorbedCurrentIds,
      });
      if (matches.length > 0) {
        const primary = matches[0];
        const primaryIndex = primary ? existingIndexById.get(primary.id) : undefined;
        if (primary && primaryIndex !== undefined && isSubagentMessage(primary)) {
          // Keep the newer terminal state while filling in earlier start timing / prompt details.
          const merged = mergeSubagentMessages(primary, message);
          updatedCurrentItems[primaryIndex] = merged;
          absorbedCurrentIds.add(primary.id);
          updatedExistingSubagent = true;
          continue;
        }
      }
    }
    if (existingIndexById.has(message.id)) continue;
    uniqueEarlier.push(message);
  }

  if (uniqueEarlier.length === 0 && !updatedExistingSubagent) {
    return {
      ...session,
      historyPagination,
    };
  }

  const nextItems = [
    ...updatedCurrentItems.slice(0, systemPrefixEnd),
    ...uniqueEarlier,
    ...updatedCurrentItems.slice(systemPrefixEnd),
  ];
  const nextMessages = settleImageGenerationMessages({
    ...session,
    messages: createSessionMessagesState(
      session.externalSessionId,
      nextItems,
      session.messages.version + 1,
    ),
  });

  return {
    ...session,
    historyPagination,
    messages: nextMessages,
  };
};
