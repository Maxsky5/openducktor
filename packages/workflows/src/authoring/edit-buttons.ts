import {
  type EditWorkflowButtonsInput,
  workflowActionDefinitionSchema,
  type WorkflowActionDefinition,
  type WorkflowDocument,
  type WorkflowDraftEditSummary,
  type WorkflowProblemPath,
} from "@openducktor/contracts";
import { addAction, withActionKind } from "./create-elements";
import { stepOfLaunch, updateDefinition, updateElement, withOptional } from "./document-edits";
import {
  rejectEdit,
  runBatchEdit,
  withFields,
  type WorkflowDraftEditOutcome,
} from "./draft-edit-batch";
import { applyListBatch, definitionListRules, withRequestedId } from "./list-batch";

/** The batch of `odt_edit_workflow_buttons`, without the workflow ID. */
export type WorkflowButtonsEdit = Omit<EditWorkflowButtonsInput, "workflowId">;

type ButtonUpdate = NonNullable<WorkflowButtonsEdit["update"]>[number];
type ButtonFields = Omit<ButtonUpdate, "id" | "kind">;

/** The kinds that each field of one button kind belongs to. */
const KIND_FIELDS = {
  eventId: ["event", "session"],
  launchActionIds: ["event", "session"],
  target: ["view"],
} as const satisfies Record<string, readonly WorkflowActionDefinition["kind"][]>;

/** Rejects a field that the button kind does not have. */
const requireKindFields = (
  kind: WorkflowActionDefinition["kind"],
  fields: ButtonFields,
  path: WorkflowProblemPath,
): void => {
  for (const field of ["eventId", "launchActionIds", "target"] as const) {
    const kinds: readonly WorkflowActionDefinition["kind"][] = KIND_FIELDS[field];
    if (fields[field] !== undefined && !kinds.includes(kind))
      rejectEdit(
        [...path, field],
        `A ${kind} button has no ${field}. Remove ${field}, or convert the button to a ${kinds.join(" or ")} button with kind.`,
      );
  }
};

/**
 * The button with the fields of an item. As in the editor, a session button takes the step of its
 * first launch action, an event button without launch actions drops the list, and a view button
 * with a step opens that step instead of a target.
 */
const withButtonFields = (
  document: WorkflowDocument,
  action: WorkflowActionDefinition,
  { eventId, launchActionIds, target, ...shared }: ButtonFields,
): WorkflowActionDefinition => {
  switch (action.kind) {
    case "event": {
      const launches = launchActionIds?.length === 0 ? null : launchActionIds;
      return withFields(withFields(action, { eventId, launchActionIds: launches }), shared);
    }
    case "session": {
      const withLaunches = launchActionIds
        ? withOptional(
            { ...action, launchActionIds },
            "stepId",
            stepOfLaunch(document, launchActionIds[0]),
          )
        : withFields(action, { launchActionIds });
      return withFields(withFields(withLaunches, { eventId }), shared);
    }
    case "view": {
      const next = withFields(withFields(action, { target }), shared);
      return next.stepId === undefined ? next : withOptional(next, "target", undefined);
    }
    case "approval":
      return withFields(action, shared);
  }
};

const setButtonFields = (
  document: WorkflowDocument,
  id: string,
  fields: ButtonFields,
  path: WorkflowProblemPath,
): WorkflowDocument =>
  updateElement(document, "action", id, (action) => {
    requireKindFields(action.kind, fields, path);
    return withButtonFields(document, action, fields);
  });

const buttonRules = definitionListRules<
  "action",
  NonNullable<WorkflowButtonsEdit["add"]>[number],
  ButtonUpdate
>({
  kind: "action",
  name: "button",
  schema: workflowActionDefinitionSchema,
  // A new button takes the first free transition or launch action, as in the editor.
  create: (document, { id: requested, label, kind, ...fields }, path) => {
    const created = withRequestedId(addAction(document, label, kind), "action", requested);
    return {
      id: created.id,
      document: setButtonFields(created.document, created.id, fields, path),
    };
  },
  // A new kind keeps the shared fields, as in the editor, before the other fields apply.
  update: (document, id, { id: _id, kind, ...fields }, path) =>
    setButtonFields(
      kind === undefined ? document : withActionKind(document, id, kind),
      id,
      fields,
      path,
    ),
});

/**
 * Applies a batch of button edits with the editor rules: IDs from labels, the defaults of a new
 * button, and kind changes that keep the shared fields. A rule list replaces the current list.
 */
export const editWorkflowButtons = (
  document: WorkflowDocument,
  batch: WorkflowButtonsEdit,
): WorkflowDraftEditOutcome<WorkflowDraftEditSummary> =>
  runBatchEdit(document, (edit) => {
    applyListBatch(edit, buttonRules, batch);
    for (const list of ["actionOrder", "actionPriority"] as const) {
      const rules = batch[list];
      if (rules === undefined) continue;
      edit.apply((current) =>
        updateDefinition(current, (definition) => ({ ...definition, [list]: rules })),
      );
    }
  });
