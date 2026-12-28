import type {
  AgentToolName,
  AgentGeneratedImageDescribeInput,
  AgentGeneratedImageDescribeResult,
  AgentGeneratedImageReadInput,
  AgentGeneratedImageReadResult,
  AgentGeneratedImageBatch,
  AgentGeneratedImageBatchResult,
  AgentGeneratedImageBatchInput,
  AgentSessionControlForkInput,
  AgentSessionForkPoint,
  AgentSessionResumeIntent,
  AgentMessageQueueManageInput,
  AgentMessageQueueManageResult,
  AgentSessionUsageLimitAutoResumeCancelInput,
  AgentMessageSubmitInput,
  AgentMessageSubmitResult,
  AgentSessionControlStartInput,
  AgentSessionControlSummary,
  AgentSessionModelSettings,
  AgentSessionScope,
  AgentSessionWorkflowScope,
  RuntimeSessionAssociation,
  RuntimeSessionScope,
  AgentUserMessageDelivery,
  AgentSessionHistoryMessage as ContractsAgentSessionHistoryMessage,
  FileDiff,
  FileStatus,
  RuntimeApprovalReplyOutcome,
  RuntimeDescriptor,
  SessionLiveMcpServersResponse,
  SessionMcpNotice,
} from "@openducktor/contracts";
import type {
  AgentEvent,
  AgentFileSearchResult,
  AgentModelCatalog,
  AgentModelSelection,
  AgentPendingApprovalRequest,
  AgentPendingQuestionRequest,
  AgentRole,
  AgentSessionActivity,
  AgentSessionLiveEnvelope,
  AgentSessionLiveListInput,
  AgentSessionLiveLoadContextInput,
  AgentSessionLiveLoadContextResult,
  AgentSessionLiveReadInput,
  AgentSessionLiveReadResult,
  AgentSessionLiveRefreshInput,
  AgentSessionLiveReplyApprovalInput,
  AgentSessionLiveReplyQuestionInput,
  AgentSessionLiveSnapshot,
  AgentSessionTodoItem,
  AgentSkillCatalog,
  AgentSlashCommandCatalog,
  AgentSubagentCatalog,
  AgentUserMessagePart,
  ExternalSessionId,
  RepoRuntimeRef,
  RuntimeHistoryAnchor,
  RuntimeKind,
  RuntimePendingInputRequestId,
  RuntimeWorkingDirectoryRef,
  SessionRef,
} from "../types/agent-orchestrator";

export type {
  AgentSessionAssociation,
  AgentSessionRepositoryScope,
  AgentSessionScope,
  AgentSessionUnboundAssociation,
  AgentSessionWorkflowScope,
  RuntimeSessionAssociation,
  RuntimeSessionRepositoryScope,
  RuntimeSessionScope,
} from "@openducktor/contracts";

/**
 * A host input with the session scope that the host gives a runtime. The host makes this scope
 * from the saved session record, never from a client scope.
 */
export type WithRuntimeSessionScope<
  Input extends { sessionScope?: AgentSessionScope | undefined },
> = Input extends unknown
  ? Omit<Input, "sessionScope"> &
      (undefined extends Input["sessionScope"]
        ? { sessionScope?: RuntimeSessionScope | undefined }
        : { sessionScope: RuntimeSessionScope })
  : never;

export type AgentSessionRef = SessionRef & { sessionScope?: RuntimeSessionScope | undefined };
export type WorkflowSessionRef = SessionRef & { sessionScope: AgentSessionWorkflowScope };
export type {
  AgentSessionRuntimePolicy,
  AgentRuntimePolicyBinding,
  PolicyBoundSessionRef,
  AgentSessionHistorySystemPromptContext,
} from "@openducktor/contracts";
import type {
  AgentSessionRuntimePolicy,
  AgentRuntimePolicyBinding,
  PolicyBoundSessionRef,
} from "@openducktor/contracts";

/** The tools and workspace access of a workflow role. The task workflow of the session task defines them. */
export type WorkflowRolePolicy = {
  readonly tools: readonly AgentToolName[];
  readonly readOnly: boolean;
};
/**
 * The live workflow session whose role policy to read. `externalSessionId` is null while a start
 * or fork has no runtime identity yet.
 */
export type WorkflowRolePolicyScope = Pick<
  AgentSessionWorkflowScope,
  "workspaceId" | "taskId" | "role"
