import type { AgentSessionHistoryPage } from "@openducktor/core";
import { replaceEqualDeep } from "@tanstack/react-query";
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
  buildSubagentMessageIndex,
  findCurrentSubagentMessagesForLoadedHistory,
  isSubagentMessage,
  mergeHistorySubagentMessages,
  type SubagentMessage,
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
  sourceIds,
  loadedUserMessages,
  loadedToolMessages,
}: {
  item: AgentChatMessage;
  sourceIds: ReadonlySet<string>;
  loadedUserMessages: readonly AgentChatMessage[];
  loadedToolMessages: readonly AgentChatMessage[];
}): boolean => {
  if (sourceIds.has(sessionMessageSourceId(item))) {
    return true;
  }
  if (item.meta?.kind === "user" && item.meta.state === "read") {
    return loadedUserMessages.some(
      (loaded) => confirmsLocalAcceptedUserMessage(loaded, item) !== null,
    );
  }
  if (item.meta?.kind === "tool") {
    return loadedToolMessages.some((loaded) => matchesLoadedTool(loaded, item));
  }
  return false;
};

const pageBoundarySourceIds = (
  page: AgentSessionHistoryPage,
  loadedChatMessages: readonly AgentChatMessage[],
): ReadonlySet<string> => {
  const boundaryIds = new Set<string>();
  const firstPageMessage = page.messages[0];
  if (!firstPageMessage) return boundaryIds;
  if (loadedChatMessages.length === 0) {
    for (const message of page.messages) boundaryIds.add(message.messageId);
    return boundaryIds;
  }
  const firstLoadedChatMessage = loadedChatMessages[0];
  const firstRenderedSourceId = firstLoadedChatMessage
    ? sessionMessageSourceId(firstLoadedChatMessage)
    : null;
  if (
    firstRenderedSourceId !== null &&
    page.messages.some((message) => message.messageId === firstRenderedSourceId)
  ) {
    for (const message of page.messages) {
      boundaryIds.add(message.messageId);
      if (message.messageId === firstRenderedSourceId) break;
    }
    return boundaryIds;
  }
  boundaryIds.add(firstPageMessage.messageId);
  return boundaryIds;
};

/**
 * Finds where a refreshed latest page overlaps `currentItems`.
 * Retaining an earlier prefix requires contiguous coverage of the page start boundary, not merely
 * matching a later row or a cross-message subagent lifecycle record.
 */
