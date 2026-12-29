import type { AgentSessionCreateOption } from "@/components/features/agents/agent-studio-header.types";
import { useCallback } from "react";
import { agentSessionIdentityKey } from "@openducktor/frontend-core/lib/agent-session-identity";
import type { AgentSessionSummary } from "@openducktor/frontend-core/sessions/agent-sessions-store";
import {
  type SelectAgentStudioSelection,
  toAgentStudioSessionlessRoleSelection,
  toAgentStudioSessionSelection,
} from "../shell/agent-studio-selection-state";
import type { WorkflowRoleId as AgentRole } from "@openducktor/workflows";

type CanPrepareMessageFirstSession = (option: AgentSessionCreateOption) => boolean;

type UseAgentStudioSelectionActionsArgs = {
  taskId: string;
  sessionsForTask: AgentSessionSummary[];
  canPrepareMessageFirstSession: CanPrepareMessageFirstSession;
  selectAgentStudioSelection: SelectAgentStudioSelection;
};

export function useAgentStudioSelectionActions({
  taskId,
  sessionsForTask,
  canPrepareMessageFirstSession,
  selectAgentStudioSelection,
}: UseAgentStudioSelectionActionsArgs) {
  const handleSessionSelectionChange = useCallback(
    (sessionValue: string): void => {
      const session = sessionsForTask.find(
        (candidate) => agentSessionIdentityKey(candidate) === sessionValue,
      );
      if (session) selectAgentStudioSelection(toAgentStudioSessionSelection(session));
    },
    [selectAgentStudioSelection, sessionsForTask],
  );

  const handleWorkflowStepSelect = useCallback(
    (nextRole: AgentRole, sessionValue: string | null): void => {
      if (!taskId) {
        return;
      }

      if (!sessionValue) {
        selectAgentStudioSelection(
          toAgentStudioSessionlessRoleSelection({
            taskId,
            role: nextRole,
          }),
        );
        return;
      }

      handleSessionSelectionChange(sessionValue);
    },
    [handleSessionSelectionChange, selectAgentStudioSelection, taskId],
  );

  const handlePrepareMessageFirstSession = useCallback(
    (option: AgentSessionCreateOption): void => {
      if (!canPrepareMessageFirstSession(option)) {
        return;
      }

      selectAgentStudioSelection(
        toAgentStudioSessionlessRoleSelection({
          taskId,
          role: option.role,
        }),
      );
    },
    [canPrepareMessageFirstSession, selectAgentStudioSelection, taskId],
  );

  return {
    handleWorkflowStepSelect,
    handleSessionSelectionChange,
    handlePrepareMessageFirstSession,
  } satisfies {
    handleWorkflowStepSelect: (role: AgentRole, sessionValue: string | null) => void;
    handleSessionSelectionChange: (nextValue: string) => void;
    handlePrepareMessageFirstSession: (option: AgentSessionCreateOption) => void;
  };
}
