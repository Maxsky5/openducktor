import type { SessionMessage } from "@anthropic-ai/claude-agent-sdk";
import type { AgentEvent, AgentSessionHistoryMessage, AgentStreamPart } from "@openducktor/core";
import {
  type ClaudeBackgroundToolState,
  projectClaudeBackgroundTaskEdge,
  projectClaudeBackgroundActiveTasks,
  projectClaudeBackgroundTaskSnapshot,
  projectClaudeBackgroundToolResult,
  projectClaudeBackgroundToolUse,
} from "./claude-agent-sdk-background-tools";
import { projectClaudeCompletedToolResult } from "./claude-agent-sdk-completed-tool-result";
import { readStringProp, readText } from "./claude-agent-sdk-utils";
import type { MutableAssistantHistoryMessage } from "./claude-agent-sdk-history-assistant";
import { readHistorySessionId } from "./claude-agent-sdk-history-entry";
import type {
  ClaudeHistoryConversationMessage,
  ClaudeHistoryMessage,
} from "./claude-agent-sdk-history-messages";
import { claudeHistoryToolDenial } from "./claude-agent-sdk-tool-denials";
import { readHistoryToolResults } from "./claude-agent-sdk-history-support";
import type { ClaudeTaskNotification } from "./claude-agent-sdk-runtime-messages";
import { readStructuredClaudeAgentResult } from "./claude-agent-sdk-subagent-results";
import { claudeSubagentExternalSessionId } from "./claude-agent-sdk-subagent-transcripts";
import {
  emitClaudeAgentToolResultSubagentPart,
  emitClaudeTaskStopSubagentPart,
  handleClaudeSubagentSystemMessage,
  isClaudeAgentToolName,
} from "./claude-agent-sdk-subagents";
import {
  type ClaudeTodoProjectionState,
  type ClaudeTodoState,
  rememberClaudeTodoToolResult,
} from "./claude-agent-sdk-todos";
import { timestampMs } from "./claude-agent-sdk-tool-shapes";
import { isClaudeToolUseRetracted } from "./claude-agent-sdk-transcript-correlation";
import type { ClaudeToolInput } from "./claude-agent-sdk-types";

type SubagentPart = Extract<AgentStreamPart, { kind: "subagent" }>;

export type ClaudeHistoryToolResultState = ClaudeBackgroundToolState & {
  activeBackgroundSubagentTaskIds: Set<string>;
  assistantMessagesByToolCallId: Map<string, MutableAssistantHistoryMessage>;
  hiddenSubagentTaskIds: Set<string>;
  history: AgentSessionHistoryMessage[];
  retractedSubagentTaskIds: Set<string>;
  retractedToolUseIds: Set<string>;
  subagentAgentIdsByToolUseId: Map<string, string>;
  /** The last notification of each ended subagent run. */
  subagentEndTextsByTaskId: Map<string, string>;
  subagentMessageIdsByTaskId: Map<string, string>;
  subagentTaskIdsByToolUseId: Map<string, string>;
  todoProjectionState: ClaudeTodoProjectionState;
  todosById: ClaudeTodoState;
  transcriptExternalSessionId: string | undefined;
};

export const applyClaudeHistoryTaskSnapshot = (
  state: ClaudeHistoryToolResultState,
  message: Parameters<typeof projectClaudeBackgroundTaskSnapshot>[1],
  timestamp: string,
): void => {
  for (const part of projectClaudeBackgroundTaskSnapshot(state, message, timestamp)) {
    replaceHistoryToolPart(state, part);
  }
};

export const applyClaudeHistoryActiveTasks = (
  state: ClaudeHistoryToolResultState,
  activeTaskIds: ReadonlySet<string> | undefined,
  now: () => string,
): void => {
  if (!activeTaskIds) return;
  for (const part of projectClaudeBackgroundActiveTasks(state, activeTaskIds, now())) {
    replaceHistoryToolPart(state, part);
  }
};

export const applyClaudeHistoryToolUses = (
  state: ClaudeHistoryToolResultState,
  message: MutableAssistantHistoryMessage,
  timestamp: string,
): void => {
  message.parts = message.parts.map((part) => {
    if (part.kind !== "tool") return part;
    const prior = state.assistantMessagesByToolCallId
      .get(part.callId)
      ?.parts.find((item) => item.kind === "tool" && item.callId === part.callId);
    if (prior?.kind === "tool") {
      return { ...prior, input: part.input ?? prior.input };
    }
    state.backgroundToolCallIdsSinceSnapshot?.add(part.callId);
    return projectClaudeBackgroundToolUse(state, part, timestamp);
  });
};

