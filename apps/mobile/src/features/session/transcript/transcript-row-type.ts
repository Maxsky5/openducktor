import type { AgentChatToolCallPresentation } from "@openducktor/frontend-core/sessions/send/agent-chat.types";
import type { RuntimeKind } from "@openducktor/contracts";
import {
  type HtmlPreviewToolCall,
  readHtmlPreviewToolCall,
} from "@openducktor/frontend-core/sessions/messages/html-preview-tool";
import { resolveInstructionsMessage } from "@openducktor/frontend-core/sessions/messages/agent-chat-message-kind";
import {
  readSessionToolLine,
  type SessionToolLine,
} from "@openducktor/frontend-core/sessions/messages/session-tool-call";
import { AGENT_SESSION_SYSTEM_PROMPT_PREFIX } from "@openducktor/core";
import type { AgentChatTranscriptRow } from "@openducktor/frontend-core/sessions/transcript/agent-chat-transcript-model";
import type { AgentChatMessage } from "@openducktor/frontend-core/types/agent-orchestrator";
import { isAgentExchangeLine } from "@openducktor/frontend-core/sessions/messages/session-tool-call";

/** Resolves how the runtime presents a tool, such as a workflow tool or a task tool. */
export type PresentToolCall = (
  toolName: string,
  displayLabel?: string,
) => AgentChatToolCallPresentation;

type MessageMeta = NonNullable<AgentChatMessage["meta"]>;
type MetaOf<Kind extends MessageMeta["kind"]> = Extract<MessageMeta, { kind: Kind }>;
type TaskToolPresentation = Extract<AgentChatToolCallPresentation, { kind: "task" }>;
type ArtifactToolPresentation = Extract<AgentChatToolCallPresentation, { kind: "artifact" }>;
type WorkflowToolPresentation = Extract<AgentChatToolCallPresentation, { kind: "workflow" }>;

/** The row of a message, with the data that its row view needs, as the desktop `MessageBody`. */
export type MessageRowKind =
  | { kind: "image"; meta: MetaOf<"image_generation"> }
  | { kind: "reasoning" }
  | { kind: "computer_use"; meta: MetaOf<"tool"> }
  | { kind: "task_tool"; meta: MetaOf<"tool">; taskTool: TaskToolPresentation["taskTool"] }
  | {
      kind: "workflow_tool";
      meta: MetaOf<"tool">;
      displayName: string;
      odtTool: WorkflowToolPresentation["odtTool"];
    }
  | {
      kind: "artifact_tool";
      meta: MetaOf<"tool">;
      displayName: string;
      operation: ArtifactToolPresentation["operation"];
    }
  | { kind: "tool"; meta: MetaOf<"tool">; displayName: string }
  | {
      kind: "session_exchange";
      meta: MetaOf<"tool">;
      line: SessionToolLine;
      displayName: string;
    }
  | { kind: "html_preview"; meta: MetaOf<"tool">; preview: HtmlPreviewToolCall }
  | { kind: "subagent"; meta: MetaOf<"subagent"> }
  | { kind: "notice"; meta: MetaOf<"session_notice"> }
  | { kind: "user" }
  | { kind: "assistant" }
  | { kind: "system" };

// FlashList reads the type of each row that it has not measured on every layout pass, so a long
// transcript asks it thousands of times. A message object never changes, so its kind builds once.
const rowKinds = new WeakMap<PresentToolCall, WeakMap<AgentChatMessage, MessageRowKind>>();

/** The row kind of a message. Show reasoning decides earlier whether reasoning rows exist. */
export const messageRowKind = (
  message: AgentChatMessage,
  presentToolCall: PresentToolCall,
): MessageRowKind => {
  let kinds = rowKinds.get(presentToolCall);
  if (!kinds) {
    kinds = new WeakMap();
    rowKinds.set(presentToolCall, kinds);
  }
  const known = kinds.get(message);
  if (known) return known;
  const kind = resolveMessageRowKind(message, presentToolCall);
  kinds.set(message, kind);
  return kind;
};

const resolveMessageRowKind = (
  message: AgentChatMessage,
  presentToolCall: PresentToolCall,
): MessageRowKind => {
  const meta = message.meta;
  switch (meta?.kind) {
    case "image_generation":
      return { kind: "image", meta };
    case "reasoning":
      return { kind: "reasoning" };
    case "tool": {
      const presentation = presentToolCall(meta.tool, meta.displayLabel);
      // A blocked call shows one line and the reason of the policy, whatever its tool.
      if (meta.denial) return { kind: "tool", meta, displayName: presentation.displayName };
      if (meta.toolType === "computer_use") return { kind: "computer_use", meta };
      const preview = readHtmlPreviewToolCall(meta);
      if (preview) return { kind: "html_preview", meta, preview };
      if (presentation.kind === "task") {
        return { kind: "task_tool", meta, taskTool: presentation.taskTool };
      }
      if (presentation.kind === "artifact") {
        return {
          kind: "artifact_tool",
          meta,
          displayName: presentation.displayName,
          operation: presentation.operation,
        };
      }
      if (presentation.kind === "workflow") {
        return {
          kind: "workflow_tool",
          meta,
          displayName: presentation.displayName,
          odtTool: presentation.odtTool,
        };
      }
      // A send to another agent, its wait, and the reply show as messages between agents. A
      // failed call keeps its tool line with the error.
      const sessionLine = readSessionToolLine(meta);
      if (sessionLine && isAgentExchangeLine(sessionLine) && meta.status !== "error") {
        return {
          kind: "session_exchange",
          meta,
          line: sessionLine,
          displayName: presentation.displayName,
        };
      }
      return { kind: "tool", meta, displayName: presentation.displayName };
    }
    case "subagent":
      return { kind: "subagent", meta };
    case "session_notice":
      return { kind: "notice", meta };
    default:
      break;
  }
  if (message.role === "user") return { kind: "user" };
  if (message.role === "assistant") return { kind: "assistant" };
  // A thinking message without reasoning parts shows as plain text with a header, as on desktop.
  return { kind: "system" };
};

/**
 * True for OpenCode system text that is not an instruction message, such as a Plan mode reminder.
 * As on desktop, it folds into a "Show system message" box. Other runtimes show it as plain text.
 */
export const foldsSystemText = (message: AgentChatMessage, runtimeKind: RuntimeKind): boolean =>
  message.role === "system" &&
  runtimeKind === "opencode" &&
  resolveInstructionsMessage(message, "") === null;

const isSystemPromptRow = (row: AgentChatTranscriptRow): boolean =>
  row.kind === "message" &&
  row.message.role === "system" &&
  row.message.content.startsWith(AGENT_SESSION_SYSTEM_PROMPT_PREFIX);

/**
 * The rows that a phone shows. The system prompt is long setup text, so the mobile transcript
 * leaves it out. The list keeps the same array while no row is removed.
 */
export const mobileTranscriptRows = (rows: readonly AgentChatTranscriptRow[]) => {
  let visible: AgentChatTranscriptRow[] | undefined;
  const managed: MetaOf<"subagent">[] = [];
  for (const [index, row] of rows.entries()) {
    if (isSystemPromptRow(row)) {
      visible ??= rows.slice(0, index);
      continue;
    }
    visible?.push(row);
    const meta = row.kind === "message" && row.message.meta;
    if (meta && meta.kind === "subagent" && meta.managed) managed.push(meta);
  }
  return { rows: visible ?? rows, managed };
};