> & {
  readonly externalSessionId: string | null;
  readonly subagent?: import("@openducktor/contracts").SubagentActivation | undefined;
};
/** Reads the role policy that a live session keeps from its start. */
export type WorkflowRolePolicyResolver = (scope: WorkflowRolePolicyScope) => WorkflowRolePolicy;

export const workflowAgentSessionScope = (
  workspaceId: string,
  taskId: string,
  role: AgentRole,
): AgentSessionWorkflowScope => ({ kind: "workflow", workspaceId, taskId, role });

export function assertAgentRuntimePolicyBinding(
  input: { runtimeKind: RuntimeKind; runtimePolicy: AgentSessionRuntimePolicy },
  action: string,
): asserts input is AgentRuntimePolicyBinding {
  if (!input.runtimePolicy) {
    throw new Error(`Cannot ${action} without resolved runtime policy.`);
  }
  if (input.runtimeKind !== input.runtimePolicy.kind) {
    throw new Error(
      `Cannot ${action} with runtime '${input.runtimeKind}' and '${input.runtimePolicy.kind}' runtime policy.`,
    );
  }
}

export const toAgentRuntimePolicyBinding = (input: {
  runtimeKind: RuntimeKind;
  runtimePolicy: AgentSessionRuntimePolicy;
}): AgentRuntimePolicyBinding => {
  assertAgentRuntimePolicyBinding(input, "bind runtime policy");
  return input;
};

export type AgentWorkStartGuard = { assertCurrent(): void };
export type AgentWorkStartOptions = {
  workStartGuard?: AgentWorkStartGuard | undefined;
  onWorkIssued?: (() => void) | undefined;
  onWorkAccepted?: (() => void) | undefined;
};
export const assertAgentWorkStartCurrent = (
  input: AgentWorkStartOptions & { workspaceId: string },
) => input.workStartGuard?.assertCurrent();
export const markAgentWorkIssued = (input: AgentWorkStartOptions & { workspaceId: string }) =>
  input.onWorkIssued?.();
export const markAgentWorkAccepted = (input: AgentWorkStartOptions & { workspaceId: string }) =>
  input.onWorkAccepted?.();

type AgentSessionMcpNativeValue =
  | string
  | number
  | bigint
  | boolean
  | null
  | Date
  | readonly AgentSessionMcpNativeValue[]
  | { readonly [key: string]: AgentSessionMcpNativeValue };

export type AgentSessionMcpDefinition = { readonly [key: string]: AgentSessionMcpNativeValue };

export type AgentSessionMcpOverride = {
  readonly name: string;
  readonly enabled: boolean;
  readonly definition: AgentSessionMcpDefinition | null;
};

export type AgentSessionMcpLaunchPlan = {
  readonly overrides: ReadonlyArray<AgentSessionMcpOverride>;
  readonly onRuntimeFailure: "fail" | "notice";
};

/** A policy-bound session ref with the session scope that the host gives a runtime. */
export type RuntimePolicyBoundSessionRef = WithRuntimeSessionScope<PolicyBoundSessionRef>;

type PolicyBoundSessionControlRef = RuntimePolicyBoundSessionRef &
  AgentWorkStartOptions & {
    sessionScope: RuntimeSessionScope;
    mcpPlan?: AgentSessionMcpLaunchPlan | undefined;
  };

export type StartAgentSessionInput = RuntimeWorkingDirectoryRef &
  AgentRuntimePolicyBinding &
  AgentWorkStartOptions & {
    sessionScope: RuntimeSessionScope;
    systemPrompt: string;
    model?: AgentModelSelection;
    mcpPlan?: AgentSessionMcpLaunchPlan | undefined;
  };

export type ResumeAgentSessionInput = PolicyBoundSessionControlRef;

export type ContinueInterruptedAgentTurnInput = PolicyBoundSessionControlRef;

export type ForkAgentSessionInput = StartAgentSessionInput & {
  /** A snapshot must include this accepted input. Antigravity instead targets this completed turn end. */
  activeForkMessageId?: string;
  parentExternalSessionId: ExternalSessionId;
  sourceWorkingDirectory?: string;
  forkPoint?: AgentSessionForkPoint;
  runtimeHistoryAnchor?: RuntimeHistoryAnchor;
};

