import {
  type WorkflowLaunchActionId as SessionLaunchActionId,
  type WorkflowRoleId as AgentRole,
  workflowRoleLabel,
} from "@openducktor/workflows";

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
