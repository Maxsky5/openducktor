import {
  type AgentChatComposerDraft,
  type AgentChatComposerSegment,
  createEmptyComposerDraft,
  createFileReferenceSegment,
  createSkillReferenceSegment,
  createPullRequestReferenceSegment,
  createSubagentReferenceSegment,
  createTerminalExcerptSegment,
  createTextSegment,
  draftHasMeaningfulContent,
  normalizeComposerDraft,
} from "@openducktor/frontend-core/drafts/agent-chat-composer-draft";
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

  const { nodes } = readUserMessageDisplayContent(message);
  if (!nodes || nodes.length === 0) {
    return null;
  }

  const segments: AgentChatComposerSegment[] = nodes.map((node, index, allNodes) => {
    if (node.kind === "text") {
      return createTextSegment(node.text);
    }
    if (node.kind === "goal_command") {
      return createTextSegment(index < allNodes.length - 1 ? "/goal " : "/goal");
    }
    if (node.kind === "terminal_excerpt") {
      return createTerminalExcerptSegment(node.excerpt);
    }
    if (node.kind === "pull_request") {
      return createPullRequestReferenceSegment(node.pullRequest);
    }
    const { part } = node;
    if (part.kind === "file_reference") {
      return createFileReferenceSegment(part.file);
    }
    if (part.kind === "skill_mention") {
      return createSkillReferenceSegment(part.skill);
    }
    return createSubagentReferenceSegment(part.subagent);
  });

  const draft = normalizeComposerDraft({ segments, attachments: [] });
  return draftHasMeaningfulContent(draft) ? draft : null;
};

const findRecallPrompt = (
  messages: readonly AgentChatMessage[],
  startIndex: number,
  delta: -1 | 1,
): PromptRecallPosition | null => {
  for (let index = startIndex; index >= 0 && index < messages.length; index += delta) {
    const message = messages[index];
    if (!message) {
      continue;
    }
    const draft = mapUserMessageToRecallDraft(message);
    if (draft) {
      return { messageId: message.id, draft };
    }
  }
  return null;
};

/** Evaluates one Up (`older`) or Down (`newer`) recall step against the loaded messages. */
export const stepPromptRecall = ({
  direction,
  draft,
  isCaretOnEdgeLine,
  position,
  messages,
}: {
  direction: PromptRecallDirection;
  draft: AgentChatComposerDraft;
  isCaretOnEdgeLine: () => boolean;
  position: PromptRecallPosition | null;
  messages: readonly AgentChatMessage[];
}): PromptRecallTransition => {
  const activePosition = position && position.draft === draft ? position : null;
  if (!activePosition) {
    if (direction !== "older" || !isComposerDraftEmpty(draft)) {
      return { position: null, step: { kind: "ignored" } };
    }
    const newest = findRecallPrompt(messages, messages.length - 1, -1);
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
    const older = findRecallPrompt(messages, currentIndex - 1, -1);
    if (!older) {
      return { position: activePosition, step: { kind: "stay" } };
    }
    return {
      position: older,
      step: { kind: "show", draft: older.draft },
    };
  }

  const newer = findRecallPrompt(messages, currentIndex + 1, 1);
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