export type SendAgentUserMessageInput = SessionRef &
  AgentRuntimePolicyBinding &
  AgentWorkStartOptions & {
    sessionScope: RuntimeSessionScope;
    systemPrompt?: string;
    parts: AgentUserMessagePart[];
    /**
     * The host steers only parts that `steeringPartsBlockedReason` allows, so adapters do not check
     * them again.
     */
    delivery: AgentUserMessageDelivery;
    /** A server-generated notice must never expand user commands or references. */
    notice?: true;
    resolvedQuestionRequestIds?: string[];
    /** The adapter copies it to the accepted user message, so readers can correlate both. */
    submissionId?: string;
    handoff?: import("@openducktor/contracts").NativeHandoffInput | undefined;
  };

/** A user message that the runtime admitted, so it is never `pending`. */
export type AcceptedAgentUserMessage = Extract<AgentEvent, { type: "user_message" }> & {
  state: "queued" | "read";
};
export type AcceptedAgentInput =
  | AcceptedAgentUserMessage
  | Extract<import("@openducktor/contracts").AcceptedAgentInput, { type: "command_accepted" }>;

export type UpdateAgentSessionModelInput = SessionRef &
  AgentWorkStartOptions & {
    model: AgentSessionModelSettings | null;
  };

export type UpdateControlledAgentSessionModelInput = SessionRef &
  AgentWorkStartOptions & {
    sessionScope: RuntimeSessionScope;
    model: AgentSessionModelSettings | null;
    /** The current role prompt. The host sets it, for a runtime that attaches a cold session. */
    systemPrompt?: string | undefined;
  };

export type LoadAgentSessionHistoryInput =
  import("@openducktor/contracts").AgentRuntimeLoadSessionHistoryInput & {
    contextDetail?: "summary" | undefined;
    /**
     * The caller reads only this tool part. A runtime that can find it alone can return only its
     * message. Each other runtime returns the full history.
     */
    toolPart?: { partId: string; callId: string } | undefined;
  };

export type LoadAgentSessionHistoryPageInput =
  import("@openducktor/contracts").AgentRuntimeLoadSessionHistoryPageInput;

export type AgentSessionHistoryPage = import("@openducktor/contracts").AgentSessionHistoryPage;

export type LoadAgentSessionToolPartInput =
  import("@openducktor/contracts").AgentRuntimeLoadSessionToolPartInput;

export type LoadAgentSessionTodosInput = RuntimePolicyBoundSessionRef;

export type LoadAgentRuntimeCatalogInput =
  import("@openducktor/contracts").AgentRuntimeLoadCatalogInput & {
    /**
     * Receives the catalog without the prompts of MCP servers that still connect, when the runtime
     * has it before the complete catalog. The read still returns the complete catalog.
     */
    readonly onPartialCatalog?: ((read: AgentRuntimeCatalogRead) => void) | undefined;
    /** Apply delegated checkout restrictions before starting a catalog process. */
    readonly forSubagent?: true | undefined;
    /**
     * The caller reads only `models`. The adapter can leave out the other surfaces and the work
     * that only they need. It does not change `models`.
     */
    readonly modelsOnly?: true | undefined;
  };

export type AgentRuntimeCatalogSurfaceRead<Catalog> =
  | { status: "available"; catalog: Catalog }
  | { status: "failed"; cause: unknown };

export type AgentRuntimeCatalogRead = {
  runtime?: RuntimeDescriptor;
  models?: AgentRuntimeCatalogSurfaceRead<AgentModelCatalog>;
  slashCommands?: AgentRuntimeCatalogSurfaceRead<AgentSlashCommandCatalog>;
  skills?: AgentRuntimeCatalogSurfaceRead<AgentSkillCatalog>;
  subagents?: AgentRuntimeCatalogSurfaceRead<AgentSubagentCatalog>;
};

export type SearchAgentFilesInput = import("@openducktor/contracts").AgentRuntimeSearchFilesInput;

export type ListSessionRuntimeSnapshotsInput = RepoRuntimeRef & {
  directories?: string[];
};

export type ReadSessionRuntimeSnapshotInput = SessionRef;

export type LoadAgentSessionDiffInput =
  import("@openducktor/contracts").AgentRuntimeLoadSessionDiffInput;

export type LoadAgentFileStatusInput = RuntimeWorkingDirectoryRef;