const replaceHistoryToolPart = (
  state: ClaudeHistoryToolResultState,
  part: Extract<AgentStreamPart, { kind: "tool" }>,
): void => {
  const message = state.assistantMessagesByToolCallId.get(part.callId);
  if (!message) return;
  message.parts = message.parts.map((candidate) =>
    candidate.kind === "tool" && candidate.callId === part.callId ? part : candidate,
  );
};

const historySessionId = (
  state: ClaudeHistoryToolResultState,
  entry: ClaudeHistoryMessage,
): string => state.transcriptExternalSessionId ?? readHistorySessionId(entry);

const findHistorySubagent = (
  state: ClaudeHistoryToolResultState,
  entry: ClaudeHistoryMessage,
  agentId: string,
): SubagentPart | undefined => {
  const externalSessionId = claudeSubagentExternalSessionId(
    historySessionId(state, entry),
    agentId,
  );
  for (const message of state.history) {
    for (const part of message.parts) {
      if (part.kind === "subagent" && part.externalSessionId === externalSessionId) return part;
    }
  }
  return undefined;
};

/** True for a notification that says nothing new about its subagent. */
export const skipsClaudeHistoryNotification = (
  state: ClaudeHistoryToolResultState,
  entry: ClaudeHistoryMessage,
  { taskId, status }: ClaudeTaskNotification,
  text: string,
): boolean => {
  const subagent = findHistorySubagent(state, entry, taskId);
  // Other tasks read the delivered copy only.
  if (!subagent) return entry.type === "queue-operation";
  if (state.subagentEndTextsByTaskId.get(taskId) === text) return true;
  // After a restart, Claude reports each run that it did not deliver as stopped, also a run that
  // ended before the restart.
  if (status === "stopped" && subagent.endedAtMs !== undefined) return true;
  state.subagentEndTextsByTaskId.set(taskId, text);
  return false;
};

/** A message to an ended subagent starts its next run. */
const resumeHistorySubagent = (
  state: ClaudeHistoryToolResultState,
  entry: ClaudeHistoryMessage,
  result: ReturnType<typeof readHistoryToolResults>[number],
  input: ClaudeToolInput | undefined,
  timestamp: string,
): void => {
  if (result.isError) return;
  const agentId =
    readStringProp(readStructuredClaudeAgentResult(result.raw), "resumedAgentId") ??
    readStringProp(input, "to");
  if (!agentId) return;
  const subagent = findHistorySubagent(state, entry, agentId);
  if (subagent?.endedAtMs === undefined) return;
  subagent.status = "running";
  subagent.startedAtMs = timestampMs(timestamp);
  delete subagent.endedAtMs;
  delete subagent.error;
  delete subagent.responsePreview;
  state.subagentEndTextsByTaskId.delete(agentId);
};

const appendOrMergeClaudeHistorySubagentPart = (
  history: AgentSessionHistoryMessage[],
  part: SubagentPart,
  timestamp: string,
): void => {
  for (const existingMessage of history) {
    const existingPart = existingMessage.parts.find(
      (candidate) =>
        candidate.kind === "subagent" &&
        (candidate.partId === part.partId ||
          (part.externalSessionId !== undefined &&
            candidate.externalSessionId === part.externalSessionId)),
    );
    if (existingPart?.kind !== "subagent") {
      continue;
    }
    existingMessage.parts = existingMessage.parts.map((candidate) => {
      if (candidate !== existingPart) {
        return candidate;
      }
      const metadata =
        existingPart.metadata || part.metadata
          ? { ...existingPart.metadata, ...part.metadata }
          : undefined;
      const mergedPart: SubagentPart = {
        ...existingPart,
        ...part,
        messageId: existingPart.messageId,
        partId: existingPart.partId,
        correlationKey: existingPart.correlationKey,
      };
      if (metadata) {
        mergedPart.metadata = metadata;
      }
      return mergedPart;
    });
    return;
  }
  const existingMessage = history.find((message) => message.messageId === part.messageId);
  if (existingMessage) {
    existingMessage.parts = [...existingMessage.parts, part];
    return;
  }
  history.push({
    messageId: part.messageId,
    role: "assistant",
    timestamp,
    text: "",
    parts: [part],
  });
};

