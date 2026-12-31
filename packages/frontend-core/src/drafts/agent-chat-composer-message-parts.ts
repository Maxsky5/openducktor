import { stripWorkflowEditorContextFromParts } from "../sessions/messages/workflow-editor-context-parts";
import {
  type AgentSessionUserMessagePart,
  formatMessageContextParts,
  formatPromptModelMention,
  splitModelMentionText,
  shortenModelMentions,
  formatPullRequestReferenceText,
  type MessageContext,
  type MessageContextBodyPart,
  type MessageContextOpaquePart,
  parseMessageContextParts,
  messageContextBodyText,
  splitPullRequestReferences,
} from "@openducktor/contracts";
import { type AgentUserMessagePart, serializeAgentUserMessagePartsToText } from "@openducktor/core";
import {
  type AgentChatComposerAttachment,
  type AgentChatComposerDraft,
  type AgentChatComposerSegment,
  type OutgoingComposerDraft,
  createFileReferenceSegment,
  createModelMentionSegment,
  createPullRequestReferenceSegment,
  createSessionMentionSegment,
  createSkillReferenceSegment,
  createSlashCommandSegment,
  createSubagentReferenceSegment,
  createTerminalExcerptSegment,
  createTextSegment,
  isMeaningfulSegment,
  normalizeComposerDraft,
} from "./agent-chat-composer-draft";
import type { UserMessageContentNode } from "../sessions/messages/agent-chat-user-message-content";
import { SESSION_PLACEHOLDER_LABEL } from "../sessions/session-directory-presentation";

/**
 * Turns composer drafts into the message parts that a send writes, and sent parts back into
 * drafts. The Message Context codec writes the text of every chip that has context.
 */

export type StructuredMessagePart = Exclude<AgentUserMessagePart, { kind: "text" | "attachment" }>;

/** The editor and the sent message separate references from words, but keep punctuation close. */
export const needsSpaceAfterReference = (text: string) => /^[\p{L}\p{N}_]/u.test(text);
export const needsSpaceBeforeReference = (text: string) => /[\p{L}\p{N}_]$/u.test(text);

/**
 * The Message Context body of the segments: text, inline contexts, and structured parts in order.
 * A pull request chip becomes its text. Inline chips get the spaces that their margins show.
 */
export const segmentsToMessageContextBody = (
  segments: readonly AgentChatComposerSegment[],
): Array<MessageContextBodyPart | MessageContextOpaquePart<StructuredMessagePart>> => {
  const body: Array<MessageContextBodyPart | MessageContextOpaquePart<StructuredMessagePart>> = [];
  // A space goes between an inline chip and a word or another inline chip next to it. The chip
  // margin in the editor shows that space, so the agent reads the same words.
  let afterInlineChip = false;
  const pushInlineChip = (part: MessageContextBodyPart): void => {
    const previous = body.at(-1);
    if (afterInlineChip || (previous?.kind === "text" && needsSpaceBeforeReference(previous.text)))
      body.push({ kind: "text", text: " " });
    body.push(part);
    afterInlineChip = true;
  };
  for (const segment of segments) {
    if (segment.kind === "text") {
      if (afterInlineChip && segment.text.length > 0) {
        if (needsSpaceAfterReference(segment.text)) body.push({ kind: "text", text: " " });
        afterInlineChip = false;
      }
      body.push({ kind: "text", text: segment.text });
      continue;
    }
    switch (segment.kind) {
      case "model_mention":
        pushInlineChip({ kind: "text", text: formatPromptModelMention(segment.target) });
        continue;
      case "pull_request_reference":
        pushInlineChip({ kind: "text", text: formatPullRequestReferenceText(segment.pullRequest) });
        continue;
      case "terminal_excerpt":
        pushInlineChip({
          kind: "context",
          context: { kind: "terminal", excerpt: segment.excerpt },
        });
        continue;
      case "session_mention":
        pushInlineChip({
          kind: "context",
          context: { kind: "session", session: segment.session, title: segment.label },
        });
        continue;
    }
    afterInlineChip = false;
    switch (segment.kind) {
      case "file_reference":
        body.push({ kind: "opaque", value: { kind: "file_reference", file: segment.file } });
        break;
      case "skill_mention":
        body.push({ kind: "opaque", value: { kind: "skill_mention", skill: segment.skill } });
        break;
      case "subagent_reference":
        body.push({
          kind: "opaque",
          value: { kind: "subagent_reference", subagent: segment.subagent },
        });
        break;
      case "slash_command":
        body.push({ kind: "opaque", value: { kind: "slash_command", command: segment.command } });
        break;
    }
  }
  return body;
};

