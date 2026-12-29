import type {
  AgentSessionUserMessagePart,
  AgentTranscriptStreamPart,
  RepoRuntimeRef,
  SubagentDescriptor,
} from "@openducktor/contracts";

export type {
  AgentModelAttachmentSupport,
  AgentModelCatalog,
  AgentModelDescriptor,
  AgentRuntimeCatalog,
  AgentRuntimeCatalogSurface,
  AgentSessionActivity,
  AgentSessionLiveRef as SessionRef,
  AgentSessionStartMode,
  AgentSessionUserMessagePart as AgentUserMessagePart,
  AgentToolName,
  AgentTranscriptModelSelection as AgentModelSelection,
  AgentTranscriptPendingApprovalRequest as AgentPendingApprovalRequest,
  AgentTranscriptPendingQuestionRequest as AgentPendingQuestionRequest,
  AgentTranscriptSessionTodoItem as AgentSessionTodoItem,
  AgentTranscriptStreamPart as AgentStreamPart,
  AgentTranscriptUserMessageDisplayPart as AgentUserMessageDisplayPart,
  RepoRuntimeRef,
  RuntimeKind,
  RuntimeSubagentExecutionMode as AgentSubagentExecutionMode,
  SkillCatalog as AgentSkillCatalog,
  SkillDescriptor as AgentSkillReference,
  SlashCommandCatalog as AgentSlashCommandCatalog,
  SlashCommandDescriptor as AgentSlashCommand,
  SubagentCatalog as AgentSubagentCatalog,
  SubagentDescriptor as AgentSubagentReference,
} from "@openducktor/contracts";

/** A role of the task workflow. */
export type AgentRole = string;

export type AgentSubagentStatus = "pending" | "running" | "completed" | "cancelled" | "error";
export type ExternalSessionId = string;
export type RuntimeHistoryAnchor = string;
export type RuntimePendingInputRequestId = string;
export type RuntimeWorkingDirectoryRef = RepoRuntimeRef & {
  workingDirectory: string;
};

export type AgentFileReference = Extract<
  AgentSessionUserMessagePart,
  { kind: "file_reference" }
>["file"];
export type AgentFileSearchResultKind = AgentFileReference["kind"];

export type AgentFileSearchResult = AgentFileReference;

export type AgentAttachmentReference = Extract<
  AgentSessionUserMessagePart,
  { kind: "attachment" }
>["attachment"];
export type AgentAttachmentKind = AgentAttachmentReference["kind"];

export type AgentUserMessageSourceText = {
  value: string;
  start: number;
  end: number;
};

export type AgentUserMessagePromptFileReference = {
  file: AgentFileReference;
  sourceText: AgentUserMessageSourceText;
};

export type AgentUserMessagePromptSubagentReference = {
  subagent: SubagentDescriptor;
  sourceText: AgentUserMessageSourceText;
};

/** See `agentUserMessageStateSchema`: no reader treats a `pending` message as accepted. */
export type { AgentUserMessageState } from "@openducktor/contracts";

export type AgentApprovalMutation = "mutating" | "read_only" | "unknown";

export type AgentToolType = Extract<AgentTranscriptStreamPart, { kind: "tool" }>["toolType"];

/**
 * Runtime adapters may emit this contract before a session ref is attached.
 * Host publication upgrades it to AgentSessionTranscriptEvent, where the ref is required.
 */
export type { AgentRuntimeEvent as AgentEvent } from "@openducktor/contracts";
