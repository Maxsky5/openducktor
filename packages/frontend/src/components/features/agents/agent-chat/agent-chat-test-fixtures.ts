import { createMemoryDraftPersistence } from "@openducktor/frontend-core/test-support/memory-draft-persistence";
import { createFavoriteStateFixture } from "@openducktor/frontend-core/test-support/favorite-state-fixture";
import { createTaskCardFixture } from "@openducktor/frontend-core/test-support/shared-test-fixtures";
import { specPlanBuildWorkflow, type ResolvedTaskCard as TaskCard } from "@openducktor/workflows";
import type {
  AgentFileSearchResult,
  AgentModelSelection,
  AgentSessionTodoItem,
} from "@openducktor/core";
import { createRef } from "react";
import { roleIconForHint } from "@/lib/agent-role-presentation";
import { agentSessionIdentityKey } from "@openducktor/frontend-core/lib/agent-session-identity";
import type { AgentRoleOption } from "../agent-studio-header.types";
import type { AgentChatThreadModel } from "./agent-chat.types";
import type { AgentChatComposerConfig } from "./use-agent-chat-composer-model";
import type {
  AgentChatTranscriptPresentation,
  AgentChatTranscriptSession,
} from "@openducktor/frontend-core/sessions/transcript/agent-chat-transcript.types";
import type { AgentChatToolCallPresentation } from "@openducktor/frontend-core/sessions/send/agent-chat.types";
import { createTextSegment } from "@openducktor/frontend-core/drafts/agent-chat-composer-draft";
import { baseSelection } from "@openducktor/frontend-core/test-support/agent-chat-transcript-fixtures";

const baseTask: TaskCard = {
  ...createTaskCardFixture(),
  id: "task-1",
  title: "Add social login",
  description: "",
  status: "open",
  priority: 2,
  issueType: "feature",
  removeWorktreeOnClose: null,
  availableActions: ["set_spec"],
  labels: [],
  artifactSummary: {
    spec: { present: false },
    plan: { present: false },
    qaReport: { present: false },
  },
  agentWorkflows: {
    spec: { required: true, canSkip: false, available: true, completed: false },
    planner: { required: true, canSkip: false, available: false, completed: false },
    build: { required: true, canSkip: false, available: false, completed: false },
    qa: { required: true, canSkip: false, available: false, completed: false },
  },
  createdAt: "2026-02-20T10:00:00.000Z",
  updatedAt: "2026-02-20T10:00:00.000Z",
};

/** The label of each built-in role. */
export const BUILTIN_ROLE_LABEL_BY_ROLE: Record<string, string> = Object.fromEntries(
  specPlanBuildWorkflow.roles.map(({ id, label }) => [id, label]),
);

export const TEST_ROLE_OPTIONS: AgentRoleOption[] = (
  ["spec", "planner", "build", "qa"] as const
).map((role) => ({
  role,
  label: specPlanBuildWorkflow.role(role).label,
  icon: roleIconForHint(specPlanBuildWorkflow.role(role).icon),
}));

export const buildTask = (overrides: Partial<TaskCard> = {}): TaskCard =>
  createTaskCardFixture(baseTask, overrides);

export const presentRegularToolCall = (
  toolName: string,
  displayLabel?: string,
): AgentChatToolCallPresentation => ({
  kind: "regular",
  displayName: displayLabel?.trim() || toolName,
});

type AgentChatSessionTranscriptOverrides = Partial<
  Pick<AgentChatTranscriptPresentation, "target" | "displayedSessionKey" | "notice">
>;

export const buildSessionTranscript = (
  session: AgentChatTranscriptSession,
  overrides: AgentChatSessionTranscriptOverrides = {},
): AgentChatTranscriptPresentation => ({
  kind: "session",
  session,
  target: overrides.target === undefined ? session : overrides.target,
  workspaceId: "workspace-1",
  displayedSessionKey:
    overrides.displayedSessionKey === undefined
      ? agentSessionIdentityKey(session)
      : overrides.displayedSessionKey,
  shouldResetWindow: false,
  notice: overrides.notice ?? null,
});

type AgentChatEmptyTranscriptOverrides = Partial<
  Pick<
    AgentChatTranscriptPresentation,
    "target" | "displayedSessionKey" | "shouldResetWindow" | "notice"
  >
>;

export const buildEmptyTranscript = (
  overrides: AgentChatEmptyTranscriptOverrides = {},
): AgentChatTranscriptPresentation => ({
  kind: "empty",
  session: null,
  target: overrides.target ?? null,
  workspaceId: "workspace-1",
  displayedSessionKey: overrides.displayedSessionKey ?? null,
  shouldResetWindow: overrides.shouldResetWindow ?? false,
  notice: overrides.notice ?? null,
});

