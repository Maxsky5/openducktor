import {
  type EditWorkflowAutopilotInput,
  workflowAutomationDefinitionSchema,
  workflowSignalDefinitionSchema,
  type WorkflowDocument,
  type WorkflowDraftEditSummary,
} from "@openducktor/contracts";
import { addAutomation, addSignal } from "./document-edits";
import { runBatchEdit, type WorkflowDraftEditOutcome } from "./draft-edit-batch";
import {
  addListItems,
  fieldListRules,
  removeListItems,
  renameListItems,
  updateListItems,
} from "./list-batch";

/** The batch of `odt_edit_workflow_autopilot`, without the workflow ID. */
export type WorkflowAutopilotEdit = Omit<EditWorkflowAutopilotInput, "workflowId">;

type SignalBatch = NonNullable<WorkflowAutopilotEdit["signals"]>;
type AutomationBatch = NonNullable<WorkflowAutopilotEdit["automations"]>;

const signalRules = fieldListRules<
  "signal",
  NonNullable<SignalBatch["add"]>[number],
  NonNullable<SignalBatch["update"]>[number]
>("signal", "signal", workflowSignalDefinitionSchema, (document, { label }) =>
  addSignal(document, label),
);

// A new automation starts the first launch action, as in the editor.
const automationRules = fieldListRules<
  "automation",
  NonNullable<AutomationBatch["add"]>[number],
  NonNullable<AutomationBatch["update"]>[number]
>("automation", "automation", workflowAutomationDefinitionSchema, (document, { label }) =>
  addAutomation(document, label),
);

/**
 * Applies a batch of Autopilot edits with the editor rules. Automations come first in each phase,
 * so a new signal can name a new automation.
 */
export const editWorkflowAutopilot = (
  document: WorkflowDocument,
  batch: WorkflowAutopilotEdit,
): WorkflowDraftEditOutcome<WorkflowDraftEditSummary> =>
  runBatchEdit(document, (edit) => {
    const { signals = {}, automations = {} } = batch;
    addListItems(edit, automationRules, automations.add, ["automations", "add"]);
    addListItems(edit, signalRules, signals.add, ["signals", "add"]);
    updateListItems(edit, automationRules, automations.update, ["automations", "update"]);
    updateListItems(edit, signalRules, signals.update, ["signals", "update"]);
    renameListItems(edit, automationRules, automations.rename, ["automations", "rename"]);
    renameListItems(edit, signalRules, signals.rename, ["signals", "rename"]);
    removeListItems(edit, automationRules, automations.remove, ["automations", "remove"]);
    removeListItems(edit, signalRules, signals.remove, ["signals", "remove"]);
  });
