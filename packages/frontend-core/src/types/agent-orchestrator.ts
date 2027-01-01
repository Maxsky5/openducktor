import type {
  AgentComputerUse,
  AgentImageGenerationPart,
  AgentSessionAssociation,
  AgentSessionContextUsage,
  AgentSessionForkPoint,
  AgentSessionLiveLoadContextInput,
  AgentSessionLiveRef,
  AgentSessionWorkflowScope,
  AgentSessionUsageLimit,
  AgentToolData,
  AgentToolDenial,
  AgentToolPart,
  AgentUserMessageOrigin,
  FileContent,
  FileDiff,
  RunnerId,
  RuntimeKind,
  RuntimeProfileId,
  SessionHistoryFailure,
} from "@openducktor/contracts";
import type {
  AgentModelSelection,
  AgentPendingApprovalRequest,
  AgentPendingQuestionRequest,
  AgentSessionScope,
  AgentSubagentExecutionMode,
  AgentSubagentStatus,
  AgentUserMessageDisplayPart,
  AgentUserMessageState,
} from "@openducktor/core";

export type AgentImageGenerationMessageMeta = AgentImageGenerationPart & {
  sourceSession?: AgentSessionLiveRef;
};

export type AgentChatMessageMeta =
  | AgentImageGenerationMessageMeta
  | {
      kind: "reasoning";
      partId: string;
      completed: boolean;
    }
  | {
      kind: "tool";
      partId: string;
      callId: string;
      tool: string;
      toolType: import("@openducktor/core").AgentToolType;
      status: "pending" | "running" | "completed" | "error";
      inputStreaming?: boolean;
      preview?: string;
      title?: string;
      displayLabel?: string;
      input?: AgentToolData;
      output?: string;
      error?: string;
      resultContent?: import("@openducktor/contracts").AgentToolResultContent[];
      fileDiffs?: FileDiff[];
      fileContent?: FileContent[];
      computerUse?: AgentComputerUse;
      metadata?: AgentToolData;
      /** A policy denied the call without asking the user. */
      denial?: AgentToolDenial;
      startedAtMs?: number;
      endedAtMs?: number;
      /** The details that the host cut. `useToolPartDetails` reads the full part. */
      detailsOmitted?: AgentToolPart["detailsOmitted"];
      sourceSession?: AgentSessionIdentity & { runtimeProfileId?: RuntimeProfileId | undefined };
      observedStartedAtMs?: number;
      observedEndedAtMs?: number;
    }
  | {
      kind: "assistant";
      partId?: string;
      sourceMessageId?: string;
      /** The ID of the streamed message that this part replaced. It keeps naming its row. */
      streamedMessageId?: string;
      agentRole?: string;
      providerId?: string;
      modelId?: string;
      variant?: string;
      profileId?: string;
      isFinal?: boolean;
      forkPoint?: AgentSessionForkPoint;
      durationMs?: number;
      generationTokensPerSecond?: number;
      totalTokens?: number;
      contextWindow?: number;
      outputLimit?: number;
    }
  | {
      kind: "user";
      state: AgentUserMessageState;
      delegatedRun?: import("@openducktor/contracts").SubagentRun;
      /** Who sent a message that the user did not type. */
      origin?: AgentUserMessageOrigin;
      providerId?: string;
      modelId?: string;
      variant?: string;
      profileId?: string;
      parts?: AgentUserMessageDisplayPart[];
      /** The send of this client that made the message. */
      submissionId?: string;
      /** This client shows the message, and the host did not report it yet. */
      unconfirmed?: "message" | "command";
      /**
       * The host reply of an unconfirmed message was lost, and later the host refused it. The row
       * stays, so the user can still read and copy the text.
       */
      delivery?: "uncertain" | "refused";
    }
  | {
      kind: "step";
      partId: string;
      phase: "start" | "finish";
      reason?: string;
      cost?: number;
    }
  | {
      kind: "subagent";
      managed?: {
        subagentId: string;
        controls?: import("@openducktor/contracts").RunnerWorkspaceRef;
        run?: import("@openducktor/contracts").SubagentRun;
        child?: import("@openducktor/contracts").AgentChatRef;
      };
      partId: string;
      correlationKey: string;
      sourceMessageId?: string;
      status: AgentSubagentStatus;
      agent?: string;
      prompt?: string;
      description?: string;
      responsePreview?: string;
      error?: string;
      externalSessionId?: string;
      sourceSession?: AgentSessionIdentity & {
        runtimeProfileId?: RuntimeProfileId | undefined;
        sessionScope: AgentSessionScope | null;
      };
      executionMode?: AgentSubagentExecutionMode;
      metadata?: AgentToolData;
      startedAtMs?: number;
      endedAtMs?: number;
    }
  /** A runtime system message that the transcript folds under its title. */
  | { kind: "system"; title: string }
  /** `turn_warning` is a problem of a turn that finished, such as actions that did not run. */
  | {
      kind: "session_notice";
      tone: "warning";
      reason: "runtime_policy" | "turn_warning";
      title: string;
    }
  | {
      kind: "session_notice";
      tone: "cancelled";
      reason: "user_stopped" | "session_interrupted";
      title: string;
    }
  | {
      kind: "session_notice";
      tone: "error";
      reason: "session_error";
      title: string;
      unresolvedSubmissionId?: string;
      usageLimit?: AgentSessionUsageLimit;
    }
  | {
      kind: "session_notice";
      tone: "info";
      reason: "session_compacted";
      title: string;
      compactionStatus?: "running" | "completed";
      summary?: string;
    }
  | {
      kind: "session_notice";
      tone: "info";
      reason: "session_forked";
      title: string;
      parentExternalSessionId: string;
    }
  | {
      kind: "session_notice";
      tone: "info";
      reason: "runtime_handoff";
      title: string;
      direction: RuntimeHandoffDirection;
      contextNote: string | undefined;
    };

