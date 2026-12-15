import {
  ODT_HTML_PREVIEW_TOOL_NAME,
  toClaudeOdtToolAliases,
  toOpencodeExposedOdtToolIds,
  type AgentToolData,
  type AgentToolPart,
  type AgentToolResultContent,
} from "@openducktor/contracts";
import type { AgentSessionHistoryMessage } from "@openducktor/core";
import type { JSONType } from "zod";

/**
 * The characters that a long tool string keeps in compact history. Row summaries read at most
 * 220 characters, and browser rows find the saved screenshot path near the start of the output.
 */
export const TOOL_DETAIL_PREVIEW_LENGTH = 1024;

/** Their rows read the full input, output, and metadata. */
const WHOLE_TOOL_TYPES = new Set<AgentToolPart["toolType"]>(["question", "todo", "file_edit"]);

/** Their rows parse the output as JSON. The set holds each name as every runtime calls it. */
const WHOLE_OUTPUT_TOOLS = new Set(
  [
    "odt_search_tasks",
    "odt_create_task",
    "odt_start_subagent",
    "odt_update_task",
    "odt_set_task_artifact",
    ODT_HTML_PREVIEW_TOOL_NAME,
  ].flatMap((name) => [...toOpencodeExposedOdtToolIds(name), ...toClaudeOdtToolAliases(name)]),
);

/**
 * Cuts the long strings of finished tool parts and marks the cut details in `detailsOmitted`. A
 * remote client loads the full part with `agent_runtime_load_session_tool_part` when the user opens
 * its details. Running parts stay whole, because live events still update them.
 */
export const withToolDetailsOnDemand = (
  history: AgentSessionHistoryMessage[],
): AgentSessionHistoryMessage[] =>
  history.map((message) =>
    message.role === "system"
      ? message
      : {
          ...message,
          parts: message.parts.map((part) => (part.kind === "tool" ? compact(part) : part)),
        },
  );

const compact = (part: AgentToolPart): AgentToolPart => {
  if (part.status === "pending" || part.status === "running" || WHOLE_TOOL_TYPES.has(part.toolType))
    return part;
  let cut = false;
  const shorten = (text: string): string => {
    if (text.length <= TOOL_DETAIL_PREVIEW_LENGTH) return text;
    cut = true;
    return text.slice(0, TOOL_DETAIL_PREVIEW_LENGTH);
  };
  /** Runs `read` and says whether it cut a string. */
  const cuts = (read: () => void): boolean => {
    cut = false;
    read();
    return cut;
  };
  const shortenJson = (value: JSONType): JSONType => {
    // oxlint-disable-next-line anti-slop/no-runtime-typeof -- The tool part schema validated this JSON value.
    if (typeof value === "string") return shorten(value);
    if (Array.isArray(value)) return value.map(shortenJson);
    // oxlint-disable-next-line anti-slop/no-runtime-typeof -- The tool part schema validated this JSON value.
    return value === null || typeof value !== "object" ? value : shortenData(value);
  };
  const shortenData = (data: AgentToolData): AgentToolData =>
    Object.fromEntries(Object.entries(data).map(([key, item]) => [key, shortenJson(item)]));
  const shortenContent = (content: AgentToolResultContent): AgentToolResultContent => {
    if (content.kind === "text") return { ...content, text: shorten(content.text) };
    const file = { ...content.file };
    // A truncated data URL is unreadable; omit it so clients load the full part on demand.
    if (file.downloadUri !== undefined && file.downloadUri.length > TOOL_DETAIL_PREVIEW_LENGTH) {
      cut = true;
      delete file.downloadUri;
    }
    if (
      file.uri !== undefined &&
      file.uri.startsWith("data:") &&
      file.uri.length > TOOL_DETAIL_PREVIEW_LENGTH
    ) {
      cut = true;
      delete file.uri;
    }
    if (!file.uri && !file.downloadUri && !file.name && !file.unavailableReason) {
      file.name = "attachment";
    }
    return { ...content, file };
  };
  const result: AgentToolPart = { ...part };
  const inputCut = cuts(() => {
    if (part.input) result.input = shortenData(part.input);
  });
  const outputCut = cuts(() => {
    if (part.metadata) result.metadata = shortenData(part.metadata);
    if (WHOLE_OUTPUT_TOOLS.has(part.tool.trim())) return;
    if (part.output !== undefined) result.output = shorten(part.output);
    if (part.resultContent) result.resultContent = part.resultContent.map(shortenContent);
  });
  if (!inputCut && !outputCut) return part;
  const omitted: NonNullable<AgentToolPart["detailsOmitted"]> = {};
  if (inputCut) omitted.input = true;
  if (outputCut) omitted.output = true;
  result.detailsOmitted = omitted;
  return result;
};

/** The tool part with this part ID and call ID, or null. */
export const findSessionToolPart = (
  history: AgentSessionHistoryMessage[],
  { partId, callId }: { partId: string; callId: string },
): AgentToolPart | null => {
  for (const message of history) {
    if (message.role === "system") continue;
    const match = message.parts.find(
      (part): part is AgentToolPart =>
        part.kind === "tool" && part.partId === partId && part.callId === callId,
    );
    if (match) return match;
  }
  return null;
};
