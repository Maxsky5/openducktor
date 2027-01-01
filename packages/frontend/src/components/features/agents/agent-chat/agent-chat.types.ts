import type { ComposerPredictionModel } from "@openducktor/frontend-core/sessions/composer/composer-prediction";
import type { AgentSessionGoalRowModel } from "@openducktor/frontend-core/sessions/goals/use-agent-session-goal-row";
import type { SessionBackgroundTasksModel } from "@openducktor/frontend-core/sessions/background-tasks/use-session-background-tasks";
import type { ReactNode } from "react";
import type { TaskWorktreeIssue } from "@openducktor/frontend-core/git/task/use-task-worktree-recovery";
import type { ComposerCatalog } from "./composer-editor/composer-catalog";
import type { AgentChatForkActions } from "./agent-chat-fork-context";
import type { ChatSettings, RuntimeApprovalReplyOutcome } from "@openducktor/contracts";
import type {
  AgentModelCatalog,
  AgentModelSelection,
  AgentSessionTodoItem,
} from "@openducktor/core";
import type { MutableRefObject, RefObject } from "react";
import type { SpeedControlModel } from "@openducktor/frontend-core/sessions/model-selection/use-speed-control";
import type { ComboboxOption } from "@/components/ui/combobox";
import type {
  AgentApprovalRequest,
  AgentChatMessage,
  AgentQuestionRequest,
} from "@openducktor/frontend-core/types/agent-orchestrator";
import type { AgentChatComposerDraft } from "@openducktor/frontend-core/drafts/agent-chat-composer-draft";
import type { AgentChatDraftScope } from "@openducktor/frontend-core/sessions/send/agent-chat-draft-scope";
import type {
  AgentChatEmptyStateModel,
  AgentChatRuntimePresentation,
  AgentChatInterruptedTurnResumeModel,
  AgentChatPendingSendGroup,
  AgentChatModelPicker,
  AgentChatSend,
} from "@openducktor/frontend-core/sessions/send/agent-chat.types";
import type { AgentChatTranscriptPresentation } from "@openducktor/frontend-core/sessions/transcript/agent-chat-transcript.types";

export type AgentChatThreadModel = {
  /** Optional stable pane key that preserves mounted thread DOM before a runtime identity binds. */
  threadKey?: string;
  workflowTask?: import("@openducktor/workflows").ResolvedTaskCard | null;
  topContent?: ReactNode;
  /** The first message of a session that starts. It shows until the transcript has a user message. */
  pendingFirstMessage?: AgentChatComposerDraft | null;
  forkActions?: AgentChatForkActions | null;
  forkDialog?: ReactNode;
  modelCatalog: AgentModelCatalog | null;
  transcript: AgentChatTranscriptPresentation;
  runtimePresentation: AgentChatRuntimePresentation;
  isSessionWorking: boolean;
  isInteractionEnabled: boolean;
  emptyState: AgentChatEmptyStateModel | null;
  isStarting: boolean;
  pendingApprovalRequests: readonly AgentApprovalRequest[];
  pendingQuestionRequests: readonly AgentQuestionRequest[];
  subagentPendingApprovalCountBySessionKey?: Record<string, number> | undefined;
  subagentPendingQuestionCountBySessionKey?: Record<string, number> | undefined;
  todos: readonly AgentSessionTodoItem[];
  sessionAccentColor?: string | undefined;
  canSubmitQuestionAnswers: boolean;
  isSubmittingQuestionByRequestId: Record<string, boolean>;
  onSubmitQuestionAnswers: (requestId: string, answers: string[][]) => Promise<void>;
  canReplyToApprovals: boolean;
  isSubmittingApprovalByRequestId: Record<string, boolean>;
  approvalReplyErrorByRequestId: Record<string, string>;
  onReplyApproval: (requestId: string, outcome: RuntimeApprovalReplyOutcome) => Promise<void>;
  interruptedTurnResume?: AgentChatInterruptedTurnResumeModel | undefined;
  /** Why the task worktree of the session cannot be used. */
  worktreeIssue?: TaskWorktreeIssue | null;
  sessionAuxiliaryError: string | null;
  todoPanelCollapsed: boolean;
  onToggleTodoPanel: () => void;
  /** Loads the next earlier page of history when this thread is paginated. */
  onLoadEarlierHistory?: (() => void) | null | undefined;
  messagesContainerRef: RefObject<HTMLDivElement | null>;
  scrollToBottomOnSendRef: MutableRefObject<(() => void) | null>;
};

/** The model choice of the next message. */
export type ComposerModelControls = {
  selectedModelSelection: AgentModelSelection | null;
  selectedModelDescriptor?: AgentModelCatalog["models"][number] | null;
  /** Null when no speed control is available. */
  speed: SpeedControlModel | null;
  agentOptions: ComboboxOption[];
  variantOptions: ComboboxOption[];
  modelPicker: AgentChatModelPicker;
  onSelectAgent: (agent: string) => void;
  onSelectVariant: (variant: string) => void;
};

/** What the session of the chat does now, and what its user can do. */
export type ComposerActivity = {
  isInteractionEnabled: boolean;
  isReadOnly: boolean;
  readOnlyReason: string | null;
  isStarting: boolean;
  /**
   * The first message starts the session. The start keeps the model of its send, and the picker sets
   * the model of the next message.
   */
  startsFirstMessage?: boolean;
  isSessionWorking: boolean;
  foregroundTurnActive?: boolean | undefined;
  isWaitingInput: boolean;
  waitingInputPlaceholder?: string | null;
  isResumingSession: boolean;
  canStopSession: boolean;
  onStopSession: () => void;
  /** The goal row of the session, or null when the session has no goal. */
  goalRow: AgentSessionGoalRowModel | null;
  /** The goal row animates only changes within this scope. */
  goalRowScope: string | null;
  /** The running background tasks of the session, or null when no task runs. */
  backgroundTasks: SessionBackgroundTasksModel | null;
  contextUsage: {
    totalTokens: number;
    contextWindow: number;
    outputLimit?: number;
  } | null;
  accentColor?: string | undefined;
};

/** How the next message goes out, and what it carries besides the draft. */
export type ComposerDelivery = Omit<AgentChatSend, "pendingFirstMessage"> & {
  externalSendBlockedReason?: string | null;
  pendingSendItems?: readonly AgentChatPendingSendGroup[] | undefined;
  /**
   * The key of the pending citations that the next message carries. Null without a chat, and
   * while the chat is read-only, because only a chat that can send takes new citations.
   */
  citationOwnerKey: string | null;
  /**
   * The key of the pending review comments and browser annotations that the next message carries,
   * or null while the chat cannot send.
   */
  commentOwnerKey: string | null;
  /** The predicted next prompt of the session. Only main session composers have it. */
  composerPrediction?: ComposerPredictionModel | null;
};

export type AgentChatComposerModel = {
  displayedSessionKey: string | null;
  draftScope: AgentChatDraftScope;
  promptInput: ComposerCatalog;
  modelControls: ComposerModelControls;
  activity: ComposerActivity;
  delivery: ComposerDelivery;
  /** The transcript above the composer. The chat surface adds it. */
  conversation?: {
    /** Reads the messages that the chat shows now. */
    readMessages: () => readonly AgentChatMessage[];
    scrollToBottomOnSend: () => void;
  };
};

export type AgentChatSurfaceModel = {
  chatSettings: ChatSettings | null;
  thread: AgentChatThreadModel;
  composer?: AgentChatComposerModel;
};

export type AgentChatModel = AgentChatSurfaceModel & {
  composer: AgentChatComposerModel;
};
