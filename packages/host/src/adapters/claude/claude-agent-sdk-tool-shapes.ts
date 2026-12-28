import type { SDKMessage, SessionStoreEntry } from "@anthropic-ai/claude-agent-sdk";
import type { AgentToolImage } from "@openducktor/contracts";
import type { AgentStreamPart } from "@openducktor/core";
import { z } from "zod";
import {
  claudeProtocolObjectSchema,
  claudeProtocolValueSchema,
  type ClaudeContentBlockIngress,
  type ClaudeProtocolObject,
  type ClaudeProtocolValue,
  parseClaudeCanonicalJsonObject,
} from "./claude-agent-sdk-ingress-schemas";
import type { ClaudeToolInput } from "./claude-agent-sdk-types";
import { previewInput, readStringProp, toolPartPresentation } from "./claude-agent-sdk-utils";

const toolContentStringSchema = z.string();
const toolContentScalarSchema = z.union([z.number(), z.boolean()]);

type ClaudeToolUseMetadata =
  | {
      blockType: ClaudeToolUseBlockType;
      serverName?: string;
    }
  | {
      durationMs: number;
      elapsedTimeSeconds: number;
    };

export type ClaudeDecodedToolUse = {
  blockType: string;
  callId: string;
  input?: ClaudeToolInput;
  metadata?: ClaudeToolUseMetadata;
  toolName: string;
};

export type ClaudeDecodedToolResult = {
  isError: boolean;
  raw: ClaudeProtocolObject;
  text: string;
  toolName?: string;
  toolUseId: string;
};

type ClaudeToolUseBlockType = "tool_use" | "mcp_tool_use" | "server_tool_use";

const claudeToolUseFieldsSchema = z.object({
  arguments: claudeProtocolValueSchema.optional(),
  custom_tool_use_id: z.string().optional(),
  id: z.string().optional(),
  input: claudeProtocolValueSchema.optional(),
  name: z.string().optional(),
  server_name: z.string().optional(),
  tool: z.string().optional(),
  tool_input: claudeProtocolValueSchema.optional(),
  tool_name: z.string().optional(),
  tool_use_id: z.string().optional(),
  type: z.string().optional(),
});
const claudeToolResultFieldsSchema = z.object({
  content: claudeProtocolValueSchema.optional(),
  custom_tool_use_id: z.string().optional(),
  error: z.string().optional(),
  id: z.string().optional(),
  isError: z.boolean().optional(),
  is_error: z.boolean().optional(),
  message: z.string().optional(),
  name: z.string().optional(),
  text: z.string().optional(),
  tool_name: z.string().optional(),
  tool_use_id: z.string().optional(),
  type: z.string().optional(),
});

export const isClaudeToolUseBlockType = (
  type: string | undefined,
): type is ClaudeToolUseBlockType =>
  type === "tool_use" || type === "mcp_tool_use" || type === "server_tool_use";

export const decodeClaudeToolUseBlock = ({
  block,
  fallbackMessageId,
  index,
}: {
  block:
    | ClaudeContentBlockIngress
    | Extract<SDKMessage, { type: "assistant" }>["message"]["content"][number];
  fallbackMessageId: string;
  index: number;
}): ClaudeDecodedToolUse | null => {
  const parsedRecord = claudeProtocolObjectSchema.safeParse(block);
  if (!parsedRecord.success) {
    return null;
  }
  const parsedFields = claudeToolUseFieldsSchema.safeParse(parsedRecord.data);
  if (!parsedFields.success) {
    return null;
  }
  const candidate = parsedFields.data;
  const blockType = candidate.type;
  if (!isClaudeToolUseBlockType(blockType)) {
    return null;
  }

  const callId =
    candidate.id ??
    candidate.tool_use_id ??
    candidate.custom_tool_use_id ??
    `${fallbackMessageId}:tool:${index}`;
  const toolName = candidate.name ?? candidate.tool_name ?? candidate.tool ?? "tool";
  const rawInput = candidate.input ?? candidate.tool_input ?? candidate.arguments;
  const parsedInput = claudeProtocolObjectSchema.safeParse(rawInput);
  const input = parsedInput.success ? parsedInput.data : undefined;
  const metadata: ClaudeToolUseMetadata | undefined =
    blockType === "mcp_tool_use" || blockType === "server_tool_use" ? { blockType } : undefined;
  if (metadata && candidate.server_name) {
    metadata.serverName = candidate.server_name;
  }

  const toolUse: ClaudeDecodedToolUse = {
    blockType,
    callId,
    toolName,
  };
  if (input) {
    toolUse.input = input;
  }
  if (metadata) {
    toolUse.metadata = metadata;
  }
  return toolUse;
};

