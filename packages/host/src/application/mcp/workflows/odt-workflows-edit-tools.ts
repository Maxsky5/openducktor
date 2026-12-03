import type { OdtWorkflowDesignerGroupToolName, WorkflowDocument } from "@openducktor/contracts";
import {
  editWorkflowArtifacts,
  editWorkflowAutopilot,
  editWorkflowButtons,
  editWorkflowPrompt,
  editWorkflowRoles,
  editWorkflowStates,
  editWorkflowSteps,
  editWorkflowTransitions,
  updateWorkflowMetadata,
  type WorkflowDraftEditOutcome,
} from "@openducktor/workflows";
import { Effect } from "effect";
import type { WorkflowDraftMutation } from "../../workflow-library/workflow-library-service";
import type { OdtWorkflowsToolDeps, OdtWorkflowsToolHandlers } from "./odt-workflows-tool-types";

/** A pure batch edit of a draft part from `@openducktor/workflows`. */
type DraftPartEdit<Edit, Summary> = (
  document: WorkflowDocument,
  edit: Edit,
  context: Parameters<WorkflowDraftMutation<Summary>>[0],
) => WorkflowDraftEditOutcome<Summary>;

/** The handlers of the tools that change the draft of one custom workflow. */
export const createEditToolHandlers = ({
  workflowLibrary: library,
}: OdtWorkflowsToolDeps): Pick<
  OdtWorkflowsToolHandlers,
  OdtWorkflowDesignerGroupToolName<"edit">
> => {
  /**
   * Applies one batch to the draft in one transaction. The result has the saved workflow ID, what
   * the batch changed, and the problems of the saved draft.
   */
  const draftPartTool =
    <Input extends { readonly workflowId: string }, Summary>(
      apply: DraftPartEdit<Omit<Input, "workflowId">, Summary>,
    ) =>
    ({ workflowId, ...edit }: Input) =>
      library
        .mutateDraft(workflowId, (context) => apply(context.document, edit, context))
        .pipe(
          Effect.map((saved) => ({
            workflowId: saved.workflowId,
            ...saved.summary,
            problems: saved.problems,
          })),
        );

  return {
    odt_update_workflow: draftPartTool(updateWorkflowMetadata),
    odt_edit_workflow_states: draftPartTool(editWorkflowStates),
    odt_edit_workflow_transitions: draftPartTool(editWorkflowTransitions),
    odt_edit_workflow_buttons: draftPartTool(editWorkflowButtons),
    odt_edit_workflow_steps: draftPartTool(editWorkflowSteps),
    odt_edit_workflow_artifacts: draftPartTool(editWorkflowArtifacts),
    odt_edit_workflow_roles: draftPartTool(editWorkflowRoles),
    odt_edit_workflow_autopilot: draftPartTool(editWorkflowAutopilot),
    odt_edit_workflow_prompt: draftPartTool(editWorkflowPrompt),
  };
};
