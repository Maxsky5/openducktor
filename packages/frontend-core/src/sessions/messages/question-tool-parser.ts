import { agentToolDataSchema, type AgentToolData } from "@openducktor/contracts";
import { questionOptionDescription } from "../pending-input/pending-input-labels";
import type { ToolMeta } from "./agent-chat-message-card-model.types";
import { hasNonEmptyText } from "./tool-lifecycle";
import { parseToolOutput } from "./tool-output-utils";

type QuestionToolOption = {
  label: string;
  description: string | null;
};

export type QuestionToolDetail = {
  prompt: string;
  /** The short label of the question, such as `Auth method`, when the prompt is another text. */
  header: string | null;
  options: QuestionToolOption[];
  /** The question takes one or more of its options. */
  multiple: boolean;
  /** The answer is private, such as a password, so clients hide it. */
  secret: boolean;
  answers: string[];
};

type AgentToolValue = AgentToolData[string];

const isAgentToolData = (value: AgentToolValue | undefined): value is AgentToolData =>
  agentToolDataSchema.safeParse(value).success;

const readQuestionPrompt = (value: AgentToolData): string | null => {
  const candidates = [
    value.question,
    value.prompt,
    value.header,
    value.title,
    value.label,
    value.name,
  ];
  for (const candidate of candidates) {
    if (hasNonEmptyText(candidate)) {
      return candidate.trim();
    }
  }
  return null;
};

const normalizeAnswerValues = (value: AgentToolValue | undefined): string[] => {
  if (hasNonEmptyText(value)) {
    return [value.trim()];
  }
  if (Array.isArray(value)) {
    return value.flatMap((entry) => normalizeAnswerValues(entry));
  }
  if (!isAgentToolData(value)) {
    return [];
  }
  return normalizeAnswerValues(
    value.answers ?? value.answer ?? value.response ?? value.responses ?? value.value ?? value.text,
  );
};

const readQuestionOptions = (value: AgentToolValue | undefined): QuestionToolOption[] => {
  if (!Array.isArray(value)) {
    return [];
  }
  return value.flatMap((entry): QuestionToolOption[] => {
    if (hasNonEmptyText(entry)) {
      return [{ label: entry.trim(), description: null }];
    }
    if (!isAgentToolData(entry) || !hasNonEmptyText(entry.label)) {
      return [];
    }
    const label = entry.label.trim();
    return [
      {
        label,
        description: hasNonEmptyText(entry.description)
          ? questionOptionDescription(label, entry.description)
          : null,
      },
    ];
  });
};

const collectQuestionDetails = (value: AgentToolValue | undefined): QuestionToolDetail[] => {
  if (!Array.isArray(value)) {
    return [];
  }
  return value.reduce<QuestionToolDetail[]>((details, entry) => {
    if (!isAgentToolData(entry)) {
      return details;
    }
    const prompt = readQuestionPrompt(entry);
    if (!prompt) {
      return details;
    }
    const header = hasNonEmptyText(entry.header) ? entry.header.trim() : null;
    details.push({
      prompt,
      header: header === prompt ? null : header,
      options: readQuestionOptions(entry.options),
      // Claude `AskUserQuestion` names the flag `multiSelect`. The OpenCode `Question.Prompt` schema
      // and the Codex questions of the adapter name it `multiple`.
      multiple: entry.multiple === true || entry.multiSelect === true,
      secret: entry.secret === true,
      answers: normalizeAnswerValues(
        entry.answers ?? entry.answer ?? entry.response ?? entry.responses,
      ),
    });
    return details;
  }, []);
};

const normalizeAnswerGroups = (value: AgentToolValue | undefined): string[][] => {
  if (Array.isArray(value)) {
    return value.map((entry) => normalizeAnswerValues(entry));
  }
  if (!isAgentToolData(value)) {
    return [];
  }
  const nested =
    value.answers ??
    value.answer ??
    value.responses ??
    value.response ??
    value.result ??
    value.value;
  if (nested === undefined) {
    return Object.values(value).map((entry) => normalizeAnswerValues(entry));
  }
  return normalizeAnswerGroups(nested);
};

/**
 * The answer groups of the first candidate with an answer, one group for each question. A question
 * without an answer keeps its empty group, so the next answers stay with their questions.
 */
const firstNonEmptyAnswerGroups = (candidates: Array<AgentToolValue | undefined>): string[][] => {
  for (const candidate of candidates) {
    const groups = normalizeAnswerGroups(candidate);
    if (groups.some((answers) => answers.length > 0)) {
      return groups;
    }
  }
  return [];
};

export const questionToolDetails = (meta: ToolMeta): QuestionToolDetail[] => {
  if (meta.toolType !== "question") {
    return [];
  }

  const input = meta.input;
  const metadata = meta.metadata;
  const output = parseToolOutput(agentToolDataSchema, meta.output);
  const inputQuestions = collectQuestionDetails(input?.questions);
  const metadataQuestions = collectQuestionDetails(metadata?.questions);
  const outputQuestions = collectQuestionDetails(output?.questions);
  const questions =
    inputQuestions.length > 0
      ? inputQuestions
      : metadataQuestions.length > 0
        ? metadataQuestions
        : outputQuestions;

  if (questions.length === 0) {
    return [];
  }

  const answerGroups = firstNonEmptyAnswerGroups([
    output,
    output?.answers,
    output?.answer,
    output?.responses,
    output?.response,
    output?.result,
    output?.value,
    metadata,
    metadata?.answers,
    metadata?.answer,
    metadata?.responses,
    metadata?.response,
    input,
    input?.answers,
    input?.answer,
    input?.responses,
    input?.response,
  ]);

  return questions.map((entry, index) => ({
    ...entry,
    answers: entry.answers.length > 0 ? entry.answers : (answerGroups[index] ?? []),
  }));
};
