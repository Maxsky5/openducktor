import type { WorkflowOrigin } from "@openducktor/contracts";
import { BUILTIN_WORKFLOW_ID, type TaskWorkflow } from "@openducktor/workflows";

/** The version of a workflow: "Built-in" for the built-in workflow, else "v3". */
export const workflowVersionLabel = (workflow: TaskWorkflow): string =>
  workflow.reference.id === BUILTIN_WORKFLOW_ID ? "Built-in" : `v${workflow.reference.revision}`;

/** The name and version of a workflow, such as "Spec, Plan, Build · Built-in" or "My flow · v3". */
export const workflowNameAndVersion = (workflow: TaskWorkflow): string =>
  `${workflow.definition.label} · ${workflowVersionLabel(workflow)}`;

type LabeledWorkflow = Pick<TaskWorkflow, "definition"> & { readonly origin?: WorkflowOrigin };

/** True for a workflow that the files of a repository share, not the workflow library. */
export const isRepositoryWorkflow = (workflow: { readonly origin?: WorkflowOrigin }): boolean =>
  workflow.origin?.kind === "repository";

/**
 * The name of a workflow in a list that can hold a library workflow and its repository copy, such
 * as "Designer QA flow (repository)".
 */
export const workflowListLabel = (workflow: LabeledWorkflow): string =>
  isRepositoryWorkflow(workflow)
    ? `${workflow.definition.label} (repository)`
    : workflow.definition.label;
