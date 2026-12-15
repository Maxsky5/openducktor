import {
  type AgentChatComposerDraft,
  createEmptyComposerDraft,
} from "@openducktor/frontend-core/drafts/agent-chat-composer-draft";
import {
  draftHasMeaningfulContent,
  userMessageContentToComposerDraft,
} from "@openducktor/frontend-core/drafts/agent-chat-composer-message-parts";
import type { AgentChatMessage } from "@openducktor/frontend-core/types/agent-orchestrator";
import { readUserMessageDisplayContent } from "./agent-chat-user-message-display";

export type PromptRecallDirection = "older" | "newer";

export type PromptRecallPosition = {
  messageId: string;
  draft: AgentChatComposerDraft;
};

type PromptRecallStep =
  | { kind: "ignored" }
  | { kind: "stay" }
  | { kind: "show"; draft: AgentChatComposerDraft };

export type PromptRecallTransition = {
  position: PromptRecallPosition | null;
  step: PromptRecallStep;
};

export type AgentChatComposerPromptRecall = {
  step: (input: {
    direction: PromptRecallDirection;
    draft: AgentChatComposerDraft;
    isCaretOnEdgeLine: () => boolean;
  }) => PromptRecallStep;
};

/** True only when the composer has no text (including whitespace), no chips, and no attachments. */
export const isComposerDraftEmpty = (draft: AgentChatComposerDraft): boolean =>
  (draft.attachments?.length ?? 0) === 0 &&
  draft.segments.every((segment) => segment.kind === "text" && segment.text.length === 0);

/** Maps one loaded conversation message to a recallable composer draft, or null when not recallable. */
export const mapUserMessageToRecallDraft = (
  message: AgentChatMessage,
  literalPrompt = false,
): AgentChatComposerDraft | null => {
  if (message.role !== "user") {
    return null;
  }
  if (
    message.meta !== undefined &&
    (message.meta.kind !== "user" || message.meta.origin !== undefined)
  ) {
    return null;
  }

  // Recall restores the text and inline chips. Browser annotations describe a past page, so they
  // stay out. A message that another agent sent is not a prompt of the user.
  const { nodes, origin } = readUserMessageDisplayContent(message, literalPrompt);
  if (origin !== null || !nodes || nodes.length === 0) {
    return null;
  }

  const draft = userMessageContentToComposerDraft(nodes);
  return draftHasMeaningfulContent(draft) ? draft : null;
};

/** Evaluates one Up (`older`) or Down (`newer`) recall step against the loaded messages. */
export const stepPromptRecall = ({
  direction,
  draft,
  isCaretOnEdgeLine,
  position,
  messages,
  literalPrompt = false,
}: {
  direction: PromptRecallDirection;
  draft: AgentChatComposerDraft;
  isCaretOnEdgeLine: () => boolean;
  position: PromptRecallPosition | null;
  messages: readonly AgentChatMessage[];
  literalPrompt?: boolean;
}): PromptRecallTransition => {
  function findPrompt(start: number, delta: -1 | 1): PromptRecallPosition | null {
    for (let index = start; index >= 0 && index < messages.length; index += delta) {
      const message = messages[index];
      if (!message) continue;
      const recalled = mapUserMessageToRecallDraft(message, literalPrompt);
      if (recalled) return { messageId: message.id, draft: recalled };
    }
    return null;
  }

  const activePosition = position && position.draft === draft ? position : null;
  if (!activePosition) {
    if (direction !== "older" || !isComposerDraftEmpty(draft)) {
      return { position: null, step: { kind: "ignored" } };
    }
    const newest = findPrompt(messages.length - 1, -1);
    if (!newest) {
      return { position: null, step: { kind: "ignored" } };
    }
    return {
      position: newest,
      step: { kind: "show", draft: newest.draft },
    };
  }

  if (!isCaretOnEdgeLine()) {
    return { position: activePosition, step: { kind: "ignored" } };
  }

  const currentIndex = messages.findIndex((message) => message.id === activePosition.messageId);
  if (currentIndex < 0) {
    return { position: null, step: { kind: "ignored" } };
  }

  if (direction === "older") {
    const older = findPrompt(currentIndex - 1, -1);
    if (!older) {
      return { position: activePosition, step: { kind: "stay" } };
    }
    return {
      position: older,
      step: { kind: "show", draft: older.draft },
    };
  }

  const newer = findPrompt(currentIndex + 1, 1);
  if (!newer) {
    return {
      position: null,
      step: { kind: "show", draft: createEmptyComposerDraft() },
    };
  }
  return {
    position: newer,
    step: { kind: "show", draft: newer.draft },
  };
};
