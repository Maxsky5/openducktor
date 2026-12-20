import { isOdtBrowserToolName, toClaudeOdtToolAliases } from "@openducktor/contracts";
import {
  buildToolResultImageContent,
  hasSavedBrowserScreenshotPath,
  normalizeOdtToolName,
  type AgentEvent,
  type AgentStreamPart,
} from "@openducktor/core";
import { readClaudeFileEditPayload } from "./claude-agent-sdk-file-edits";
import { parseClaudeCanonicalJsonObject } from "./claude-agent-sdk-ingress-schemas";
import {
  extractClaudeToolResultImages,
  type ClaudeDecodedToolResult,
} from "./claude-agent-sdk-tool-shapes";
import type { ClaudeToolInput } from "./claude-agent-sdk-types";
import { previewInput, readStringProp, toolPartPresentation } from "./claude-agent-sdk-utils";

type ClaudeTextPart = Extract<AgentStreamPart, { kind: "text" }>;
type ClaudeReasoningPart = Extract<AgentStreamPart, { kind: "reasoning" }>;
type ClaudeToolPart = Extract<AgentStreamPart, { kind: "tool" }>;
type ClaudeFinishStepPart = Extract<AgentStreamPart, { kind: "step" }>;

/** Split SDK snapshots and history entries must use the same block identities. */
export const projectClaudeAssistantBlock = ({
  block,
  index,
  messageId,
  hasToolUse,
}: {
  block: Parameters<typeof readStringProp>[0];
  index: number;
  messageId: string;
  hasToolUse: boolean;
}): ClaudeTextPart | ClaudeReasoningPart | null => {
  const type = readStringProp(block, "type");
  if (type === "text") {
    const text = readStringProp(block, "text");
    return text?.trim()
      ? createClaudeAssistantTextPart({
          messageId,
          partId: hasToolUse ? `${messageId}:text:${index}` : `${messageId}:text`,
          text,
        })
      : null;
  }
  if (type === "thinking") {
    const text = readStringProp(block, "thinking") ?? readStringProp(block, "text");
    return text
      ? createClaudeAssistantReasoningPart({
          messageId,
          partId: `${messageId}:thinking:${index}`,
          text,
        })
      : null;
  }
  return null;
};

export const createClaudeAssistantTextPart = ({
  messageId,
  partId = `${messageId}:text`,
  text,
}: {
  messageId: string;
  partId?: string;
  text: string;
}): ClaudeTextPart => ({
  kind: "text",
  messageId,
  partId,
  text,
  completed: true,
});

export const createClaudeAssistantReasoningPart = ({
  messageId,
  partId,
  text,
}: {
  messageId: string;
  partId: string;
  text: string;
}): ClaudeReasoningPart => ({
  kind: "reasoning",
  messageId,
  partId,
  text,
  completed: true,
});

export const createClaudeFinishStepPart = ({
  messageId,
  reason,
}: {
  messageId: string;
  reason: string;
}): ClaudeFinishStepPart => ({
  kind: "step",
  messageId,
  partId: `${messageId}:finish`,
  phase: "finish",
  reason,
});

// Claude gives a failed shell command as `Exit code N`, then the output of the command.
const CLAUDE_EXIT_CODE_LINE = /^Exit code (\d+)(?:\r?\n|$)/;

/**
 * The error of a failed call. A failed shell command gives its exit code as metadata and the text
 * after the exit code as its output. The clients read the error of a failed call from its output,
 * so a long output does not go to them twice.
 */
const applyClaudeToolError = (part: ClaudeToolPart, text: string): void => {
  const exit = part.toolType === "bash" ? CLAUDE_EXIT_CODE_LINE.exec(text) : null;
  if (!exit) {
    part.error = text;
    return;
  }
  part.metadata = { ...part.metadata, exit: Number(exit[1]) };
  const output = text.slice(exit[0].length);
  if (output.trim().length === 0) {
    part.error = text;
    return;
  }
  part.output = output;
};

export const createClaudeCompletedToolPart = ({
  callId,
  endedAtMs,
  input,
  isError,
  messageId,
  metadata,
  preview,
  raw,
  startedAtMs,
  text,
  tool,
}: {
  callId: string;
  endedAtMs: number;
  input?: ClaudeToolInput;
  isError: boolean;
  messageId: string;
  metadata?: NonNullable<ClaudeToolPart["metadata"]>;
  preview?: string;
  raw?: ClaudeDecodedToolResult["raw"];
  startedAtMs?: number;
  text: string;
  tool: string;
}): ClaudeToolPart => {
  const resolvedPreview = preview ?? (input ? previewInput(tool, input) : undefined);
  const canonicalInput = input
    ? parseClaudeCanonicalJsonObject(input, "claudeToolInput")
    : undefined;
  const canonicalMetadata = metadata
    ? parseClaudeCanonicalJsonObject(metadata, "claudeToolMetadata")
    : undefined;
  const part: ClaudeToolPart = {
    kind: "tool",
    messageId,
    partId: callId,
    callId,
    tool,
    ...toolPartPresentation(tool),
    status: isError ? "error" : "completed",
    endedAtMs,
  };
  if (canonicalInput) {
    part.input = canonicalInput;
  }
  if (resolvedPreview) {
    part.preview = resolvedPreview;
  }
  if (canonicalMetadata) {
    part.metadata = canonicalMetadata;
  }
  if (startedAtMs !== undefined) {
    part.startedAtMs = startedAtMs;
  }
  if (isError) {
    applyClaudeToolError(part, text);
  } else {
    part.output = text;
  }
  if (!isError && raw) {
    Object.assign(part, readClaudeFileEditPayload({ tool, input, raw }));
    const odtTool = normalizeOdtToolName(tool, toClaudeOdtToolAliases);
    const isBrowserTool = odtTool !== null && isOdtBrowserToolName(odtTool);
    if (part.toolType !== "read" && !(isBrowserTool && hasSavedBrowserScreenshotPath(text))) {
      const resultContent = buildToolResultImageContent({
        text: text.length > 0 ? text : null,
        images: extractClaudeToolResultImages(raw),
        isBrowserTool,
      });
      if (resultContent) {
        part.resultContent = resultContent;
      }
    }
  }
  return part;
};

export const claudeAssistantTextPartEvent = ({
  externalSessionId,
  messageId,
  partId,
  reportedModelId,
  text,
  timestamp,
}: {
  externalSessionId: string;
  messageId: string;
  partId?: string;
  reportedModelId?: string | undefined;
  text: string;
  timestamp: string;
}): AgentEvent => ({
  type: "assistant_part",
  ...(reportedModelId && { reportedModelId }),
  externalSessionId,
  timestamp,
  part: createClaudeAssistantTextPart(partId ? { messageId, partId, text } : { messageId, text }),
});
