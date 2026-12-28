import {
  messageContextBodyText,
  parseMessageContextParts,
  readSentBrowserAnnotations,
  readSentReviewComments,
  WORKSPACE_SESSION_GENERATED_TITLE_LIMIT,
  type AcceptedAgentUserMessage,
  type AgentSessionUserMessagePart,
  shortenPullRequestReferences,
  shortenModelMentions,
  stripWorkflowEditorContext,
  textAfterLeadingGoalCommand,
  type WorkspaceSession,
} from "@openducktor/contracts";

export const runtimeTitle = (
  session: Pick<WorkspaceSession, "generatedTitle" | "manualTitle">,
): string | null => chooseTitle(session.manualTitle, session.generatedTitle);

/** The title that the host shows for a chat: its runtime title, or "Untitled session". */
export const displayTitle = (
  session: Pick<WorkspaceSession, "generatedTitle" | "manualTitle">,
): string => runtimeTitle(session) ?? "Untitled session";

export const runtimeTitleWithManualTitle = (
  session: Pick<WorkspaceSession, "generatedTitle">,
  manualTitle: string | null,
): string | null => chooseTitle(manualTitle, session.generatedTitle);

/**
 * Plans the runtime rename for a Workspace Session title change.
 * Returns null when the title stays the same or the session is not bound to a runtime session.
 */
export const planRuntimeTitleRename = (
  session: Pick<WorkspaceSession, "externalSessionId" | "generatedTitle" | "manualTitle">,
  nextTitle: string | null,
): { externalSessionId: string; title: string } | null =>
  session.externalSessionId !== null && nextTitle !== null && nextTitle !== runtimeTitle(session)
    ? { externalSessionId: session.externalSessionId, title: nextTitle }
    : null;

/** The user input that names a chat and marks its activity: a message or a goal objective. */
export type AcceptedUserInput = { readonly text: string; readonly occurredAt: number };

/** A `/goal` message names the chat by its objective. */
export const acceptedMessageInput = (message: AcceptedAgentUserMessage): AcceptedUserInput => {
  const text = visibleMessageText(message.parts);
  return {
    text: textAfterLeadingGoalCommand(text) ?? text,
    occurredAt: Date.parse(message.timestamp),
  };
};

export const buildWorkspaceSessionTitle = (input: AcceptedUserInput): string | null =>
  shortenWorkspaceSessionTitle(input.text);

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

const chooseTitle = (manualTitle: string | null, generatedTitle: string | null): string | null => {
  const title = manualTitle?.trim() || generatedTitle;
  return title ? title : null;
};