/**
 * The message parts of a body with the sender of the draft. Every send of a draft writes its
 * envelope here, so a queued agent message keeps its sender.
 */
export const encodeDraftEnvelope = (
  draft: OutgoingComposerDraft,
  body: ReadonlyArray<MessageContextBodyPart | MessageContextOpaquePart<StructuredMessagePart>>,
): AgentUserMessagePart[] =>
  formatMessageContextParts({
    sender: draft.sender ?? null,
    body: [...body],
  }).map((part): AgentUserMessagePart => (part.kind === "text" ? part : part.value));

const draftContentParts = (draft: OutgoingComposerDraft): AgentUserMessagePart[] =>
  encodeDraftEnvelope(draft, segmentsToMessageContextBody(normalizeComposerDraft(draft).segments));

/**
 * The message parts of the segments, without attachments. Session chips, terminal excerpts, and
 * pull request chips become text, as the send writes them.
 */
export const segmentsToUserMessageParts = (
  segments: readonly AgentChatComposerSegment[],
): AgentUserMessagePart[] => draftContentParts({ segments: [...segments], attachments: [] });

export const draftToUserMessageParts = (draft: OutgoingComposerDraft): AgentUserMessagePart[] => [
  ...draftContentParts(draft),
  ...(normalizeComposerDraft(draft).attachments ?? []).flatMap<AgentUserMessagePart>(
    (attachment) => {
      if (!attachment.path) {
        return [];
      }

      const part: AgentUserMessagePart = {
        kind: "attachment",
        attachment: {
          id: attachment.id,
          path: attachment.path,
          name: attachment.name,
          kind: attachment.kind,
        },
      };
      if (attachment.mime) part.attachment.mime = attachment.mime;
      return [part];
    },
  ),
];

/** The parts of a draft before its files upload. Each file keeps its local copy and has no path. */
export const draftToUnsentMessageParts = (draft: OutgoingComposerDraft): AgentUserMessagePart[] => [
  ...draftContentParts(draft),
  ...unsentAttachmentParts(draft),
];

export const unsentAttachmentParts = ({
  attachments = [],
}: OutgoingComposerDraft): AgentUserMessagePart[] =>
  attachments.map((file) => {
    const attachment = { ...file, path: file.path ?? "" };
    return { kind: "attachment", attachment };
  });

export const resolveDraftToUserMessageParts = async (
  draft: OutgoingComposerDraft,
  resolveAttachmentPath: (attachment: AgentChatComposerAttachment) => Promise<string>,
): Promise<AgentUserMessagePart[]> => {
  const parts = draftToUserMessageParts({
    ...draft,
    attachments: [],
  });

  const attachmentParts = await Promise.all(
    (normalizeComposerDraft(draft).attachments ?? []).map(async (attachment) => {
      const path = attachment.file
        ? await resolveAttachmentPath(attachment)
        : (attachment.path ?? (await resolveAttachmentPath(attachment)));
      if (path.trim().length === 0) {
        throw new Error(`Attachment "${attachment.name}" is missing a local file path.`);
      }

      const part: AgentUserMessagePart = {
        kind: "attachment",
        attachment: {
          id: attachment.id,
          path,
          name: attachment.name,
          kind: attachment.kind,
        },
      };
      if (attachment.mime) part.attachment.mime = attachment.mime;
      return part;
    }),
  );

  return [...parts, ...attachmentParts];
};

/** The segments of a message text: pull request references become chips. */
const textToComposerSegments = (text: string): AgentChatComposerSegment[] =>
  splitModelMentionText(text).flatMap((piece): AgentChatComposerSegment[] =>
    piece.kind === "model"
      ? [createModelMentionSegment(piece.target)]
      : splitPullRequestReferences(piece.text).map((part) =>
          part.kind === "text"
            ? createTextSegment(part.text)
            : createPullRequestReferenceSegment(part.reference),
        ),
  );

const contextSegment = (context: MessageContext): AgentChatComposerSegment =>
  context.kind === "session"
    ? createSessionMentionSegment(context.session, context.title)
    : createTerminalExcerptSegment(context.excerpt);

/**
 * Builds an editable draft from message parts. Attachments keep their staged paths. Inline
 * contexts become chips, and a sender note goes to the sender field. The draft leaves out the open
 * workflow that the workflow editor chat adds after the text.
 */
