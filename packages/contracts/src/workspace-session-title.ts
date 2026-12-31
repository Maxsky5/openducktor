import type { AcceptedAgentUserMessage } from "./agent-session-event-schemas";
import type { AgentSessionUserMessagePart } from "./agent-session-control-schemas";
import { readSentBrowserAnnotations } from "./browser-annotation-block";
import { messageContextBodyText, parseMessageContextParts } from "./message-context";
import { shortenModelMentions } from "./model-mention";
import { shortenPullRequestReferences } from "./pull-request-reference";
import { readSentReviewComments } from "./review-comment-message";
import { textAfterLeadingGoalCommand } from "./slash-command-schemas";
import { stripWorkflowEditorContext } from "./workflow-designer-schemas";
import { WORKSPACE_SESSION_GENERATED_TITLE_LIMIT } from "./workspace-session-limits";

type VisiblePart = AgentSessionUserMessagePart | AcceptedAgentUserMessage["parts"][number];

/**
 * The visible text of one part that the Message Context codec does not read. A synthetic text and
 * attachment content stay out.
 */
const visiblePartText = (part: VisiblePart): string => {
  switch (part.kind) {
    case "text":
      return "";
    case "slash_command":
      return `/${part.command.trigger}`;
    case "file_reference":
      return part.file.name;
    case "skill_mention":
      return part.skill.name;
    case "subagent_reference":
      return part.subagent.name;
    case "attachment":
      return part.attachment.name;
  }
};

type MessageItems = { userText: string; itemComments: string[] };

/** Splits the text of the user from the diff comments and browser annotations after it. */
const splitMessageItems = (text: string): MessageItems => {
  const annotations = readSentBrowserAnnotations(text);
  const beforeAnnotations = annotations ? text.slice(0, annotations.textEnd).trimEnd() : text;
  const reviewComments = readSentReviewComments(beforeAnnotations);
  return {
    userText: reviewComments ? beforeAnnotations.slice(0, reviewComments.start) : beforeAnnotations,
    itemComments: [...(reviewComments?.items ?? []), ...(annotations?.annotations ?? [])].map(
      ({ comment }) => comment,
    ),
  };
};

/**
 * The visible text of a message, before or after the runtime accepts it: its text and the names
 * of the items that it references. Message Context shows as the label of each chip, without the
 * sender note and the context envelope. The blocks of diff comments and browser annotations and the
 * hidden open workflow context of the workflow editor chat stay out.
 */
export const visibleMessageText = (parts: readonly VisiblePart[]): string => {
  const parsed = parseMessageContextParts(
    parts.map((part) =>
      part.kind === "text" && !("synthetic" in part && part.synthetic)
        ? { kind: "text" as const, text: stripWorkflowEditorContext(part.text) }
        : { kind: "opaque" as const, value: part },
    ),
  );
  const itemComments: string[] = [];
  const text = parsed.parts
    .map((part) => {
      if (part.kind !== "text") return visiblePartText(part.value);
      const split = splitMessageItems(messageContextBodyText(part.body));
      itemComments.push(...split.itemComments);
      return split.userText;
    })
    .join(" ");
  // A message can hold only diff comments or browser annotations. Their comments then name it.
  const visible = text.trim() ? text : itemComments.join(" ");
  return normalizeTitleText(shortenModelMentions(shortenPullRequestReferences(visible), "summary"));
};

const normalizeTitleText = (text: string): string => text.trim().replace(/\s+/g, " ");

/** The text that names the session of a message. A `/goal` message names it by its objective. */
export const sessionNameText = (parts: readonly VisiblePart[]): string => {
  const text = visibleMessageText(parts);
  return textAfterLeadingGoalCommand(text) ?? text;
};

/** The message text cut at `WORKSPACE_SESSION_GENERATED_TITLE_LIMIT` characters, or null. */
export const shortenWorkspaceSessionTitle = (rawText: string): string | null => {
  const text = normalizeTitleText(rawText);
  if (!text) return null;
  if (text.length <= WORKSPACE_SESSION_GENERATED_TITLE_LIMIT) return text;
  let prefix = "";
  for (const character of text) {
    if (prefix.length + character.length >= WORKSPACE_SESSION_GENERATED_TITLE_LIMIT) break;
    prefix += character;
  }
  const lastSpace = prefix.lastIndexOf(" ");
  if (lastSpace > 0 && text[prefix.length] !== " ") prefix = prefix.slice(0, lastSpace);
  return `${prefix.trimEnd()}…`;
};