const findTailOverlap = (
  currentItems: readonly AgentChatMessage[],
  page: AgentSessionHistoryPage,
  loadedChatMessages: readonly AgentChatMessage[],
): TailOverlap => {
  const systemPrefixEnd = leadingSystemPromptCount(currentItems);
  const firstNonSystemItem = currentItems[systemPrefixEnd];
  if (!firstNonSystemItem || page.messages.length === 0) {
    return { kind: "none" };
  }

  const pageMessageIds = new Set(page.messages.map((message) => message.messageId));
  const boundarySourceIds = pageBoundarySourceIds(page, loadedChatMessages);
  const loadedUserMessages: AgentChatMessage[] = [];
  const loadedToolMessages: AgentChatMessage[] = [];
  const boundaryUserMessages: AgentChatMessage[] = [];
  const boundaryToolMessages: AgentChatMessage[] = [];
  for (const message of loadedChatMessages) {
    const inBoundary = boundarySourceIds.has(sessionMessageSourceId(message));
    if (message.role === "user" && message.meta?.kind === "user") {
      loadedUserMessages.push(message);
      if (inBoundary) boundaryUserMessages.push(message);
    } else if (message.meta?.kind === "tool") {
      loadedToolMessages.push(message);
      if (inBoundary) boundaryToolMessages.push(message);
    }
  }

  if (
    matchesLoadedPageItem({
      item: firstNonSystemItem,
      sourceIds: pageMessageIds,
      loadedUserMessages,
      loadedToolMessages,
    })
  ) {
    return { kind: "at_start" };
  }

  for (let index = systemPrefixEnd + 1; index < currentItems.length; index += 1) {
    const item = currentItems[index];
    if (!item) continue;
    if (
      matchesLoadedPageItem({
        item,
        sourceIds: boundarySourceIds,
        loadedUserMessages: boundaryUserMessages,
        loadedToolMessages: boundaryToolMessages,
      })
    ) {
      return { kind: "after_prefix", prefixEnd: index };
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
    const nextEarlierPrefix = [...earlierPrefix];
    const earlierSubagentIndex = buildSubagentMessageIndex(nextEarlierPrefix);
    const earlierIndexById = new Map<string, number>();
    for (let index = 0; index < nextEarlierPrefix.length; index += 1) {
      const item = nextEarlierPrefix[index];
      if (item && !earlierIndexById.has(item.id)) {
        earlierIndexById.set(item.id, index);
      }
    }
    const absorbedEarlierIds = new Set<string>();
    const reconciledTailItems: AgentChatMessage[] = [];
    for (const item of tailItems) {
      if (isSubagentMessage(item)) {
        const sameIdIndex = earlierIndexById.get(item.id);
        const sameIdMessage =
          sameIdIndex !== undefined ? nextEarlierPrefix[sameIdIndex] : undefined;
        const matches = findCurrentSubagentMessagesForLoadedHistory({
          subagentIndex: earlierSubagentIndex,
          loadedMessage: item,
          sameIdCurrentMessage: sameIdMessage,
          absorbedCurrentMessageIds: absorbedEarlierIds,
        });
        const primary = matches[0];
        const primaryIndex = primary ? earlierIndexById.get(primary.id) : undefined;
        if (primary && primaryIndex !== undefined && isSubagentMessage(primary)) {
          nextEarlierPrefix[primaryIndex] = replaceEqualDeep(
            primary,
            mergeHistorySubagentMessages(primary, item),
          );
          absorbedEarlierIds.add(primary.id);
          continue;
        }
      }
      reconciledTailItems.push(item);
    }
    const combined = [...nextEarlierPrefix, ...reconciledTailItems];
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
        const isSameSourceOverlap =
          sameIdMessage !== undefined &&
          isSubagentMessage(sameIdMessage) &&
          sessionMessageSourceId(message) === sessionMessageSourceId(sameIdMessage);
        if (isSameSourceOverlap && sameIdIndex !== undefined) {
          const merged = replaceEqualDeep(
            sameIdMessage,
            mergeHistorySubagentMessages(message, sameIdMessage),
          );
          if (merged !== sameIdMessage) {
            updatedCurrentItems[sameIdIndex] = merged;
            updatedExistingSubagent = true;
          }
          continue;
        }
        if (matches.length > 1) {
          matches.sort(
            (left, right) =>
              (existingIndexById.get(left.id) ?? 0) - (existingIndexById.get(right.id) ?? 0),
          );
        }
        let merged: SubagentMessage = message;
        for (const match of matches) {
          if (!isSubagentMessage(match)) continue;
          absorbedCurrentIds.add(match.id);
          merged = mergeHistorySubagentMessages(merged, match);
        }
        uniqueEarlier.push(merged);
        continue;
      }
    }
    if (existingIndexById.has(message.id)) continue;
    uniqueEarlier.push(message);
  }

  if (uniqueEarlier.length === 0 && absorbedCurrentIds.size === 0 && !updatedExistingSubagent) {
    return {
      ...session,
      historyPagination,
    };
  }

  const remainingCurrent = updatedCurrentItems
    .slice(systemPrefixEnd)
    .filter((item) => !absorbedCurrentIds.has(item.id));
  const nextItems = [
    ...updatedCurrentItems.slice(0, systemPrefixEnd),
    ...uniqueEarlier,
    ...remainingCurrent,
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
