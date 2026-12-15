import { type WorkflowRoleId as AgentRole } from "@openducktor/workflows";
import { RUNTIME_DESCRIPTORS_BY_KIND, type RuntimeKind } from "@openducktor/contracts";
import type { AgentModelCatalog } from "@openducktor/core";
import { agentModelInfoParts } from "../../lib/agent-model-presentation";
import { isFinalAssistantChatMessage } from "../agent-orchestrator/support/messages";
import type { AgentChatMessage } from "../../types/agent-orchestrator";
import { stripToolPrefix } from "./tool-text-utils";

const MESSAGE_TIME_FORMATTER = new Intl.DateTimeFormat("en-US", {
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
});

export const formatTime = (timestamp: string | number): string => {
  const value = new Date(timestamp);
  if (Number.isNaN(value.getTime())) {
    return "";
  }
  return MESSAGE_TIME_FORMATTER.format(value);
};

const isJsonWhitespace = (ch: string): boolean =>
  ch === " " || ch === "\t" || ch === "\r" || ch === "\n";

const JSON_DELIMITERS = new Set([" ", "\t", "\r", "\n", "{", "}", "[", "]", ",", ":", '"']);

// Formats already-validated JSON without round-tripping through JS Number so large integers keep
// every digit.
const formatValidatedJson = (json: string): string => {
  const out: string[] = [];
  let depth = 0;
  let i = 0;
  while (i < json.length) {
    const ch = json.charAt(i);
    if (isJsonWhitespace(ch)) {
      i += 1;
    } else if (ch === '"') {
      const start = i;
      i += 1;
      while (i < json.length) {
        const next = json.charAt(i);
        if (next === "\\") i += 2;
        else if (next === '"') {
          i += 1;
          break;
        } else i += 1;
      }
      out.push(json.slice(start, i));
    } else if (ch === "{" || ch === "[") {
      let look = i + 1;
      while (look < json.length && isJsonWhitespace(json.charAt(look))) look += 1;
      const close = ch === "{" ? "}" : "]";
      if (json.charAt(look) === close) {
        out.push(ch + close);
        i = look + 1;
      } else {
        depth += 1;
        out.push(`${ch}\n${"  ".repeat(depth)}`);
        i += 1;
      }
    } else if (ch === "}" || ch === "]") {
      depth -= 1;
      out.push(`\n${"  ".repeat(depth)}${ch}`);
      i += 1;
    } else if (ch === ",") {
      out.push(`,\n${"  ".repeat(depth)}`);
      i += 1;
    } else if (ch === ":") {
      out.push(": ");
      i += 1;
    } else {
      const start = i;
      while (i < json.length && !JSON_DELIMITERS.has(json.charAt(i))) i += 1;
      out.push(json.slice(start, i));
    }
  }
  return out.join("");
};

export const formatRawJsonLikeText = (value: string): string => {
  const trimmed = value.trim();
  if (trimmed.length === 0) {
    return "";
  }
  if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
    try {
      JSON.parse(trimmed);
      return formatValidatedJson(trimmed);
    } catch {
      return value;
    }
  }
  return value;
};

export { stripToolPrefix };

export const toSingleLineMarkdown = (value: string): string => {
  return value
    .replace(/\s*\n+\s*/g, " ")
    .replace(/\s{2,}/g, " ")
    .trim();
};

export const assistantRoleFromMessage = (message: AgentChatMessage): AgentRole | null => {
  if (message.role !== "assistant") {
    return null;
  }
  if (message.meta?.kind === "assistant") {
    return message.meta.agentRole ? message.meta.agentRole : null;
  }
  return null;
};

export const roleLabel = (role: AgentChatMessage["role"], message: AgentChatMessage): string => {
  if (role === "assistant") {
    const assistantRole = assistantRoleFromMessage(message);
    return assistantRole ? assistantRole : "Assistant";
  }
  if (role === "thinking") {
    return "Thinking";
  }
  if (role === "tool") {
    return "Activity";
  }
  return "System";
};

export const getAssistantFooterData = (
  message: AgentChatMessage,
  runtimeKind: RuntimeKind | null,
  modelCatalog?: AgentModelCatalog | null,
) => {
  if (!isFinalAssistantChatMessage(message)) {
    return { infoParts: [] } satisfies { infoParts: string[] };
  }

  const sourceRuntime = message.sourceRuntimeKind ?? runtimeKind;
  // Native history can omit a turn's model. Use the originating runtime label in that case.
  const model =
    !message.meta.modelId?.trim() && sourceRuntime
      ? { ...message.meta, providerId: sourceRuntime }
      : message.meta;
  const infoParts = agentModelInfoParts(model, modelCatalog);
  const rate = message.meta.generationTokensPerSecond;
  if (
    rate !== undefined &&
    sourceRuntime &&
    RUNTIME_DESCRIPTORS_BY_KIND[sourceRuntime].capabilities.optionalSurfaces
      .supportsTurnGenerationRate
  ) {
    const formattedRate = rate > 0 && rate < 0.1 ? "<0.1" : rate.toFixed(1);
    return { infoParts, generationRateLabel: `${formattedRate} tok/s` };
  }
  return { infoParts };
};
