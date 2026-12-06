import {
  type EditWorkflowTransitionsInput,
  workflowEventDefinitionSchema,
  type WorkflowDocument,
  type WorkflowDraftEditSummary,
} from "@openducktor/contracts";
import { addEvent } from "./create-elements";
import { runBatchEdit, type WorkflowDraftEditOutcome } from "./draft-edit-batch";
import { applyListBatch, fieldListRules } from "./list-batch";

/** The batch of `odt_edit_workflow_transitions`, without the workflow ID. */
export type WorkflowTransitionsEdit = Omit<EditWorkflowTransitionsInput, "workflowId">;

// The editor names a new transition after its target, and a given label names its ID.
const transitionRules = fieldListRules<
  "event",
  NonNullable<WorkflowTransitionsEdit["add"]>[number],
  NonNullable<WorkflowTransitionsEdit["update"]>[number]
>("event", "transition", workflowEventDefinitionSchema, (document, { from, outcomes, label }) =>
  addEvent(document, from[0]!, outcomes[0]!.to, label ?? undefined),
);

/**
 * Applies a batch of transition edits with the editor rules: IDs from labels, and a removed
 * transition takes its event buttons out of the buttons and their order and priority rules.
 */
export const editWorkflowTransitions = (
  document: WorkflowDocument,
  batch: WorkflowTransitionsEdit,
): WorkflowDraftEditOutcome<WorkflowDraftEditSummary> =>
  runBatchEdit(document, (edit) => applyListBatch(edit, transitionRules, batch));
