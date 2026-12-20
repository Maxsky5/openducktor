import {
  workflowTrack,
  type WorkflowTrackStation,
} from "@openducktor/frontend-core/tasks/create/workflow-track";
import { isRepositoryWorkflow } from "@openducktor/frontend-core/tasks/presentation/workflow-version-label";
import type { CatalogWorkflow, WorkflowIssueTypeId as IssueType } from "@openducktor/workflows";

/** One workflow choice of the New task workflow step, with the path of a new task. */
export type WorkflowOption = {
  readonly id: string;
  readonly label: string;
  readonly isDefault: boolean;
  readonly isRepository: boolean;
  readonly stations: readonly WorkflowTrackStation[];
  /** The path in words, as the desktop workflow picker reads it. */
  readonly pathText: string;
};

/** The workflows of the picked type, each with the track of a new task of the type. */
export const workflowOptions = ({
  workflows,
  defaultWorkflowId,
  issueType,
}: {
  workflows: readonly CatalogWorkflow[];
  defaultWorkflowId: string | undefined;
  issueType: IssueType;
}): WorkflowOption[] =>
  workflows.map((workflow) => {
    const track = workflowTrack(workflow, issueType);
    return {
      id: workflow.reference.id,
      label: workflow.definition.label,
      isDefault: workflow.reference.id === defaultWorkflowId,
      isRepository: isRepositoryWorkflow(workflow),
      stations: track.stations,
      pathText: track.text,
    };
  });
