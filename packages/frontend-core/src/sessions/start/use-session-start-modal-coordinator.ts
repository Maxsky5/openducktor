import { useSessionStartTarget, type LaunchWorkspace } from "./use-session-start-target";
import {
  type WorkflowLaunchActionId as SessionLaunchActionId,
  type WorkflowRoleId as AgentRole,
  workflowRoleLabel,
} from "@openducktor/workflows";
import { useCallback, useState } from "react";
import type { SessionStartModalIntent } from "./session-start-modal-types";
import { useSessionStartModalState } from "./use-session-start-modal-state";

const startModeLabelFor = (startMode: "fresh" | "reuse" | "fork"): string => {
  if (startMode === "fresh") return "Start a new session";
  if (startMode === "reuse") return "Continue an existing session";
  return "Fork an existing session";
};

export const buildSessionStartModalTitle = (
  role: AgentRole,
  taskWorkflow: import("@openducktor/workflows").TaskWorkflow,
): string => {
  const roleLabel = workflowRoleLabel(taskWorkflow, role);
  return `Start ${roleLabel} session`;
};

export const buildSessionStartModalDescription = ({
  launchActionId,
  taskWorkflow,
}: {
  launchActionId: SessionLaunchActionId;
  taskWorkflow: import("@openducktor/workflows").TaskWorkflow;
}): string => {
  const action = taskWorkflow.launchDefinition(launchActionId);
  if (action.startModes.length > 1) return "Choose how to start this session.";
  return `${startModeLabelFor(action.defaultStartMode)}.`;
};

export type SessionStartModalOpenRequest = Omit<
  SessionStartModalIntent,
  "title" | "description"
> & {
  title?: string;
  description?: string;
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
        description:
          request.description ??
          buildSessionStartModalDescription({
            launchActionId: request.launchActionId,
            taskWorkflow: request.taskWorkflow,
          }),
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
