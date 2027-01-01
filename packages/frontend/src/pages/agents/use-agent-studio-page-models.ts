import { useWorkspaceCheckout } from "@openducktor/frontend-core/workspaces/use-workspace-checkout";
import type { AgentSessionCreateOption } from "@/components/features/agents/agent-studio-header.types";
import type { ChatSettings, RuntimeDescriptor } from "@openducktor/contracts";
import { agentSessionIdentityKey } from "@openducktor/frontend-core/lib/agent-session-identity";
import { roleFocusArtifact, type WorkflowRoleId as AgentRole } from "@openducktor/workflows";
import { useCallback, useMemo, useState } from "react";
import type { SessionMcpControlProps } from "@/components/features/agents/session-mcp/session-mcp-control";
import type { TaskArtifactsViewProps } from "@/components/features/task-artifacts/task-artifacts";
import { useActiveWorkspace } from "@/state/app-state-provider";
import type {
  ArtifactSelection,
  TaskArtifactsProps,
} from "@/components/features/task-artifacts/task-artifacts";
import type {
  AgentStudioQuickActionOption,
  AgentStudioSessionQuickActionOption,
  AgentStudioTaskQuickAction,
} from "@openducktor/frontend-core/sessions/start/agent-studio-quick-actions";
import type { AgentStudioSelectedSessionContext } from "./selected-session/selected-session-context";
import {
  type AgentStudioChatComposerContext,
  type AgentStudioChatComposerInput,
  type AgentStudioChatSessionActionsContext,
  useAgentStudioChatModel,
} from "./use-agent-studio-chat-model";
import { useAgentStudioHeaderModel } from "./use-agent-studio-page-submodels";

type AgentStudioSessionActionsContext = AgentStudioChatSessionActionsContext & {
  handleWorkflowStepSelect: (role: AgentRole, sessionValue: string | null) => void;
  handleSessionSelectionChange: (nextValue: string) => void;
  handlePrepareMessageFirstSession: (option: AgentSessionCreateOption) => void;
  handleQuickAction: (option: AgentStudioSessionQuickActionOption) => void;
  /** Opens a task workflow from the header, such as the approval modal. */
  runTaskQuickAction: (action: AgentStudioTaskQuickAction) => void;
  openTaskDetails: () => void;
};

type UseAgentStudioPageModelsArgs = {
  artifactScope?: TaskArtifactsProps | null;
  selectedSession: AgentStudioSelectedSessionContext;
  sessionActions: AgentStudioSessionActionsContext;
  composerInput: AgentStudioChatComposerInput;
  chatSettings: ChatSettings | null;
  runtimeDefinitions: RuntimeDescriptor[];
  composer: AgentStudioChatComposerContext;
};