export const createClaudeRunningToolPart = ({
  messageId,
  startedAtMs,
  toolUse,
}: {
  messageId: string;
  startedAtMs?: number | undefined;
  toolUse: ClaudeDecodedToolUse;
}): Extract<AgentStreamPart, { kind: "tool" }> => {
  const part: Extract<AgentStreamPart, { kind: "tool" }> = {
    kind: "tool",
    messageId,
    partId: toolUse.callId,
    callId: toolUse.callId,
    tool: toolUse.toolName,
    ...toolPartPresentation(toolUse.toolName),
    status: "running",
    inputStreaming: false,
  };
  if (startedAtMs !== undefined) part.startedAtMs = startedAtMs;
  if (toolUse.metadata) {
    part.metadata = toolUse.metadata;
  }
  if (toolUse.input) {
    part.input = parseClaudeCanonicalJsonObject(toolUse.input, "claudeToolInput");
    const preview = previewInput(toolUse.toolName, toolUse.input);
    if (preview) {
      part.preview = preview;
    }
  }
  return part;
};

export const createClaudePendingToolPart = ({
  inputStreaming = false,
  messageId,
  toolUse,
}: {
  inputStreaming?: boolean;
  messageId: string;
  toolUse: ClaudeDecodedToolUse;
}): Extract<AgentStreamPart, { kind: "tool" }> => {
  const part: Extract<AgentStreamPart, { kind: "tool" }> = {
    kind: "tool",
    messageId,
    partId: toolUse.callId,
    callId: toolUse.callId,
    tool: toolUse.toolName,
    ...toolPartPresentation(toolUse.toolName),
    status: "pending",
    inputStreaming,
  };
  if (toolUse.input) {
    part.input = parseClaudeCanonicalJsonObject(toolUse.input, "claudeToolInput");
    const preview = previewInput(toolUse.toolName, toolUse.input);
    if (preview) part.preview = preview;
  }
  if (toolUse.metadata) {
    part.metadata = toolUse.metadata;
  }
  return part;
};

export const timestampMs = (timestamp: string): number => {
  const parsed = Date.parse(timestamp);
  return Number.isNaN(parsed) ? Date.now() : parsed;
};

const stringifyToolResultContent = (value: ClaudeProtocolValue): string => {
  if (value === null) {
    return "";
  }
  const primitive = toolContentScalarSchema.safeParse(value);
  if (primitive.success) {
    return String(primitive.data);
  }
  return JSON.stringify(value, null, 2);
};

/** An image block of a tool result, such as a browser screenshot or MCP image. */
const claudeToolResultImageSchema = z.object({ type: z.literal("image") });
const claudeAnthropicImageBlockSchema = z.object({
  type: z.literal("image"),
  source: z.object({
    type: z.literal("base64").optional(),
    media_type: z.string().min(1),
    data: z.string().min(1),
  }),
});
const claudeMcpImageBlockSchema = z.object({
  type: z.literal("image"),
  mimeType: z.string().min(1),
  data: z.string().min(1),
});