export const AGENT_SESSION_SYSTEM_PROMPT_PREFIX = "System prompt:\n\n";
export const AGENT_SESSION_SYSTEM_PROMPT_ID_PREFIX = "history:system-prompt:";

/** True when a session history message is the synthetic leading system prompt. */
export const isSystemPromptHistoryMessage = (message: AgentSessionHistoryMessage): boolean =>
  message.role === "system" &&
  message.notice === undefined &&
  (message.messageId.startsWith(AGENT_SESSION_SYSTEM_PROMPT_ID_PREFIX) ||
    message.text.startsWith(AGENT_SESSION_SYSTEM_PROMPT_PREFIX));

export type AgentSessionHistoryMessage = ContractsAgentSessionHistoryMessage;

export type AgentSessionRuntimeSnapshot =
  | {
      availability: "runtime";
      classification: AgentSessionActivity;
      foregroundTurnActive?: boolean;
      ref: SessionRef;
      parentExternalSessionId?: ExternalSessionId;
      title: string;
      startedAt: string;
      pendingApprovals: AgentPendingApprovalRequest[];
      pendingQuestions: AgentPendingQuestionRequest[];
    }
  | {
      availability: "missing";
      classification: "missing";
      ref: SessionRef;
      pendingApprovals: [];
      pendingQuestions: [];
    };

export type ReplyApprovalInput = RuntimePolicyBoundSessionRef & {
  requestId: RuntimePendingInputRequestId;
  outcome: RuntimeApprovalReplyOutcome;
  message?: string;
};

export type ReplyQuestionInput = RuntimePolicyBoundSessionRef & {
  requestId: RuntimePendingInputRequestId;
  answers: string[][];
};

export type EventUnsubscribe = () => void;

export type AgentSessionSummary = {
  model?: AgentModelSelection;
  externalSessionId: ExternalSessionId;
  runtimeKind: RuntimeKind;
  workingDirectory: string;
  title?: string;
  sessionAssociation: RuntimeSessionAssociation;
  startedAt: string;
  status: "starting" | "running" | "idle" | "error" | "stopped";
  firstTurnCompleted?: boolean;
  mcpNotices?: ReadonlyArray<SessionMcpNotice> | undefined;
};

/**
 * The result of a runtime session title update.
 * `not_attached` means the runtime holds no session with that id, so there is nothing to rename.
 */
export type AgentSessionTitleUpdateResult =
  | { readonly status: "renamed"; readonly summary: AgentSessionSummary }
  | { readonly status: "not_attached" };

interface AgentRuntimeDefinitionsPort {
  listRuntimeDefinitions(): RuntimeDescriptor[];
}

export interface AgentCatalogPort {
  loadRuntimeCatalog(input: LoadAgentRuntimeCatalogInput): Promise<AgentRuntimeCatalogRead>;
  searchFiles(input: SearchAgentFilesInput): Promise<AgentFileSearchResult[]>;
}

/** Host-owned, runtime-neutral live session projection. */
export interface AgentSessionLivePort {
  listLiveSessions(input: AgentSessionLiveListInput): Promise<AgentSessionLiveSnapshot[]>;
  readLiveSession(input: AgentSessionLiveReadInput): Promise<AgentSessionLiveReadResult>;
  observeLiveSessions(
    input: AgentSessionLiveRefreshInput,
    listener: (envelope: AgentSessionLiveEnvelope) => void,
  ): Promise<EventUnsubscribe>;
  loadLiveSessionContext(
    input: AgentSessionLiveLoadContextInput,
  ): Promise<AgentSessionLiveLoadContextResult>;
  replyLiveSessionApproval(input: AgentSessionLiveReplyApprovalInput): Promise<void>;
  replyLiveSessionQuestion(input: AgentSessionLiveReplyQuestionInput): Promise<void>;
}

