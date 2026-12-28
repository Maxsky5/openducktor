import {
  type AgentSkillReference,
  type AgentUserMessagePart,
  type AgentUserMessagePromptFileReference,
  type AgentUserMessagePromptSubagentReference,
  type AgentUserMessageSourceText,
  collapseLeadingWhitespaceAfterSkippedPart,
  normalizeAgentUserMessageParts,
  shouldInsertSyntheticSpaceBeforePart,
} from "@openducktor/core";

type OpenCodePromptSkillReference = {
  skill: AgentSkillReference;
  sourceText: AgentUserMessageSourceText;
};

const encodeOpenCodePartToText = (part: AgentUserMessagePart): string | null => {
  if (part.kind === "text") {
    return part.text;
  }
  if (part.kind === "slash_command") {
    return `/${part.command.trigger}`;
  }
  if (part.kind === "file_reference") {
    return `@${part.file.path}`;
  }
  if (part.kind === "skill_mention") {
    return `$${part.skill.name}`;
  }
  if (part.kind === "subagent_reference") {
    return `@${part.subagent.name}`;
  }
  return null;
};

export const buildOpenCodePromptText = (parts: AgentUserMessagePart[]) => {
  const normalized = normalizeAgentUserMessageParts(parts, { preserveTextWhitespace: true });
  let text = "";
  const fileReferences: AgentUserMessagePromptFileReference[] = [];
  const subagentReferences: AgentUserMessagePromptSubagentReference[] = [];
  const skillReferences: OpenCodePromptSkillReference[] = [];
  let previousPart: AgentUserMessagePart | null = null;
  let skippedStructuredPart = false;

  for (const part of normalized) {
    const encodedPart = encodeOpenCodePartToText(part);
    if (encodedPart === null) {
      skippedStructuredPart = true;
      continue;
    }

    if (shouldInsertSyntheticSpaceBeforePart(previousPart, part)) {
      text += " ";
    }

    const start = text.length;
    text +=
      part.kind === "text"
        ? collapseLeadingWhitespaceAfterSkippedPart(text, encodedPart, skippedStructuredPart)
        : encodedPart;
    const sourceText = { value: encodedPart, start, end: text.length };
    if (part.kind === "file_reference") {
      fileReferences.push({ file: part.file, sourceText });
    } else if (part.kind === "subagent_reference") {
      subagentReferences.push({ subagent: part.subagent, sourceText });
    } else if (part.kind === "skill_mention") {
      skillReferences.push({ skill: part.skill, sourceText });
    }
    previousPart = part;
    skippedStructuredPart = false;
  }

  return { text, fileReferences, subagentReferences, skillReferences };
};