export const extractClaudeToolResultImages = (value: ClaudeProtocolObject): AgentToolImage[] => {
  if (!Array.isArray(value.content)) {
    return [];
  }
  const images: AgentToolImage[] = [];
  for (const block of value.content) {
    if (!(block instanceof Object) || Array.isArray(block) || block.type !== "image") {
      continue;
    }
    const anthropic = claudeAnthropicImageBlockSchema.safeParse(block);
    if (anthropic.success) {
      images.push({
        mimeType: anthropic.data.source.media_type,
        dataBase64: anthropic.data.source.data,
      });
      continue;
    }
    const mcp = claudeMcpImageBlockSchema.safeParse(block);
    if (mcp.success) {
      images.push({
        mimeType: mcp.data.mimeType,
        dataBase64: mcp.data.data,
      });
    }
  }
  return images;
};

const toolResultBlockText = (block: ClaudeProtocolValue): string => {
  const text = toolContentStringSchema.safeParse(block);
  if (text.success) {
    return text.data;
  }
  const record = claudeProtocolObjectSchema.safeParse(block);
  if (!record.success) {
    return stringifyToolResultContent(block);
  }
  // The image data is not text, so the output keeps only the text blocks.
  if (claudeToolResultImageSchema.safeParse(record.data).success) {
    return "";
  }
  return (
    readStringProp(record.data, "text") ??
    readStringProp(record.data, "message") ??
    stringifyToolResultContent(record.data)
  );
};

const claudeToolResultContentText = (value: ClaudeProtocolObject): string => {
  const text =
    readStringProp(value, "content") ??
    readStringProp(value, "text") ??
    readStringProp(value, "message") ??
    readStringProp(value, "error");
  if (text) {
    return text;
  }
  const content = value.content;
  const parsedContent = claudeProtocolValueSchema.safeParse(content);
  if (parsedContent.success && Array.isArray(parsedContent.data)) {
    return parsedContent.data
      .map(toolResultBlockText)
      .filter((entry) => entry.length > 0)
      .join("\n");
  }
  if (parsedContent.success && parsedContent.data !== null) {
    return stringifyToolResultContent(parsedContent.data);
  }
  return "";
};

export const decodeClaudeToolResultValue = (
  value: SessionStoreEntry[string],
  fallbackToolUseId: string | null,
  options: { allowNonToolResultType?: boolean } = {},
): ClaudeDecodedToolResult | null => {
  const parsedRecord = claudeProtocolObjectSchema.safeParse(value);
  if (!parsedRecord.success) {
    return null;
  }
  const parsedFields = claudeToolResultFieldsSchema.safeParse(parsedRecord.data);
  if (!parsedFields.success) {
    return null;
  }
  const record = parsedRecord.data;
  const fields = parsedFields.data;
  const type = fields.type;
  if (
    type &&
    type !== "tool_result" &&
    type !== "mcp_tool_result" &&
    options.allowNonToolResultType !== true
  ) {
    return null;
  }
  const toolUseId =
    readStringProp(record, "tool_use_id") ??
    readStringProp(record, "custom_tool_use_id") ??
    readStringProp(record, "id") ??
    fallbackToolUseId;
  if (!toolUseId) {
    return null;
  }
  const isErrorValue = fields.is_error ?? fields.isError;
  const toolName = fields.tool_name ?? fields.name;
  const result: ClaudeDecodedToolResult = {
    toolUseId,
    isError: isErrorValue === true,
    raw: record,
    text: claudeToolResultContentText(record),
  };
  if (toolName) {
    result.toolName = toolName;
  }
  return result;
};

/** Puts the structured tool output beside the raw result, where the result readers look for it. */
export const mergeTopLevelToolUseResult = (
  result: ClaudeDecodedToolResult,
  toolUseResult: ClaudeProtocolObject | null | undefined,
): ClaudeDecodedToolResult =>
  toolUseResult
    ? { ...result, raw: { ...result.raw, structuredContent: toolUseResult, toolUseResult } }
    : result;