type AgentChatThreadFixtureDefaults =
  | "modelCatalog"
  | "pendingApprovalRequests"
  | "pendingQuestionRequests"
  | "todos"
  | "sessionAccentColor"
  | "runtimePresentation";

export type AgentChatThreadModelInput = Omit<AgentChatThreadModel, AgentChatThreadFixtureDefaults> &
  Partial<Pick<AgentChatThreadModel, AgentChatThreadFixtureDefaults>>;

export const buildBaseModel = () => ({
  isSessionWorking: false,
  isInteractionEnabled: true,
  runtimePresentation: {
    runtimeKind: "opencode" as const,
    presentToolCall: presentRegularToolCall,
    supportedApprovalReplyOutcomes: ["approve_once", "approve_session", "reject"] as const,
    supportsRunningCommandOutput: false,
  },
  emptyState: {
    title: "Send a message to start a new session automatically.",
  },
  isStarting: false,
  canSubmitQuestionAnswers: true,
  isSubmittingQuestionByRequestId: {},
  canReplyToApprovals: true,
  isSubmittingApprovalByRequestId: {},
  approvalReplyErrorByRequestId: {},
  onSubmitQuestionAnswers: async () => {},
  onReplyApproval: async () => {},
  sessionAuxiliaryError: null,
  todoPanelCollapsed: false,
  onToggleTodoPanel: () => {},
  messagesContainerRef: createRef<HTMLDivElement>(),
  scrollToBottomOnSendRef: { current: null } satisfies { current: (() => void) | null },
});

export const completeThreadModel = (model: AgentChatThreadModelInput): AgentChatThreadModel => {
  return {
    ...model,
    modelCatalog: model.modelCatalog ?? null,
    runtimePresentation: model.runtimePresentation ?? buildBaseModel().runtimePresentation,
    pendingApprovalRequests: model.pendingApprovalRequests ?? [],
    pendingQuestionRequests: model.pendingQuestionRequests ?? [],
    todos: model.todos ?? [],
  };
};

export const buildModelSelection = (
  overrides: Partial<AgentModelSelection> = {},
): AgentModelSelection => ({
  ...baseSelection,
  ...overrides,
});

export const createComposerDraft = (text: string) => ({
  segments: [createTextSegment(text)],
  attachments: [],
});

export const buildFileSearchResult = (
  overrides: Partial<AgentFileSearchResult> = {},
): AgentFileSearchResult => ({
  id: "src/main.ts",
  path: "src/main.ts",
  name: "main.ts",
  kind: "code",
  ...overrides,
});

export const buildTodoItem = (
  overrides: Partial<AgentSessionTodoItem> = {},
): AgentSessionTodoItem => ({
  id: "todo-1",
  content: "Analyze current styling",
  status: "in_progress",
  priority: "medium",
  ...overrides,
});

/** The composer config of a new chat without a session. */
export const buildComposerConfig = (
  overrides: Partial<AgentChatComposerConfig> = {},
): AgentChatComposerConfig => ({
  displayedSessionKey: null,
  selectedSession: null,
  isSessionWorking: false,
  isWaitingInput: false,
  waitingInputPlaceholder: null,
  steerBlockedReason: null,
  runningTurnModel: null,
  messageQueue: null,
  goalRow: null,
  goalRowScope: null,
  backgroundTasks: null,
  canStopSession: false,
  isResumingSession: false,
  stopAgentSession: async () => {},
  isReadOnly: false,
  readOnlyReason: null,
  draftScope: {
    key: "task-1:build:new",
    persistence: createMemoryDraftPersistence(),
  },
  typedGoalIsCommand: false,
  onSend: async () => true,
  isStarting: false,
  contextUsage: null,
  selectedModelSelection: buildModelSelection(),
  speed: null,
  supportsAttachments: false,
  supportsSlashCommands: false,
  supportsFileSearch: false,
  supportsSkillReferences: false,
  supportsSubagentReferences: false,
  slashCommands: [],
  slashCommandsError: null,
  isSlashCommandsLoading: false,
  isMcpPromptsLoading: false,
  skills: [],
  skillsError: null,
  isSkillsLoading: false,
  subagents: [],
  subagentsError: null,
  isSubagentsLoading: false,
  retrySlashCommands: null,
  retrySkills: null,
  retrySubagents: null,
  onCatalogMenuOpen: () => {},
  searchFiles: async () => [],
  pullRequestSource: null,
  sessionMentionScope: null,
  agentOptions: [],
  modelPicker: {
    runnerId: null,
    runtimes: [],
    value: { runtimeKind: "opencode" as const, providerId: "openai", modelId: "gpt-5" },
    selectionPolicy: { kind: "editable" as const },
    favoriteState: createFavoriteStateFixture(),
    onValueChange: () => {},
    onOpenChange: () => {},
  },
  variantOptions: [],
  onSelectAgent: () => {},
  onSelectVariant: () => {},
  ...overrides,
});
