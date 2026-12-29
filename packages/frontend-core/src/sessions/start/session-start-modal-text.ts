import { type WorkflowRoleId as AgentRole, workflowRoleLabel } from "@openducktor/workflows";

export const buildSessionStartModalTitle = (
  role: AgentRole,
  taskWorkflow: import("@openducktor/workflows").TaskWorkflow,
): string => {
  const roleLabel = workflowRoleLabel(taskWorkflow, role);
  return `Start ${roleLabel} session`;
};
