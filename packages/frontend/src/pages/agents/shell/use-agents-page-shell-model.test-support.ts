import { buildModel } from "@/components/features/agents/agent-chat/agent-chat-composer-test-helpers";
import type { AgentChatSurfaceModel } from "@/components/features/agents/agent-chat/agent-chat.types";
import type { AgentStudioHeaderModel } from "@/components/features/agents/agent-studio-header";
import { createChatSettingsFixture } from "@/test-utils/shared-test-fixtures";

export const createAgentChatModelFixture = (): AgentChatSurfaceModel => {
  const scrollToBottomOnSendRef = { current: null };
  return {
    chatSettings: createChatSettingsFixture(),
    thread: {
      modelCatalog: null,
      transcript: {
        kind: "empty",
        target: null,
        workspaceId: "workspace-1",
        displayedSessionKey: null,
        notice: null,
        session: null,
        shouldResetWindow: false,
      },
      runtimePresentation: {
        runtimeKind: null,
        presentToolCall: (toolName) => ({ kind: "regular", displayName: toolName }),
        supportedApprovalReplyOutcomes: null,
        supportsRunningCommandOutput: false,
      },
      isSessionWorking: false,
      isInteractionEnabled: false,
      emptyState: null,
      isStarting: false,
      pendingApprovalRequests: [],
      pendingQuestionRequests: [],
      todos: [],
      canSubmitQuestionAnswers: false,
      isSubmittingQuestionByRequestId: {},
      onSubmitQuestionAnswers: async () => {},
      canReplyToApprovals: false,
      isSubmittingApprovalByRequestId: {},
      approvalReplyErrorByRequestId: {},
      onReplyApproval: async () => {},
      sessionAuxiliaryError: null,
      todoPanelCollapsed: false,
      onToggleTodoPanel: () => {},
      messagesContainerRef: { current: null },
      scrollToBottomOnSendRef,
    },
    composer: buildModel({ displayedSessionKey: null }),
  };
};

export const createAgentStudioHeaderModelFixture = (): AgentStudioHeaderModel => ({
  taskTitle: "Task 1",
  taskId: "task-1",
  pullRequest: null,
  onOpenTaskDetails: () => {},
  selectedRole: "planner",
  workflowSteps: [],
  onWorkflowStepSelect: () => {},
  sessionSelector: {
    value: "",
    groups: [],
    disabled: false,
    onValueChange: () => {},
    shouldAutofocusComposerForValue: () => false,
  },
  sessionCreateOptions: [],
  onPrepareMessageFirstSession: () => {},
  quickActions: [],
  primaryQuickAction: null,
  onQuickAction: () => {},
  onResolveGitConflictQuickAction: null,
  isCreatingSession: false,
  agentStudioReady: true,
});
