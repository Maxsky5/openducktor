import { isCodexContextualUserMessage } from "../codex-app-server-shared";
import {
  codexAsyncQuestionReplyTools,
  parseCodexAsyncQuestionItem,
  parseCodexAsyncQuestionReplyInputs,
  parseCodexAsyncQuestionSkipIds,
  stripCodexAsyncQuestionSkipMarker,
} from "../codex-async-questions";
import { codexUserMessageId, terminalHistoryPart } from "../codex-app-server-transcript";
import type {
  CodexCanonicalAssistantMessageEvent,
  CodexCanonicalToolEvent,
  CodexCanonicalUserMessageEvent,
  CodexMappingResult,
} from "../codex-canonical-events";
import { emptyCodexMappingResult } from "../codex-canonical-events";
import type { CodexEventMapper } from "../codex-event-mapper";
import {
  codexUserInputListToText,
  codexUserInputsToDisplayParts,
} from "../codex-user-input-display";
import { codexUserInputsFromItem } from "../codex-user-inputs";

export const userMessageMapper: CodexEventMapper = {
  name: "user_message",
  fromLive(input, ctx): CodexMappingResult {
    if (input.kind !== "item_completed") {
      return emptyCodexMappingResult();
    }
    return this.fromThreadItem({ item: input.item }, ctx);
  },
  fromThreadItem(input, ctx): CodexMappingResult {
    if (input.item.type !== "userMessage") {
      return emptyCodexMappingResult();
    }
    const sourceParts = codexUserInputsFromItem(input.item);
    const skippedQuestionRequestIds = parseCodexAsyncQuestionSkipIds(sourceParts);
    const parts = stripCodexAsyncQuestionSkipMarker(sourceParts);
    const message = codexUserInputListToText(parts);
    const asyncQuestionReplies =
      skippedQuestionRequestIds === undefined ? parseCodexAsyncQuestionReplyInputs(parts) : null;
    if (!asyncQuestionReplies && isCodexContextualUserMessage(input.item)) {
      return { handled: true, events: [] };
    }
    const messageId = codexUserMessageId(input.item);
    if (asyncQuestionReplies) {
      const events = codexAsyncQuestionReplyTools(asyncQuestionReplies).map(
        ({ requestId, invocation }): CodexCanonicalToolEvent => ({
          ...ctx,
          kind: "tool",
          invocation,
          resolvedQuestionRequestIds: [requestId],
        }),
      );
      return { handled: true, events };
    }
    const displayParts = codexUserInputsToDisplayParts(parts, messageId);
    const hasAttachment = displayParts.some((part) => part.kind === "attachment");
    if (message.trim().length === 0 && !hasAttachment) {
      return emptyCodexMappingResult();
    }
    const event: CodexCanonicalUserMessageEvent = {
      ...ctx,
      kind: "user_message",
      messageId,
      message,
      displayParts,
      state: "read",
    };
    if (skippedQuestionRequestIds !== undefined) {
      event.resolvedQuestionRequestIds = [...new Set(skippedQuestionRequestIds)];
    }
    return {
      handled: true,
      events: [event],
    };
  },
};

export const assistantMessageMapper: CodexEventMapper = {
  name: "assistant_message",
  fromLive(input, ctx): CodexMappingResult {
    if (input.kind !== "item_completed") {
      return emptyCodexMappingResult();
    }
    return this.fromThreadItem({ item: input.item }, ctx);
  },
  fromThreadItem(input, ctx): CodexMappingResult {
    if (input.item.type !== "agentMessage") {
      return emptyCodexMappingResult();
    }
    const message = input.item.text;
    const asyncQuestion = parseCodexAsyncQuestionItem(input.item);
    if (message.trim().length === 0 && asyncQuestion.kind === "not_async_question") {
      return emptyCodexMappingResult();
    }
    const messageId = input.item.id;
    if (asyncQuestion.kind === "invalid") {
      return {
        handled: true,
        events: [
          {
            ...ctx,
            kind: "stream_part",
            part: {
              kind: "text",
              messageId,
              partId: `${messageId}:question-error`,
              text: asyncQuestion.error,
              completed: true,
            },
          },
        ],
      };
    }
    const events: CodexMappingResult["events"] = [];
    const assistantMessageEvent: CodexCanonicalAssistantMessageEvent = {
      ...ctx,
      kind: "assistant_message",
      messageId,
      message,
    };
    if (asyncQuestion.kind === "question") {
      assistantMessageEvent.questionRequest = asyncQuestion.request;
    }
    events.push(assistantMessageEvent);
    if (input.isFinalAgentMessage && asyncQuestion.kind === "not_async_question") {
      assistantMessageEvent.forkPoint = { messageId };
      events.push({ ...ctx, kind: "stream_part", part: terminalHistoryPart(messageId) });
    }
    return {
      handled: true,
      events,
    };
  },
};
