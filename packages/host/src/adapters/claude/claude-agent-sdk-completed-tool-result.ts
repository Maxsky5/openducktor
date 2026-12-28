import type { AgentStreamPart } from "@openducktor/core";
import {
  applyClaudeTaskToolResult,
  type ClaudeTodoState,
  claudeTodoToolPresentation,
} from "./claude-agent-sdk-todos";
import { readClaudeAskUserQuestionResultAnswers } from "./claude-agent-sdk-questions";
import { createClaudeCompletedToolPart } from "./claude-agent-sdk-transcript-parts";
import type { ClaudeDecodedToolResult, ClaudeDecodedToolUse } from "./claude-agent-sdk-tool-shapes";

type CompletedToolPart = Extract<AgentStreamPart, { kind: "tool" }>;

type ProjectClaudeCompletedToolResultInput = {
  callId: string;
  endedAtMs: number;
  input?: ClaudeDecodedToolUse["input"] | undefined;
  isError: boolean;
  messageId: string;
  metadata?: CompletedToolPart["metadata"] | undefined;
  preview?: string | undefined;
  raw: ClaudeDecodedToolResult["raw"];
  resultText: string;
  startedAtMs?: number | undefined;
  state: ClaudeTodoState;
  tool: string;
};

export const projectClaudeCompletedToolResult = ({
  callId,
  endedAtMs,
  input,
  isError,
  messageId,
  metadata,
  preview,
  raw,
  resultText,
  startedAtMs,
  state,
  tool,
}: ProjectClaudeCompletedToolResultInput) => {
  const todos = applyClaudeTaskToolResult({ input, isError, raw, state, tool });
  const todoPresentation = todos ? claudeTodoToolPresentation(todos) : null;
  // The tool part keeps the answers of a question as OpenCode does: one group for each question.
  const answers = readClaudeAskUserQuestionResultAnswers(tool, input, raw.toolUseResult);
  return {
    todos,
    part: createClaudeCompletedToolPart({
      callId,
      endedAtMs,
      input: todoPresentation?.input ?? input,
      isError,
      messageId,
      metadata: answers ? { ...metadata, answers } : metadata,
      // An empty preview must not hide the preview of the input.
      preview: todoPresentation ? undefined : preview || undefined,
      raw,
      startedAtMs,
      text: todoPresentation?.text ?? resultText,
      tool,
    }),
  };
};
