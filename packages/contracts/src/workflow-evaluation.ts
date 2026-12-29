import type { WorkflowValue } from "./workflow-condition-schemas";

type WorkflowIdentity = {
  workflowId: string;
  definitionRevision: number;
};

/** Only a present review artifact has a verdict. */
export type WorkflowArtifactState = {
  present: boolean;
  verdict?: string | undefined;
};

export type WorkflowInput = WorkflowIdentity & {
  state: string;
  facts: Record<string, WorkflowValue>;
  artifacts: Record<string, WorkflowArtifactState>;
};

type WorkflowStepProjectionFields = {
  id: string;
  label: string;
  inputs: readonly string[];
  outputs: readonly string[];
  required: boolean;
  available: boolean;
  completed: boolean;
};

export type WorkflowAgentStepProjection = WorkflowStepProjectionFields & {
  kind: "agent";
  roleId: string;
};

export type WorkflowHumanStepProjection = WorkflowStepProjectionFields & {
  kind: "human";
};

export type WorkflowStepProjection = WorkflowAgentStepProjection | WorkflowHumanStepProjection;

export type WorkflowDecision =
  | { kind: "denied"; reason: "terminal_state" | "source_state" }
  | { kind: "denied"; reason: "guard"; guardId: string }
  | { kind: "unchanged" }
  | {
      kind: "transition";
      to: string;
      signal?: string;
      sourceRole?: string;
    };
