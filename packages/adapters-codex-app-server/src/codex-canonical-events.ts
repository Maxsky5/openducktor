import type {
  AgentSessionForkPoint,
  AgentSessionUsageLimit,
  AgentTurnOutcome,
} from "@openducktor/contracts";
import type {
  AgentModelSelection,
  AgentPendingQuestionRequest,
  AgentSessionTodoItem,
  AgentStreamPart,
  AgentUserMessageDisplayPart,
} from "@openducktor/core";
import type { CodexSubagentProfile } from "./codex-subagent-profile";
import type { NormalizedCodexToolInvocation } from "./codex-tool-normalizer";

type CodexCanonicalSource = "live" | "thread_read";

// Live events use the emitting thread as owner; forked thread/read items are pre-owned at the fork boundary.
type CodexCanonicalEventBase = {
  source: CodexCanonicalSource;
  mapper: string;
  threadId: string;
  turnId?: string;
  timestamp?: string;
};

export type CodexCanonicalToolEvent = CodexCanonicalEventBase & {
  kind: "tool";
  invocation: NormalizedCodexToolInvocation;
  resolvedQuestionRequestIds?: string[];
};

export type CodexCanonicalStreamPartEvent = CodexCanonicalEventBase & {
  kind: "stream_part";
  part: AgentStreamPart;
};

export type CodexCanonicalUserMessageEvent = CodexCanonicalEventBase & {
  kind: "user_message";
  messageId: string;
  message: string;
  displayParts: AgentUserMessageDisplayPart[];
  state: "read";
  model?: AgentModelSelection;
  resolvedQuestionRequestIds?: string[];
};

export type CodexCanonicalAssistantMessageEvent = CodexCanonicalEventBase & {
  kind: "assistant_message";
  messageId: string;
  message: string;
  forkPoint?: AgentSessionForkPoint;
  model?: AgentModelSelection;
  totalTokens?: number;
  contextWindow?: number;
  questionRequest?: AgentPendingQuestionRequest;
};

export type CodexCanonicalAssistantDeltaEvent = CodexCanonicalEventBase & {
  kind: "assistant_delta";
  messageId?: string;
  channel: "text" | "reasoning";
  delta: string;
};

export type CodexCanonicalSessionErrorEvent = CodexCanonicalEventBase & {
  kind: "session_error";
  message: string;
};

/** A turn that failed on the usage limit of the account. `messageId` is the turn ID. */
export type CodexCanonicalTurnErrorEvent = CodexCanonicalEventBase & {
  kind: "turn_error";
  messageId: string;
  message: string;
  usageLimit: AgentSessionUsageLimit;
};

export type CodexCanonicalSessionIdleEvent = CodexCanonicalEventBase & {
  kind: "session_idle";
  turnOutcome: AgentTurnOutcome;
};

export type CodexCanonicalSessionCompactionStartedEvent = CodexCanonicalEventBase & {
  kind: "session_compaction_started";
  messageId?: string;
  message: string;
};

export type CodexCanonicalSessionCompactedEvent = CodexCanonicalEventBase & {
  kind: "session_compacted";
  messageId?: string;
  message: string;
};

export type CodexCanonicalTodoUpdateEvent = CodexCanonicalEventBase & {
  kind: "todo_update";
  todos: AgentSessionTodoItem[];
};

export type CodexCanonicalEvent =
  | CodexCanonicalToolEvent
  | CodexCanonicalStreamPartEvent
  | CodexCanonicalUserMessageEvent
  | CodexCanonicalAssistantMessageEvent
  | CodexCanonicalAssistantDeltaEvent
  | CodexCanonicalSessionErrorEvent
  | CodexCanonicalTurnErrorEvent
  | CodexCanonicalSessionIdleEvent
  | CodexCanonicalSessionCompactionStartedEvent
  | CodexCanonicalSessionCompactedEvent
  | CodexCanonicalTodoUpdateEvent;

export type CodexMappingContext = {
  source: CodexCanonicalSource;
  runtimeId?: string;
  threadId: string;
  turnId?: string;
  timestamp?: string;
  subagentProfile?: CodexSubagentProfile;
  /** The usage limit of a turn that failed on it, from the latest account usage snapshot. */
  usageLimit?: AgentSessionUsageLimit;
};

export type CodexMappingResult = {
  events: CodexCanonicalEvent[];
  handled: boolean;
};

export const emptyCodexMappingResult = (): CodexMappingResult => ({
  events: [],
  handled: false,
});
