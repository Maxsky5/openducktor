import type { AgentChatComposerDraft } from "@openducktor/frontend-core/drafts/agent-chat-composer-draft";
import type { AgentChatMessage } from "@openducktor/frontend-core/types/agent-orchestrator";
import { type MutableRefObject, useLayoutEffect, useMemo, useRef } from "react";
import {
  type AgentChatComposerPromptRecall,
  type PromptRecallPosition,
  stepPromptRecall,
} from "./agent-chat-prompt-recall";

const createPromptRecallController = (
  positionRef: MutableRefObject<PromptRecallPosition | null>,
  readConversationMessages: () => readonly AgentChatMessage[],
): AgentChatComposerPromptRecall => ({
  step: ({ direction, draft: currentDraft, isCaretOnEdgeLine }) => {
    const transition = stepPromptRecall({
      direction,
      draft: currentDraft,
      isCaretOnEdgeLine,
      position: positionRef.current,
      messages: readConversationMessages(),
    });
    positionRef.current = transition.position;
    return transition.step;
  },
});

/**
 * Owns the in-memory prompt recall position of one session composer.
 * Returns one stable recall controller while `readConversationMessages` keeps its identity,
 * or undefined when the composer has no conversation.
 */
export const useAgentChatComposerPromptRecall = ({
  sessionKey,
  draft,
  readConversationMessages,
}: {
  sessionKey: string | null;
  draft: AgentChatComposerDraft;
  readConversationMessages: (() => readonly AgentChatMessage[]) | undefined;
}): AgentChatComposerPromptRecall | undefined => {
  const positionRef = useRef<PromptRecallPosition | null>(null);

  useLayoutEffect(() => {
    if (positionRef.current && draft !== positionRef.current.draft) {
      positionRef.current = null;
    }
  }, [draft]);

  useLayoutEffect(() => {
    positionRef.current = null;
  }, [sessionKey, readConversationMessages]);

  return useMemo(() => {
    if (!readConversationMessages) {
      return undefined;
    }
    return createPromptRecallController(positionRef, readConversationMessages);
  }, [readConversationMessages]);
};