export const appendClaudeHistorySubagentSystemMessage = ({
  entry,
  message,
  state,
  timestamp,
}: {
  entry: ClaudeHistoryMessage;
  message: Parameters<typeof handleClaudeSubagentSystemMessage>[0]["message"];
  state: ClaudeHistoryToolResultState;
  timestamp: string;
}): void => {
  const backgroundPart = projectClaudeBackgroundTaskEdge(state, message, timestamp);
  if (backgroundPart) replaceHistoryToolPart(state, backgroundPart);
  const events: AgentEvent[] = [];
  handleClaudeSubagentSystemMessage({
    emit: (event) => events.push(event),
    message,
    session: {
      activeBackgroundSubagentTaskIds: state.activeBackgroundSubagentTaskIds,
      backgroundToolTasksById: state.backgroundToolTasksById,
      externalSessionId: historySessionId(state, entry),
      hiddenSubagentTaskIds: state.hiddenSubagentTaskIds,
      retractedSubagentTaskIds: state.retractedSubagentTaskIds,
      retractedToolUseIds: state.retractedToolUseIds,
      subagentAgentIdsByToolUseId: state.subagentAgentIdsByToolUseId,
      subagentMessageIdsByTaskId: state.subagentMessageIdsByTaskId,
      subagentTaskIdsByToolUseId: state.subagentTaskIdsByToolUseId,
      toolInputsByCallId: state.toolInputsByCallId,
      toolMessageIdsByCallId: state.toolMessageIdsByCallId,
      toolNamesByCallId: state.toolNamesByCallId,
    },
    timestamp,
  });
  for (const event of events) {
    if (event.type === "assistant_part" && event.part.kind === "subagent") {
      appendOrMergeClaudeHistorySubagentPart(state.history, event.part, timestamp);
    }
  }
};

const projectAgentResult = ({
  completedMessageId,
  entry,
  input,
  result,
  state,
  timestamp,
}: {
  completedMessageId: string;
  entry: SessionMessage;
  input: ClaudeToolInput | undefined;
  result: ReturnType<typeof readHistoryToolResults>[number];
  state: ClaudeHistoryToolResultState;
  timestamp: string;
}): AgentStreamPart[] => {
  const events: AgentEvent[] = [];
  const projectionInput: Parameters<typeof emitClaudeAgentToolResultSubagentPart>[0] = {
    emit: (event) => events.push(event),
    isError: result.isError,
    resultRaw: result.raw,
    resultText: result.text,
    session: {
      externalSessionId: historySessionId(state, entry),
      retractedSubagentTaskIds: state.retractedSubagentTaskIds,
      retractedToolUseIds: state.retractedToolUseIds,
      subagentAgentIdsByToolUseId: state.subagentAgentIdsByToolUseId,
      subagentMessageIdsByTaskId: state.subagentMessageIdsByTaskId,
      subagentTaskIdsByToolUseId: state.subagentTaskIdsByToolUseId,
      toolInputsByCallId: state.toolInputsByCallId,
      toolMessageIdsByCallId: state.toolMessageIdsByCallId,
      toolNamesByCallId: state.toolNamesByCallId,
    },
    timestamp,
    toolUseId: result.toolUseId,
  };
  if (input) {
    projectionInput.input = input;
  }
  emitClaudeAgentToolResultSubagentPart(projectionInput);
  return events.flatMap((event) => {
    if (event.type !== "assistant_part" || event.part.kind !== "subagent") return [];
    const part = { ...event.part, messageId: completedMessageId };
    // History has no task_started entry. A background subagent starts when its launch call ends.
    if (part.status === "running" && part.executionMode === "background") {
      part.startedAtMs ??= timestampMs(timestamp);
    }
    return [part];
  });
};

const projectTaskStopResult = ({
  entry,
  result,
  state,
  timestamp,
}: {
  entry: SessionMessage;
  result: ReturnType<typeof readHistoryToolResults>[number];
  state: ClaudeHistoryToolResultState;
  timestamp: string;
}): void => {
  const events: AgentEvent[] = [];
  emitClaudeTaskStopSubagentPart({
    emit: (event) => events.push(event),
    resultRaw: result.raw,
    resultText: result.text,
    session: {
      activeBackgroundSubagentTaskIds: state.activeBackgroundSubagentTaskIds,
      externalSessionId: historySessionId(state, entry),
      retractedSubagentTaskIds: state.retractedSubagentTaskIds,
      retractedToolUseIds: state.retractedToolUseIds,
      subagentAgentIdsByToolUseId: state.subagentAgentIdsByToolUseId,
      subagentMessageIdsByTaskId: state.subagentMessageIdsByTaskId,
      subagentTaskIdsByToolUseId: state.subagentTaskIdsByToolUseId,
      toolInputsByCallId: state.toolInputsByCallId,
      toolMessageIdsByCallId: state.toolMessageIdsByCallId,
      toolNamesByCallId: state.toolNamesByCallId,
    },
    timestamp,
  });
  for (const event of events) {
    if (event.type === "assistant_part" && event.part.kind === "subagent") {
      appendOrMergeClaudeHistorySubagentPart(state.history, event.part, timestamp);
    }
  }
};

