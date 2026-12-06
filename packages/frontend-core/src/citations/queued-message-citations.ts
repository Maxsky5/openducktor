import type { AgentSessionUserMessagePart } from "@openducktor/contracts";
import {
  type AgentChatComposerDraft,
  appendTextToDraft,
} from "../drafts/agent-chat-composer-draft";
import { userMessagePartsToComposerDraft } from "../drafts/agent-chat-composer-message-parts";
import { withoutTextRange } from "../sessions/messages/message-text-range";
import { stripWorkflowEditorContextFromParts } from "../sessions/messages/workflow-editor-context-parts";
import {
  formatCitationsBlock,
  readSentCitations,
  type SentChatCitation,
} from "./chat-citation-block";

/** The parts of a queued message without its trailing blocks, and the citations that it carries. */
export type QueuedMessage = { parts: AgentSessionUserMessagePart[]; citations: SentChatCitation[] };

/**
 * The parts of a queued message without the workflow editor context and the citations block, and
 * the citations. The context is the last block of the text, so it goes first. A queued message has
 * the citations block in its own text parts, so references keep their place.
 */
export const readQueuedMessage = (parts: readonly AgentSessionUserMessagePart[]): QueuedMessage => {
  const rest = stripWorkflowEditorContextFromParts(parts);
  const block = readSentCitations(
    rest.map((part) => (part.kind === "text" ? part.text : "")).join(""),
  );
  if (block === null) return { parts: rest, citations: [] };
  return { parts: withoutTextRange(rest, block.start, block.end), citations: block.items };
};

/**
 * The edit of a queued message: its draft without the citations block, and its citations. The
 * user edits only the text, so an edit cannot break the block. The send path adds the workflow
 * editor context again when the edit saves.
 */
export type QueuedMessageEdit = { draft: AgentChatComposerDraft; citations: SentChatCitation[] };

export const readQueuedMessageEdit = (
  parts: readonly AgentSessionUserMessagePart[],
): QueuedMessageEdit => {
  const { parts: rest, citations } = readQueuedMessage(parts);
  return { draft: userMessagePartsToComposerDraft(rest), citations };
};

/** The edited message to save, with the citations block of the queued message at its end. */
export const withQueuedMessageCitations = (
  draft: AgentChatComposerDraft,
  citations: readonly SentChatCitation[],
): AgentChatComposerDraft =>
  citations.length === 0 ? draft : appendTextToDraft(draft, formatCitationsBlock(citations));