export function useAgentStudioPageModels({
  artifactScope = null,
  selectedSession,
  sessionActions,
  composerInput,
  chatSettings,
  runtimeDefinitions,
  composer,
}: UseAgentStudioPageModelsArgs) {
  const agentStudioReady = selectedSession.selectedSession.runtimeReadiness.state === "ready";
  const { handleQuickAction, runTaskQuickAction } = sessionActions;
  const onQuickAction = useCallback(
    (option: AgentStudioQuickActionOption): void => {
      if (option.kind === "task_action") {
        runTaskQuickAction(option.taskAction);
        return;
      }
      handleQuickAction(option);
    },
    [handleQuickAction, runTaskQuickAction],
  );

  const agentStudioHeaderModel = useAgentStudioHeaderModel({
    selectedTask: selectedSession.selectedTask,
    onOpenTaskDetails: selectedSession.selectedTask ? sessionActions.openTaskDetails : null,
    selectedRole: selectedSession.role,
    sessionsForTaskLength: selectedSession.sessionsForTask.length,
    agentStudioReady,
    isStarting: sessionActions.isStarting,
    onWorkflowStepSelect: sessionActions.handleWorkflowStepSelect,
    onSessionSelectionChange: sessionActions.handleSessionSelectionChange,
    onPrepareMessageFirstSession: sessionActions.handlePrepareMessageFirstSession,
    onQuickAction,
    workflow: selectedSession.workflow,
  });

  const identity = selectedSession.selectedSession.identity;
  const defaultArtifactSelection = useMemo<ArtifactSelection>(() => {
    const code =
      selectedSession.selectedTask && selectedSession.role
        ? roleFocusArtifact(selectedSession.role, selectedSession.selectedTask.taskWorkflow)
        : undefined;
    return code ? { kind: "workflow", code } : { kind: "collection" };
  }, [selectedSession.role, selectedSession.selectedTask]);
  const roleSessionKey = JSON.stringify([
    artifactScope?.workspaceId ?? null,
    artifactScope?.taskId ?? selectedSession.taskId,
    selectedSession.role,
    identity ? agentSessionIdentityKey(identity) : null,
  ]);
  const [artifactChoice, setArtifactChoice] = useState<{
    roleSessionKey: string;
    selection: ArtifactSelection | null;
  }>({ roleSessionKey, selection: null });
  if (artifactChoice.roleSessionKey !== roleSessionKey) {
    setArtifactChoice({ roleSessionKey, selection: null });
  }
  const selection = artifactChoice.selection ?? defaultArtifactSelection;
  const onSelectionChange = useCallback(
    (nextSelection: ArtifactSelection) =>
      setArtifactChoice({ roleSessionKey, selection: nextSelection }),
    [roleSessionKey],
  );
  const taskExecutionDocumentPanelModel = useMemo<TaskArtifactsViewProps | null>(
    () => (artifactScope ? { ...artifactScope, selection, onSelectionChange } : null),
    [artifactScope, onSelectionChange, selection],
  );

  const activeWorkspace = useActiveWorkspace();
  const activeWorkspaceId = activeWorkspace?.workspaceId ?? null;
  const mcpWorkspaceRef = useWorkspaceCheckout(
    activeWorkspace,
    selectedSession.selectedTask?.runnerId ?? selectedSession.selectedTask?.pendingRunnerId,
  );
  const mcpNotices = selectedSession.selectedSession.loadedSession?.mcpNotices;
  const runtimeKind = composerInput.modelControls.selectedModelSelection?.runtimeKind ?? null;
  const runtimeProfileId = composerInput.modelControls.selectedModelSelection?.runtimeProfileId;
  const sessionMcpControl = useMemo<SessionMcpControlProps | null>(() => {
    if (identity && activeWorkspaceId) {
      return {
        mode: "readonly",
        session: { workspaceId: activeWorkspaceId, ...identity },
        mcpNotices,
      };
    }
    if (
      mcpWorkspaceRef &&
      selectedSession.taskId &&
      selectedSession.role &&
      sessionActions.onChangeDraftMcpOverrides
    ) {
      return {
        mode: "editable",
        workspace: mcpWorkspaceRef,
        runtimeKind,
        runtimeProfileId,
        target: { taskId: selectedSession.taskId, role: selectedSession.role },
        overrides: sessionActions.draftMcpOverrides,
        onChangeOverrides: sessionActions.onChangeDraftMcpOverrides,
        disabled: sessionActions.isStarting,
      };
    }
    return null;
  }, [
    activeWorkspaceId,
    identity,
    mcpNotices,
    mcpWorkspaceRef,
    runtimeKind,
    runtimeProfileId,
    selectedSession.role,
    selectedSession.taskId,
    sessionActions.draftMcpOverrides,
    sessionActions.isStarting,
    sessionActions.onChangeDraftMcpOverrides,
  ]);

  const agentChatModel = useAgentStudioChatModel({
    selectedSession,
    sessionActions,
    composerInput,
    chatSettings,
    runtimeDefinitions,
    composer,
  });

  return {
    agentStudioHeaderModel,
    sessionMcpControl,
    taskExecutionDocumentPanelModel,
    agentChatModel,
  };
}
