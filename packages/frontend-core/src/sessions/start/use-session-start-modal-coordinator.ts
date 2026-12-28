import { useSessionStartTarget, type LaunchWorkspace } from "./use-session-start-target";
import { type WorkflowRoleId as AgentRole, workflowRoleLabel } from "@openducktor/workflows";
import { useCallback, useState } from "react";
import type { SessionStartModalIntent } from "./session-start-modal-types";
import { useSessionStartModalState } from "./use-session-start-modal-state";

export const buildSessionStartModalTitle = (
  role: AgentRole,
  taskWorkflow: import("@openducktor/workflows").TaskWorkflow,
): string => {
  const roleLabel = workflowRoleLabel(taskWorkflow, role);
  return `Start ${roleLabel} session`;
};

export type SessionStartModalOpenRequest = Omit<SessionStartModalIntent, "title"> & {
  title?: string;
};

export function useSessionStartModalCoordinator(workspace: LaunchWorkspace | null) {
  const [intent, setIntent] = useState<SessionStartModalIntent | null>(null);
  const target = useSessionStartTarget(workspace, intent);
  const { openStartModal: openRawStartModal, ...modalState } = useSessionStartModalState({
    intent,
    setIntent,
    branches: target.branches,
    repoSettings: target.repoSettings,
    workspaceCheckout: target.workspaceCheckout,
  });

  const openStartModal = useCallback(
    (request: SessionStartModalOpenRequest): void => {
      openRawStartModal({
        ...request,
        title: request.title ?? buildSessionStartModalTitle(request.role, request.taskWorkflow),
      });
    },
    [openRawStartModal],
  );

  return {
    ...target,
    ...modalState,
    openStartModal,
  };
}
