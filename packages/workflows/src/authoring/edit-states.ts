import {
  type EditWorkflowStatesInput,
  workflowStateDefinitionSchema,
  type WorkflowDocument,
  type WorkflowDraftEditSummary,
  type WorkflowStateDefinition,
  type WorkflowStateNotificationEdit,
} from "@openducktor/contracts";
import { addState, newStateNotification, sharedStatesOf } from "./create-elements";
import {
  isCoreState,
  updateDefinition,
  updateElement,
  withBuiltinStateFields,
  withOptional,
} from "./document-edits";
import {
  applyOrder,
  type FieldEdits,
  rejectEdit,
  runBatchEdit,
  withFields,
  type WorkflowDraftEditContext,
  type WorkflowDraftEditOutcome,
} from "./draft-edit-batch";
import { applyListBatch, definitionListRules, type ListRules, withRequestedId } from "./list-batch";

/** The batch of `odt_edit_workflow_states`, without the workflow ID. */
export type WorkflowStatesEdit = Omit<EditWorkflowStatesInput, "workflowId">;

type StateFields = FieldEdits<Omit<WorkflowStateDefinition, "id" | "notification">> & {
  readonly notification?: WorkflowStateNotificationEdit | null | undefined;
};

/**
 * The state with the notification fields. A state without a notification starts from the
 * notification that the editor gives a state, so the new fields join valid defaults.
 */
const withNotification = (
  state: WorkflowStateDefinition,
  edit: WorkflowStateNotificationEdit | null | undefined,
): WorkflowStateDefinition => {
  if (edit === undefined) return state;
  if (edit === null) return withOptional(state, "notification", undefined);
  const { defaultSetting, ...fields } = edit;
  const notification = withFields(state.notification ?? newStateNotification(state), fields);
  return {
    ...state,
    notification: {
      ...notification,
      defaultSetting: withFields(notification.defaultSetting, defaultSetting ?? {}),
    },
  };
};

const withStateFields = (
  document: WorkflowDocument,
  id: string,
  { notification, ...fields }: StateFields,
): WorkflowDocument =>
  updateElement(document, "state", id, (state) =>
    withNotification(withFields(state, fields), notification),
  );

const coreReason = (id: string): string | undefined =>
  isCoreState(id)
    ? `The core state "${id}" stays in every workflow with its ID. Pick a state that is not open or closed.`
    : undefined;

const stateRules = (
  context: WorkflowDraftEditContext,
): ListRules<
  NonNullable<WorkflowStatesEdit["add"]>[number],
  NonNullable<WorkflowStatesEdit["update"]>[number]
> => {
  const sharedStates = sharedStatesOf(context.otherWorkflows);
  return definitionListRules({
    kind: "state",
    name: "state",
    schema: workflowStateDefinitionSchema,
    // The shared look of the state ID wins over the label, as in the editor.
    create: (document, { id: requested, label, ...fields }) => {
      const created = withRequestedId(
        addState(document, label, sharedStates, requested),
        "state",
        requested,
      );
      // The built-in fields apply before the other fields, as after the add in the editor.
      const withBuiltin = withBuiltinStateFields(created.document);
      return { id: created.id, document: withStateFields(withBuiltin, created.id, fields) };
    },
    update: (document, id, { id: _id, ...fields }) => withStateFields(document, id, fields),
    fixedReason: coreReason,
  });
};

/** The states in a new board column order. `open` and `closed` keep their places in the list. */
const withColumnOrder = (document: WorkflowDocument, order: readonly string[]): WorkflowDocument =>
  updateDefinition(document, (definition) => {
    const byId = new Map(definition.states.map((state) => [state.id, state]));
    let next = 0;
    return {
      ...definition,
      states: definition.states.map((state) =>
        isCoreState(state.id) ? state : byId.get(order[next++]!)!,
      ),
    };
  });

/**
 * Applies a batch of state edits with the editor rules: IDs from labels, the shared look of a
 * state ID, the built-in fields, and a removed state takes the transitions that only it uses.
 */
export const editWorkflowStates = (
  document: WorkflowDocument,
  batch: WorkflowStatesEdit,
  context: WorkflowDraftEditContext,
): WorkflowDraftEditOutcome<WorkflowDraftEditSummary> =>
  runBatchEdit(document, (edit) => {
    applyListBatch(edit, stateRules(context), batch);
    if (batch.order) {
      const { order } = batch;
      order.forEach((id, index) => {
        const reason = coreReason(id);
        if (reason !== undefined) rejectEdit(["order", index], `${reason} Leave it out of order.`);
      });
      applyOrder(edit, {
        part: "states",
        order,
        ids: edit.document.definition.states.map(({ id }) => id).filter((id) => !isCoreState(id)),
        path: ["order"],
        name: "state",
        reorder: (current) => withColumnOrder(current, order),
      });
    }
  });