export const projectClaudeHistoryToolResults = ({
  entry,
  state,
  timestamp,
}: {
  entry: SessionMessage & Pick<ClaudeHistoryConversationMessage, "toolDenialKind">;
  state: ClaudeHistoryToolResultState;
  timestamp: string;
}): boolean => {
  const toolResults = readHistoryToolResults(entry);
  if (toolResults.length === 0) {
    return false;
  }
  for (const result of toolResults) {
    if (isClaudeToolUseRetracted(state, result.toolUseId)) {
      continue;
    }
    const existingMessage = state.assistantMessagesByToolCallId.get(result.toolUseId);
    const existingPart = existingMessage?.parts.find(
      (part): part is Extract<AgentStreamPart, { kind: "tool" }> =>
        part.kind === "tool" && part.callId === result.toolUseId,
    );
    const tool =
      state.toolNamesByCallId.get(result.toolUseId) ?? existingPart?.tool ?? result.toolName;
    if (!tool) {
      continue;
    }
    const input = state.toolInputsByCallId.get(result.toolUseId);
    rememberClaudeTodoToolResult({
      callId: result.toolUseId,
      input,
      isError: result.isError,
      raw: result.raw,
      state: state.todoProjectionState,
      tool,
    });
    const completedToolInput: Parameters<typeof projectClaudeCompletedToolResult>[0] = {
      callId: result.toolUseId,
      endedAtMs: timestampMs(timestamp),
      isError: result.isError,
      messageId: existingMessage?.messageId ?? entry.uuid ?? result.toolUseId,
      raw: result.raw,
      resultText: result.text,
      state: state.todosById,
      tool,
    };
    if (input) {
      completedToolInput.input = input;
    }
    if (existingPart?.metadata) {
      completedToolInput.metadata = existingPart.metadata;
    }
    if (existingPart?.preview) {
      completedToolInput.preview = existingPart.preview;
    }
    if (existingPart?.startedAtMs !== undefined) {
      completedToolInput.startedAtMs = existingPart.startedAtMs;
    }
    const { part: ordinaryCompletedPart } = projectClaudeCompletedToolResult(completedToolInput);
    // Only an error result can be a denial, so other results skip the parse.
    const denial = result.isError
      ? claudeHistoryToolDenial(readText(entry.toolDenialKind), result.text)
      : undefined;
    if (denial) ordinaryCompletedPart.denial = denial;
    const completedPart = projectClaudeBackgroundToolResult(
      state,
      result.toolUseId,
      result.raw,
      ordinaryCompletedPart,
      timestamp,
    );
    const subagentParts = isClaudeAgentToolName(tool)
      ? projectAgentResult({
          completedMessageId: completedPart.messageId,
          entry,
          input,
          result,
          state,
          timestamp,
        })
      : [];
    if (tool === "TaskStop") {
      projectTaskStopResult({ entry, result, state, timestamp });
    }
    if (tool === "SendMessage") {
      resumeHistorySubagent(state, entry, result, input, timestamp);
    }
    if (!existingMessage) {
      state.history.push({
        messageId: entry.uuid ?? result.toolUseId,
        role: "assistant",
        timestamp,
        text: "",
        parts: [completedPart, ...subagentParts],
      });
      continue;
    }
    const incomingSessionIds = new Set(
      subagentParts.flatMap((part) =>
        part.kind === "subagent" && part.externalSessionId ? [part.externalSessionId] : [],
      ),
    );
    const incomingPartIds = new Set(
      subagentParts.flatMap((part) => (part.kind === "subagent" ? [part.partId] : [])),
    );
    existingMessage.parts = [
      ...existingMessage.parts
        .map((part) =>
          part.kind === "tool" && part.callId === result.toolUseId ? completedPart : part,
        )
        .filter(
          (part) =>
            part.kind !== "subagent" ||
            ((!part.externalSessionId || !incomingSessionIds.has(part.externalSessionId)) &&
              !incomingPartIds.has(part.partId)),
        ),
      ...subagentParts,
    ];
  }
  return true;
};