export type RuntimeHandoffDirection = {
  from: RuntimeKind;
  to: RuntimeKind;
  fromProfileId?: RuntimeProfileId | undefined;
  toProfileId?: RuntimeProfileId | undefined;
};

export type AgentChatMessage = {
  id: string;
  role: "user" | "assistant" | "system" | "thinking" | "tool";
  content: string;
  timestamp: string;
  sourceRuntimeKind?: AgentSessionIdentity["runtimeKind"];
  /** The timestamp is retained for ordering but hidden from the transcript clock label. */
  timestampIsApproximate?: true;
  meta?: AgentChatMessageMeta;
};

export type AgentMessageSendOptions = {
  /** `steer` sends the message to the running turn. The default queues it while the agent works. */
  mode?: import("@openducktor/contracts").AgentMessageSubmitMode;
  preserveTextWhitespace?: boolean;
  sessionScope?: AgentSessionScope;
  /** Checks the recipient before transport. */
  assertCanSubmit?: (session: AgentSessionState) => void;
  /**
   * Prepares the parts to deliver, such as uploaded files, after the chat shows the given parts.
   * Null cancels the send.
   */
  prepareParts?: () => Promise<import("@openducktor/core").AgentUserMessagePart[] | null>;
};

/** `queued` means that the host keeps the message until the running turn ends. */
export type AgentMessageSendReceipt =
  | {
      outcome: "acknowledged";
      recipient: AgentSessionIdentity;
      submissionId: string;
      postAcceptanceFailure: string | null;
    }
  | {
      outcome: "accepted";
      recipient: AgentSessionIdentity;
      acceptedMessage: import("@openducktor/core").AcceptedAgentInput;
      postAcceptanceFailure: string | null;
    }
  | {
      outcome: "queued";
      recipient: AgentSessionIdentity;
    }
  | {
      outcome: "uncertain";
      recipient: AgentSessionIdentity;
      submissionId: string;
    };
export type SessionMessagesState = {
  readonly externalSessionId: string;
  readonly items: readonly AgentChatMessage[];
  readonly version: number;
};

export type AgentPendingInputSource = {
  kind: "subagent";
  parentExternalSessionId: string;
  childExternalSessionId: string;
};

type AgentPendingInputRouting = {
  source?: AgentPendingInputSource;
  responseSession?: AgentSessionRuntimeTarget;
};

export type AgentApprovalRequest = AgentPendingApprovalRequest & AgentPendingInputRouting;

export type AgentQuestionRequest = AgentPendingQuestionRequest & AgentPendingInputRouting;

export type { AgentSessionContextUsage };

/**
 * `unverified`: the transcript was current when live coverage ended. The next live snapshot makes
 * it `loaded` again, or `stale` when the session can have new messages. `stale`: the transcript
 * misses messages, so it needs a new history read.
 */
type AgentSessionHistoryLoadState =
  | "not_requested"
  | "loading"
  | "loaded"
  | "unverified"
  | "stale"
  | "refreshing"
  | "failed";
type AgentSessionRuntimeAvailability = "runtime" | "missing";

/** Pagination state of a session transcript loaded page by page from the host. */
export type SessionHistoryPaginationState = {
  hasEarlier: boolean;
  nextBeforeMessageId: string | null;
  loadingEarlier: boolean;
  earlierError: string | null;
};

