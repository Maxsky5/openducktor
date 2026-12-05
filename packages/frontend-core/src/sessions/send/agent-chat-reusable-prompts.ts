import type { ReusablePrompt } from "@openducktor/contracts";
import { REUSABLE_PROMPT_ARGUMENTS_PLACEHOLDER } from "@openducktor/contracts";
import {
  type AgentSlashCommand,
  type AgentUserMessagePart,
  RESERVED_SYSTEM_SLASH_COMMAND_TRIGGERS,
  reservedSystemSlashCommandMessage,
} from "@openducktor/core";
import {
  type AgentChatComposerDraft,
  type AgentChatComposerSegment,
  normalizeComposerDraft,
} from "../../drafts/agent-chat-composer-draft";
import { formatTerminalExcerptMessage } from "../../terminals/terminal-excerpt";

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

const expandReusablePromptContent = (content: string, argumentText: string): string => {
  if (content.includes(REUSABLE_PROMPT_ARGUMENTS_PLACEHOLDER)) {
    return content.replaceAll(REUSABLE_PROMPT_ARGUMENTS_PLACEHOLDER, () => argumentText);
  }
  if (argumentText.length === 0) {
    return content;
  }
  return `${content}\n${argumentText}`;
};

export const resolveReusablePromptDraftToUserMessageParts = (
  draft: AgentChatComposerDraft,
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
      case "terminal_excerpt":
        break;
    }
  }

  const promptId = readReusablePromptId(customSlashSegment.command);
  const prompt = reusablePrompts.find((entry) => entry.id === promptId);
  if (!prompt) {
    throw new Error(
      `Reusable prompt "${customSlashSegment.command.trigger}" is no longer available.`,
    );
  }

  const argumentText = trailingSegments
    .map((segment) => {
      if (segment.kind === "text") return segment.text;
      if (segment.kind === "terminal_excerpt") return formatTerminalExcerptMessage(segment.excerpt);
      return "";
    })
    .join("")
    .trim();
  const text = expandReusablePromptContent(prompt.content, argumentText);
  if (text.trim().length === 0) {
    throw new Error(
      "Reusable prompt produced an empty message. Add command text or edit the prompt content.",
    );
  }

  return [
    {
      kind: "text",
      text,
    },
  ];
};
