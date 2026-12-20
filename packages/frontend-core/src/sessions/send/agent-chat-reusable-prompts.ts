import {
  type MessageContextBodyPart,
  REUSABLE_PROMPT_ARGUMENTS_PLACEHOLDER,
  type ReusablePrompt,
} from "@openducktor/contracts";
import {
  type AgentSlashCommand,
  type AgentUserMessagePart,
  RESERVED_SYSTEM_SLASH_COMMAND_TRIGGERS,
  reservedSystemSlashCommandMessage,
} from "@openducktor/core";
import {
  type AgentChatComposerSegment,
  normalizeComposerDraft,
  type OutgoingComposerDraft,
} from "../../drafts/agent-chat-composer-draft";
import {
  encodeDraftEnvelope,
  segmentsToMessageContextBody,
} from "../../drafts/agent-chat-composer-message-parts";

const REUSABLE_PROMPT_COMMAND_ID_PREFIX = "reusable-prompt:";

export const toReusablePromptSlashCommand = (prompt: ReusablePrompt): AgentSlashCommand => {
  const command: AgentSlashCommand = {
    id: `${REUSABLE_PROMPT_COMMAND_ID_PREFIX}${prompt.id}`,
    trigger: prompt.name,
    title: prompt.name,
    source: "custom",
    hints: [],
  };
  if (prompt.description.trim().length > 0) {
    command.description = prompt.description;
  }
  return command;
};

export const isReusablePromptSlashCommand = (command: AgentSlashCommand): boolean =>
  command.source === "custom" && command.id.startsWith(REUSABLE_PROMPT_COMMAND_ID_PREFIX);

const readReusablePromptId = (command: AgentSlashCommand): string | null => {
  if (!isReusablePromptSlashCommand(command)) {
    return null;
  }
  return command.id.slice(REUSABLE_PROMPT_COMMAND_ID_PREFIX.length);
};

const isMeaningfulSegment = (segment: AgentChatComposerSegment): boolean => {
  if (segment.kind === "text") {
    return segment.text.trim().length > 0;
  }
  return true;
};

/** The arguments in reading order, with the whitespace around them trimmed. */
const trimArgumentParts = (parts: MessageContextBodyPart[]): MessageContextBodyPart[] => {
  const trimmed = parts.slice();
  const first = trimmed[0];
  if (first?.kind === "text") trimmed[0] = { kind: "text", text: first.text.trimStart() };
  const last = trimmed.at(-1);
  if (last?.kind === "text")
    trimmed[trimmed.length - 1] = { kind: "text", text: last.text.trimEnd() };
  return trimmed.filter((part) => part.kind !== "text" || part.text.length > 0);
};

/**
 * The prompt content with the arguments in place of each placeholder, or after the content. The
 * arguments keep their chips, so the codec writes their markers and one envelope at the end.
 */
const expandReusablePromptContent = (
  content: string,
  argumentParts: MessageContextBodyPart[],
): MessageContextBodyPart[] => {
  if (content.includes(REUSABLE_PROMPT_ARGUMENTS_PLACEHOLDER)) {
    return content
      .split(REUSABLE_PROMPT_ARGUMENTS_PLACEHOLDER)
      .flatMap((piece, index): MessageContextBodyPart[] => [
        ...(index > 0 ? argumentParts : []),
        { kind: "text", text: piece },
      ]);
  }
  if (argumentParts.length === 0) {
    return [{ kind: "text", text: content }];
  }
  return [{ kind: "text", text: `${content}\n` }, ...argumentParts];
};

export const resolveReusablePromptDraftToUserMessageParts = (
  draft: OutgoingComposerDraft,
  reusablePrompts: ReusablePrompt[],
): AgentUserMessagePart[] | null => {
  const normalizedDraft = normalizeComposerDraft(draft);
  const slashSegments = normalizedDraft.segments.filter(
    (segment) => segment.kind === "slash_command",
  );
  const customSlashSegment = slashSegments.find((segment) =>
    isReusablePromptSlashCommand(segment.command),
  );

  if (!customSlashSegment) {
    return null;
  }
  const trigger = customSlashSegment.command.trigger.toLowerCase();
  if (RESERVED_SYSTEM_SLASH_COMMAND_TRIGGERS.has(trigger)) {
    throw new Error(reservedSystemSlashCommandMessage(trigger));
  }
  if (slashSegments.length !== 1) {
    throw new Error("Reusable prompt messages must contain exactly one slash command.");
  }
  if ((normalizedDraft.attachments ?? []).length > 0) {
    throw new Error("Remove attachments before sending a reusable prompt slash command.");
  }

  const slashSegmentIndex = normalizedDraft.segments.findIndex(
    (segment) => segment.id === customSlashSegment.id,
  );
  if (slashSegmentIndex < 0) {
    throw new Error("Reusable prompt slash command is missing from the composer draft.");
  }

  const hasContentBeforeSlash = normalizedDraft.segments
    .slice(0, slashSegmentIndex)
    .some(isMeaningfulSegment);
  if (hasContentBeforeSlash) {
    throw new Error("Reusable prompt slash commands must be the first message item.");
  }

  const trailingSegments = normalizedDraft.segments.slice(slashSegmentIndex + 1);
  for (const segment of trailingSegments) {
    switch (segment.kind) {
      case "text":
      case "terminal_excerpt":
      case "model_mention":
      case "pull_request_reference":
      case "session_mention":
        break;
      case "file_reference":
        throw new Error("Remove file references before sending a reusable prompt slash command.");
      case "skill_mention":
        throw new Error("Remove skill references before sending a reusable prompt slash command.");
      case "subagent_reference":
        throw new Error(
          "Remove subagent references before sending a reusable prompt slash command.",
        );
      case "slash_command":
        throw new Error("Reusable prompt messages must contain exactly one slash command.");
    }
  }
  // Only text, terminal excerpts, session chips, and pull request chips remain.
  const promptId = readReusablePromptId(customSlashSegment.command);
  const prompt = reusablePrompts.find((entry) => entry.id === promptId);
  if (!prompt) {
    throw new Error(
      `Reusable prompt "${customSlashSegment.command.trigger}" is no longer available.`,
    );
  }

  const argumentParts = trimArgumentParts(
    segmentsToMessageContextBody(trailingSegments).flatMap((part): MessageContextBodyPart[] =>
      part.kind === "opaque" ? [] : [part],
    ),
  );
  const body = expandReusablePromptContent(prompt.content, argumentParts);
  const hasContent = body.some((part) => part.kind === "context" || part.text.trim().length > 0);
  if (!hasContent) {
    throw new Error(
      "Reusable prompt produced an empty message. Add command text or edit the prompt content.",
    );
  }
  return encodeDraftEnvelope(normalizedDraft, body);
};