export type AgentSessionState = {
  /** The runner that runs the session. */
  runnerId: RunnerId;
  /** The workspace chat ID stays the same when its runner changes. */
  workspaceSessionId?: string;
  sideChatId?: string;
  delegated?: true;
  externalSessionId: string;
  title?: string;
  sessionAssociation: AgentSessionAssociation;
  runtimeKind: RuntimeKind;
  runtimeProfileId?: RuntimeProfileId | undefined;
  status: "starting" | "running" | "idle" | "error" | "stopped";
  runtimeStatusMessage: string | null;
  /** Native foreground activity, separate from background work and delivery. */
  foregroundTurnActive?: boolean | undefined;
  runningTurnModel?: AgentModelSelection | null | undefined;
  statusUnavailableReason?: string | null | undefined;
  /** The native goal that the runtime reports. Live only; OpenDucktor stores no goal. */
  goal?: import("@openducktor/contracts").AgentSessionGoal | undefined;
  /** The Allow state of denied calls that the user can allow. Live only, from the snapshot. */
  deniedActions?: readonly import("@openducktor/contracts").AgentSessionDeniedAction[] | undefined;
  /** Non-blocking notices when saved MCP overrides could not apply on resume or fork. Live only. */
  mcpNotices?: readonly import("@openducktor/contracts").SessionMcpNotice[] | undefined;
  /** The predicted next prompt after the last completed turn. Live only, from the snapshot. */
  composerPrediction?: import("@openducktor/contracts").AgentSessionComposerPrediction | undefined;
  /** The running background tasks of this session tree, oldest first. Live only. */
  backgroundTasks?: import("@openducktor/contracts").AgentSessionLiveSnapshot["backgroundTasks"];
  /** A background task ended, but its result has not reached the agent yet. Live only. */
  backgroundResultPending?: true | undefined;
  startedAt: string;
  workingDirectory: string;
  /** Live-only parent link used to project descendant pending input to active ancestors. */
  liveParentExternalSessionId?: string | undefined;
  livePresence: "unobserved" | "present" | "absent";
  /** Transient terminal-event cutoff for late image history; never persisted. */
  imageGenerationEnd?: {
    timestamp: string;
    reason: "interrupted" | "turn_ended" | "runtime_failure";
  };
  imageGenerationTurnStarts?: ReadonlySet<string>;
  imageGenerationFailureTimestamp?: string;
  imageGenerationTurnEnds?: ReadonlyMap<string, "interrupted" | "turn_ended" | "runtime_failure">;
  /** Host execution identity. Terminal activity applies only to this episode. */
  executionEpisodeId?: string | undefined;
  /**
   * The episode before the turn of the latest message to an idle session. While the session stays
   * in it, the host did not report that turn yet.
   */
  awaitedTurnAfterEpisodeId?: string | undefined;
  historyLoadState: AgentSessionHistoryLoadState;
  historyLoadFailure?: SessionHistoryFailure | null;
  historyPagination?: SessionHistoryPaginationState | undefined;
  messages: SessionMessagesState;
  contextUsage?: AgentSessionContextUsage | null;
  pendingApprovals: AgentApprovalRequest[];
  pendingQuestions: AgentQuestionRequest[];
  selectedModel: AgentModelSelection | null;
  /** Stored per-session MCP server overrides, used only to prefill fork dialogs. */
  mcpServerOverrides?: import("@openducktor/contracts").SessionMcpServerOverrides | undefined;
  /**
   * True while model changes of the session save in order. The session shows the newest change, so
   * a saved record of an earlier change does not replace it.
   */
  modelUpdatePending?: boolean | undefined;
  runtimeAvailability?: AgentSessionRuntimeAvailability;
  pendingUserMessageStartedAt?: number | undefined;
  pendingSubmissionId?: string | undefined;
  hostOperations?: import("@openducktor/contracts").SessionOperationObservation[] | undefined;
  /** The host-planned resume of the latest usage-limit stop. */
  usageLimitAutoResume?: import("@openducktor/contracts").UsageLimitAutoResume | undefined;
  stopRequestedAt?: string | null;
};

export type WorkflowAgentSessionState = AgentSessionState & {
  sessionAssociation: AgentSessionWorkflowScope;
};

export type AgentSessionIdentity = Pick<
  AgentSessionState,
  "runnerId" | "externalSessionId" | "runtimeKind" | "workingDirectory"
>;

export type AgentSessionRuntimeTarget = AgentSessionIdentity &
  Pick<AgentSessionState, "sessionAssociation">;

export type AgentSessionContextLoadTarget = Omit<AgentSessionLiveLoadContextInput, "workspaceId">;