/** Runtime-neutral session controls owned by the host application boundary. */
interface AgentSessionControlPort {
  startSession(input: AgentSessionControlStartInput): Promise<AgentSessionControlSummary>;
  resumeSession(input: AgentSessionResumeIntent): Promise<AgentSessionControlSummary>;
  continueInterruptedTurn(
    input: Omit<AgentSessionResumeIntent, "resumeMode">,
  ): Promise<AgentSessionControlSummary>;
  releaseSession(input: SessionRef): Promise<void>;
  forkSession(input: AgentSessionControlForkInput): Promise<AgentSessionControlSummary>;
  updateSessionModel(input: UpdateControlledAgentSessionModelInput): Promise<void>;
  /** Sends a message now, or adds it to the session queue while the agent works. */
  submitUserMessage(input: AgentMessageSubmitInput): Promise<AgentMessageSubmitResult>;
  manageMessageQueue(input: AgentMessageQueueManageInput): Promise<AgentMessageQueueManageResult>;
  stopSession(input: SessionRef): Promise<void>;
  /** Cancels the auto-resume of one usage-limit stop. */
  cancelUsageLimitAutoResume(input: AgentSessionUsageLimitAutoResumeCancelInput): Promise<void>;
}

/** Policy-bound runtime-library controls. Host adapters are the only shared-path callers. */
export interface AgentRuntimeSessionControlPort {
  startSession(input: StartAgentSessionInput): Promise<AgentSessionSummary>;
  resumeSession(input: ResumeAgentSessionInput): Promise<AgentSessionSummary>;
  continueInterruptedTurn(input: ContinueInterruptedAgentTurnInput): Promise<AgentSessionSummary>;
  releaseSession(input: SessionRef): Promise<void>;
  forkSession(input: ForkAgentSessionInput): Promise<AgentSessionSummary>;
  updateSessionModel(input: UpdateAgentSessionModelInput): Promise<void>;
  sendUserMessage(input: SendAgentUserMessageInput): Promise<AcceptedAgentInput>;
  stopSession(input: SessionRef): Promise<void>;
}

/** Pure runtime history and transcript-adjacent reads. */
export interface AgentSessionHistoryPort {
  loadSessionHistory(input: LoadAgentSessionHistoryInput): Promise<AgentSessionHistoryMessage[]>;
  loadSessionTodos(input: LoadAgentSessionTodosInput): Promise<AgentSessionTodoItem[]>;
}

export interface AgentSessionMcpStatusPort {
  loadSessionMcpServers(input: SessionRef): Promise<SessionLiveMcpServersResponse>;
}

/** Reads the full details of one tool part after a history read with `toolDetails: "on_demand"`. */
interface AgentSessionToolPartReadPort {
  loadSessionToolPart(
    input: LoadAgentSessionToolPartInput,
  ): Promise<import("@openducktor/contracts").AgentToolPart>;
  /** Reads a tail-first byte-budgeted page of session history. */
  loadSessionHistoryPage(input: LoadAgentSessionHistoryPageInput): Promise<AgentSessionHistoryPage>;
  /** Reads only the messages of a session history that hold subagent parts or runs. */
  loadSessionSubagentHistory(
    input: LoadAgentSessionHistoryInput,
  ): Promise<AgentSessionHistoryMessage[]>;
}

/** Runtime-library session controls and pure history reads. Live state uses AgentSessionLivePort. */
export interface AgentSessionPort extends AgentRuntimeSessionControlPort, AgentSessionHistoryPort {}

export interface AgentWorkspaceInspectionPort {
  loadSessionDiff(input: LoadAgentSessionDiffInput): Promise<FileDiff[]>;
  loadFileStatus(input: LoadAgentFileStatusInput): Promise<FileStatus[]>;
}

export interface AgentGeneratedImageReadPort {
  describeGeneratedImages(
    input: AgentGeneratedImageDescribeInput,
  ): Promise<AgentGeneratedImageDescribeResult>;
  readGeneratedImage(input: AgentGeneratedImageReadInput): Promise<AgentGeneratedImageReadResult>;
  beginGeneratedImageBatch(
    input: AgentGeneratedImageBatchInput,
  ): Promise<AgentGeneratedImageBatchResult>;
  releaseGeneratedImageBatch(input: AgentGeneratedImageBatch): Promise<void>;
}

export type AgentGeneratedImageSource =
  | { representation: "saved_file"; path: string; revision: string }
  | { representation: "inline"; base64: string };

export type AgentEnginePort = AgentGeneratedImageReadPort &
  AgentRuntimeDefinitionsPort &
  AgentCatalogPort &
  AgentSessionControlPort &
  AgentSessionHistoryPort &
  AgentSessionToolPartReadPort &
  AgentWorkspaceInspectionPort;