export const userMessagePartsToComposerDraft = (
  messageParts: readonly AgentSessionUserMessagePart[],
): OutgoingComposerDraft => {
  const parts = stripWorkflowEditorContextFromParts(messageParts);
  const message = parseMessageContextParts(
    parts.map((part) => (part.kind === "text" ? part : { kind: "opaque" as const, value: part })),
  );
  const pieces = message.parts.flatMap((piece): AgentChatComposerSegment[] => {
    if (piece.kind === "text") {
      return piece.body.flatMap((bodyPart): AgentChatComposerSegment[] => {
        if (bodyPart.kind === "text") return textToComposerSegments(bodyPart.text);
        return [contextSegment(bodyPart.context)];
      });
    }
    const part = piece.value;
    switch (part.kind) {
      case "slash_command":
        return [createSlashCommandSegment(part.command)];
      case "file_reference":
        return [createFileReferenceSegment(part.file)];
      case "skill_mention":
        return [createSkillReferenceSegment(part.skill)];
      case "subagent_reference":
        return [createSubagentReferenceSegment(part.subagent)];
      default:
        return [];
    }
  });
  const attachments = parts.flatMap((part): AgentChatComposerAttachment[] => {
    if (part.kind !== "attachment") return [];
    const { id, path, name, kind, mime } = part.attachment;
    return [mime === undefined ? { id, path, name, kind } : { id, path, name, kind, mime }];
  });
  return normalizeComposerDraft({
    segments: pieces,
    attachments,
    // The sender stays out of the text, so an edited agent message keeps who sent it.
    ...(message.sender !== null && { sender: message.sender }),
  });
};

/**
 * The draft that the shown content of a sent message gives back, for prompt recall: its text and
 * inline chips. A session link that the text holds stays text, so the next send checks it as it
 * checks a paste. The sender is not part of the shown content.
 */
export const userMessageContentToComposerDraft = (
  nodes: readonly UserMessageContentNode[],
): AgentChatComposerDraft =>
  normalizeComposerDraft({
    segments: nodes.map((node, index): AgentChatComposerSegment => {
      switch (node.kind) {
        case "text":
          return createTextSegment(node.text);
        case "goal_command":
          return createTextSegment(index < nodes.length - 1 ? "/goal " : "/goal");
        case "terminal_excerpt":
          return createTerminalExcerptSegment(node.excerpt);
        case "model":
          return createModelMentionSegment(node.target);
        case "pull_request":
          return createPullRequestReferenceSegment(node.pullRequest);
        case "session":
          return node.linkText === null
            ? createSessionMentionSegment(node.session, node.title ?? SESSION_PLACEHOLDER_LABEL)
            : createTextSegment(node.linkText);
        case "reference":
          return referenceSegment(node.part);
      }
    }),
    attachments: [],
  });

const referenceSegment = (
  part: Extract<UserMessageContentNode, { kind: "reference" }>["part"],
): AgentChatComposerSegment => {
  switch (part.kind) {
    case "file_reference":
      return createFileReferenceSegment(part.file);
    case "skill_mention":
      return createSkillReferenceSegment(part.skill);
    case "subagent_reference":
      return createSubagentReferenceSegment(part.subagent);
  }
};

/**
 * The text of a draft as a person reads it: each chip shows its label. Titles and submitted
 * message previews use it.
 */
export const draftToSerializedText = (draft: AgentChatComposerDraft): string =>
  shortenModelMentions(
    serializeAgentUserMessagePartsToText(
      segmentsToMessageContextBody(normalizeComposerDraft(draft).segments).map(
        (piece): AgentUserMessagePart => {
          if (piece.kind === "opaque") return piece.value;
          if (piece.kind === "text") return piece;
          return { kind: "text", text: messageContextBodyText([piece]) };
        },
      ),
    ),
    "summary",
  );

/** True when a send of the draft would carry anything: text, a chip, or a file. */
export const draftHasMeaningfulContent = (draft: OutgoingComposerDraft): boolean =>
  (draft.attachments ?? []).length > 0 || draft.segments.some(isMeaningfulSegment);

/**
 * One draft with the content of `first`, an empty line, and the content of `second`. A draft
 * without content adds nothing.
 */
export const joinComposerDrafts = (
  first: AgentChatComposerDraft,
  second: AgentChatComposerDraft,
): AgentChatComposerDraft => {
  if (!draftHasMeaningfulContent(first)) return second;
  if (!draftHasMeaningfulContent(second)) return first;
  return normalizeComposerDraft({
    segments: [...first.segments, createTextSegment("\n\n"), ...second.segments],
    attachments: [...(first.attachments ?? []), ...(second.attachments ?? [])],
  });
};
