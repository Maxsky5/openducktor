import type { IssueType } from "@openducktor/contracts";
import type { CatalogWorkflow } from "@openducktor/workflows";
import { isRepositoryWorkflow } from "../presentation/workflow-version-label";
import { workflowTrack, type WorkflowTrack } from "./workflow-track";

/** One workflow choice of the New task workflow step, with its track and badges. */
export type WorkflowOption = {
  readonly workflow: CatalogWorkflow;
  readonly track: WorkflowTrack;
  readonly isDefault: boolean;
  readonly isRepository: boolean;
};

/** The workflows that take the picked type, each with the track of a new task of the type. */
export const workflowOptions = ({
  workflows,
  defaultWorkflowId,
  issueType,
}: {
  workflows: readonly CatalogWorkflow[];
  defaultWorkflowId: string | undefined;
  issueType: IssueType;
}): WorkflowOption[] =>
  workflows.map((workflow) => ({
    workflow,
    track: workflowTrack(workflow, issueType),
    isDefault: workflow.reference.id === defaultWorkflowId,
    isRepository: isRepositoryWorkflow(workflow),
  }));
