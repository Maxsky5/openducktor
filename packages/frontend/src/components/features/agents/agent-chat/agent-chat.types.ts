import type { ComposerPredictionModel } from "@openducktor/frontend-core/sessions/composer/composer-prediction";
import type { SessionMentionScope } from "@openducktor/frontend-core/sessions/composer/session-mentions";
import type { PullRequestPickerSource } from "@openducktor/frontend-core/sessions/composer/pull-request-picker";
import type { AgentSessionGoalRowModel } from "@openducktor/frontend-core/sessions/goals/use-agent-session-goal-row";
import type { SessionBackgroundTasksModel } from "@openducktor/frontend-core/sessions/background-tasks/use-session-background-tasks";
import type { ReactNode } from "react";
import type { TaskWorktreeIssue } from "@openducktor/frontend-core/git/task/use-task-worktree-recovery";
import type { AgentChatForkActions } from "./agent-chat-fork-context";
import type { AgentChatSendResult } from "@openducktor/frontend-core/sessions/send/agent-chat-send-result";
import type {
  AgentMessageSubmitMode,
  ChatSettings,
  RuntimeApprovalReplyOutcome,
} from "@openducktor/contracts";
import type {
  AgentFileSearchResult,
  AgentModelCatalog,
  AgentModelSelection,
  AgentSessionTodoItem,
  AgentSkillReference,
  AgentSlashCommand,
  AgentSubagentReference,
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
  AgentChatMessageQueueModel,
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

export type AgentChatComposerModel = {
  handoff?: import("@openducktor/frontend-core/sessions/send/agent-chat.types").AgentChatSend["handoff"];
  displayedSessionKey: string | null;
  isInteractionEnabled: boolean;
  isReadOnly: boolean;
  canSend?: boolean;
  readOnlyReason: string | null;
  externalSendBlockedReason?: string | null;
  pendingSendItems?: readonly AgentChatPendingSendGroup[];
  /** True when the composer sends a typed `/goal` as the command. When false, it sends the text. */
  typedGoalIsCommand: boolean;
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
  draftScope: AgentChatDraftScope;
  onSend: (
    draft: AgentChatComposerDraft,
    mode: AgentMessageSubmitMode,
  ) => Promise<AgentChatSendResult>;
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
  /** Why the session cannot steer the running turn now, or null when it can. */
  steerBlockedReason: string | null;
  runningTurnModel: AgentModelCatalog["models"][number] | null;
  messageQueue: AgentChatMessageQueueModel | null;
  /** The goal row of the session, or null when the session has no goal. */
  goalRow: AgentSessionGoalRowModel | null;
  /** The goal row animates only changes within this scope. */
  goalRowScope: string | null;
  /** The running background tasks of the session, or null when no task runs. */
  backgroundTasks: SessionBackgroundTasksModel | null;
  selectedModelSelection: AgentModelSelection | null;
  /** Null when no speed control is available. */
  speed: SpeedControlModel | null;
  selectedModelDescriptor?: AgentModelCatalog["models"][number] | null;
  supportsAttachments: boolean;
  supportsSlashCommands: boolean;
  supportsFileSearch: boolean;
  supportsSkillReferences: boolean;
  supportsSubagentReferences: boolean;
  slashCommands: AgentSlashCommand[];
  slashCommandsError: string | null;
  isSlashCommandsLoading: boolean;
  isMcpPromptsLoading: boolean;
  retrySlashCommands: (() => void) | null;
  skills: AgentSkillReference[];
  skillsError: string | null;
  isSkillsLoading: boolean;
  retrySkills: (() => void) | null;
  subagents: AgentSubagentReference[];
  subagentsError: string | null;
  isSubagentsLoading: boolean;
  retrySubagents: (() => void) | null;
  onCatalogMenuOpen: () => void;
  searchFiles: (query: string) => Promise<AgentFileSearchResult[]>;
  /** Where `#` finds pull requests, or null without a workspace. */
  pullRequestSource: PullRequestPickerSource | null;
  /** Sources for `@` mentions. The host can offer session links and model catalogs independently. */
  sessionMentionScope: SessionMentionScope | null;
  agentOptions: ComboboxOption[];
  modelPicker: AgentChatModelPicker;
  variantOptions: ComboboxOption[];
  onSelectAgent: (agent: string) => void;
  onSelectVariant: (variant: string) => void;
  accentColor?: string | undefined;
  contextUsage: {
    totalTokens: number;
    contextWindow: number;
    outputLimit?: number;
  } | null;
  canStopSession: boolean;
  onStopSession: () => void;
  isResumingSession: boolean;
  composerFormRef: RefObject<HTMLFormElement | null>;
  composerEditorRef: RefObject<HTMLDivElement | null>;
  onComposerEditorInput: () => void;
  scrollToBottomOnSendRef: MutableRefObject<(() => void) | null>;
  /** Reads the messages that the chat shows now. Absent for a composer without a conversation. */
  readConversationMessages?: () => readonly AgentChatMessage[];
  /** The predicted next prompt of the session. Only main session composers have it. */
  composerPrediction?: ComposerPredictionModel | null;
};

export type AgentChatSurfaceModel = {
  chatSettings: ChatSettings | null;
  thread: AgentChatThreadModel;
  composer?: AgentChatComposerModel;
};

export type AgentChatModel = AgentChatSurfaceModel & {
  composer: AgentChatComposerModel;
};
