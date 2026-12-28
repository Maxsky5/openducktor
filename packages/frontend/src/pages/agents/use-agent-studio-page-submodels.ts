import type { AgentSessionCreateOption } from "@/components/features/agents/agent-studio-header.types";
import { useMemo } from "react";
import type { AgentStudioQuickActionOption } from "@openducktor/frontend-core/sessions/start/agent-studio-quick-actions";
import { buildAgentStudioHeaderModel } from "./agents-page-view-model";
import type { WorkflowModelContext } from "./use-agent-studio-page-model-builders";
import type {
  WorkflowRoleId as AgentRole,
  ResolvedTaskCard as TaskCard,
} from "@openducktor/workflows";

type UseAgentStudioHeaderModelArgs = {
  selectedTask: TaskCard | null;
  onOpenTaskDetails: (() => void) | null;
  selectedRole: AgentRole | null;
  sessionsForTaskLength: number;
  agentStudioReady: boolean;
  isStarting: boolean;
  onWorkflowStepSelect: (role: AgentRole, sessionValue: string | null) => void;
  onSessionSelectionChange: (nextValue: string) => void;
  onPrepareMessageFirstSession: (option: AgentSessionCreateOption) => void;
  onQuickAction: (option: AgentStudioQuickActionOption) => void;
  workflow: WorkflowModelContext;
};

export const useAgentStudioHeaderModel = ({
  selectedTask,
  onOpenTaskDetails,
  selectedRole,
  sessionsForTaskLength,
  agentStudioReady,
  isStarting,
  onWorkflowStepSelect,
  onSessionSelectionChange,
  onPrepareMessageFirstSession,
  onQuickAction,
  workflow,
}: UseAgentStudioHeaderModelArgs): ReturnType<typeof buildAgentStudioHeaderModel> => {
  return useMemo(
    () =>
      buildAgentStudioHeaderModel({
        selectedTask,
        onOpenTaskDetails,
        workflowRail: workflow.workflowRail,
        selectedRole,
        sessionSelectorAutofocusByValue: workflow.sessionSelectorAutofocusByValue,
        onWorkflowStepSelect,
        onSessionSelectionChange,
        sessionSelectorValue: workflow.sessionSelectorValue,
        sessionSelectorGroups: workflow.sessionSelectorGroups,
        agentStudioReady,
        sessionsForTaskLength,
        sessionCreateOptions: workflow.sessionCreateOptions,
        onPrepareMessageFirstSession,
        quickActions: workflow.quickActions,
        primaryQuickAction: workflow.primaryQuickAction,
        onQuickAction,
        isStarting,
      }),
    [
      agentStudioReady,
      isStarting,
      onOpenTaskDetails,
      onPrepareMessageFirstSession,
      onQuickAction,
      onSessionSelectionChange,
      onWorkflowStepSelect,
      selectedRole,
      selectedTask,
      sessionsForTaskLength,
      workflow.primaryQuickAction,
      workflow.quickActions,
      workflow.sessionSelectorAutofocusByValue,
      workflow.sessionCreateOptions,
      workflow.sessionSelectorGroups,
      workflow.sessionSelectorValue,
      workflow.workflowRail,
    ],
  );
};
