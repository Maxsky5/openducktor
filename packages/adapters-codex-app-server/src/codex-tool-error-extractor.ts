import {
  odtToolErrorPayloadSchema,
  type CodexAppServerThreadItem,
  type CodexAppServerJsonValue,
} from "@openducktor/contracts";
import {
  extractStringField,
  readCodexObject,
  readNonEmptyCodexString,
} from "./codex-app-server-shared";
import { codexToolResultText } from "./codex-mcp-result";

type CodexDynamicToolCallItem = Extract<CodexAppServerThreadItem, { type: "dynamicToolCall" }>;
type CodexFileChangeItem = Extract<CodexAppServerThreadItem, { type: "fileChange" }>;
type CodexMcpToolCallItem = Extract<CodexAppServerThreadItem, { type: "mcpToolCall" }>;

const errorMessageFromValue = (value: CodexAppServerJsonValue | undefined): string | null => {
  return readNonEmptyCodexString(value) ?? extractStringField(value, ["message"]);
};

const odtErrorEnvelopeMessage = (value: CodexAppServerJsonValue | undefined): string | null => {
  const record = readCodexObject(value);
  if (!record) {
    return null;
  }

  const parsedOdtError = odtToolErrorPayloadSchema.safeParse(record);
  if (!parsedOdtError.success) {
    return null;
  }

  const message = parsedOdtError.data.error.message.trim();
  return message.length > 0 ? message : "Tool failed";
};

const looseErrorEnvelopeMessage = (value: CodexAppServerJsonValue | undefined): string | null => {
  const record = readCodexObject(value);
  if (record?.ok !== false) {
    return null;
  }

  return odtErrorEnvelopeMessage(record) ?? errorMessageFromValue(record.error) ?? "Tool failed";
};

const mcpTransportErrorMessage = (value: CodexAppServerJsonValue | undefined): string | null => {
  const text = readNonEmptyCodexString(value);
  return text && /^MCP error\s+-?\d+:/i.test(text) ? text : null;
};

const mcpContentErrorMessage = (value: CodexAppServerJsonValue | undefined): string | null => {
  const text = codexToolResultText(value);
  if (!text) {
    return null;
  }
  return odtErrorEnvelopeMessage(text) ?? mcpTransportErrorMessage(text);
};

const dynamicContentErrorMessage = (value: CodexAppServerJsonValue | undefined): string | null => {
  const text = codexToolResultText(value);
  return text ? looseErrorEnvelopeMessage(text) : null;
};

export const codexMcpToolErrorFromResult = (item: CodexMcpToolCallItem): string | null =>
  item.error?.message ??
  odtErrorEnvelopeMessage(item.result?.structuredContent) ??
  mcpContentErrorMessage(item.result?.content);

export const codexDynamicToolErrorFromItem = (item: CodexDynamicToolCallItem): string | null =>
  dynamicContentErrorMessage(item.contentItems) ??
  (item.success === false || item.status === "failed" ? "Tool failed" : null);

export const codexFileChangeErrorFromItem = (item: CodexFileChangeItem): string | null => {
  if (item.status === "declined") return "The file change was declined.";
  return item.status === "failed" ? "Tool failed" : null;
};
