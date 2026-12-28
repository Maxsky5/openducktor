import type { RuntimeDescriptor } from "@openducktor/contracts";
import type { AgentToolName } from "../types/agent-orchestrator";
import { normalizeOdtToolName } from "./odt-tools";

type WorkflowToolAliasesByCanonical = RuntimeDescriptor["workflowToolAliasesByCanonical"];

export const normalizeOdtWorkflowToolName = (
  toolId: string,
  workflowToolAliasesByCanonical?: WorkflowToolAliasesByCanonical,
): AgentToolName | null =>
  normalizeOdtToolName(toolId, (tool) => workflowToolAliasesByCanonical?.[tool] ?? []);

export const toOdtWorkflowToolDisplayName = (
  toolName: string,
  workflowToolAliasesByCanonical?: WorkflowToolAliasesByCanonical,
): string => {
  const normalized = normalizeOdtWorkflowToolName(toolName, workflowToolAliasesByCanonical);
  return normalized ? normalized.slice(4) : toolName;
};
