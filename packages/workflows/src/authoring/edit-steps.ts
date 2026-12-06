import {
  type EditWorkflowStepsInput,
  workflowLaunchActionDefinitionSchema,
  workflowStepDefinitionSchema,
  type WorkflowDocument,
  type WorkflowDraftEditSummary,
  type WorkflowProblemPath,
} from "@openducktor/contracts";
import {
  addLaunchAction,
  addStep,
  bindRole,
  childItems,
  LAUNCH_ACTIONS,
  renameLaunchAction,
  stepOfLaunch,
  updateDefinition,
  updateElement,
  withChildList,
} from "./document-edits";
import { elementIds, findElement } from "./document-elements";
import {
  applyOrder,
  type DraftEditBatch,
  rejectEdit,
  rejectFieldsOfKind,
  requireCatalogRole,
  requireKnownId,
  requireValidElement,
  runBatchEdit,
  withFields,
  type WorkflowDraftEditContext,
  type WorkflowDraftEditOutcome,
} from "./draft-edit-batch";
import {
  applyListBatch,
  definitionListRules,
  type ItemList,
  type ListRules,
  withRequestedId,
} from "./list-batch";

/** The batch of `odt_edit_workflow_steps`, without the workflow ID. */
export type WorkflowStepsEdit = Omit<EditWorkflowStepsInput, "workflowId">;

type StepUpdate = NonNullable<WorkflowStepsEdit["update"]>[number];
type StepFields = Omit<StepUpdate, "id">;
type LaunchBatch = NonNullable<WorkflowStepsEdit["launchActions"]>;
type LaunchFields = Omit<NonNullable<LaunchBatch["update"]>[number], "id">;

/** The document with the role bound, as the editor binds the role of a new agent step. */
const withBoundRole = (document: WorkflowDocument, roleId: string): WorkflowDocument =>
  document.definition.roles.some(({ id }) => id === roleId)
    ? document
    : bindRole(document, roleId).document;

/** Sets the fields of an item on a step. An agent role that is not bound becomes bound. */
const setStepFields = (
  context: WorkflowDraftEditContext,
  document: WorkflowDocument,
  id: string,
  { roleId, startEventId, ...fields }: StepFields,
  path: WorkflowProblemPath,
): WorkflowDocument => {
  const step = findElement(document.definition, "step", id)!;
  if (step.kind === "human") {
    rejectFieldsOfKind(
      { roleId, startEventId },
      path,
      (field) =>
        `The human step "${id}" has no ${field}. Remove ${field}, or add an agent step instead.`,
    );
    return updateElement(document, "step", id, (current) => withFields(current, fields));
  }
  if (roleId !== undefined) requireCatalogRole(context, roleId, [...path, "roleId"]);
  const withRole = roleId === undefined ? document : withBoundRole(document, roleId);
  return updateElement(withRole, "step", id, (current) =>
    current.kind === "agent"
      ? withFields(withFields(current, { roleId, startEventId }), fields)
      : current,
  );
};

const stepRules = (
  context: WorkflowDraftEditContext,
): ListRules<NonNullable<WorkflowStepsEdit["add"]>[number], StepUpdate> =>
  definitionListRules({
    kind: "step",
    name: "step",
    schema: workflowStepDefinitionSchema,
    // An agent step binds its role and gets a launch action with its kickoff prompt.
    create: (document, { id: requested, label, kind, ...fields }, path) => {
      const stepKind = (): Parameters<typeof addStep>[2] => {
        if (kind === "human") return { kind };
        if (fields.roleId === undefined)
          return rejectEdit(
            [...path, "roleId"],
            "An agent step needs roleId. Give the ID of a role of the host role catalog.",
          );
        requireCatalogRole(context, fields.roleId, [...path, "roleId"]);
        return { kind, roleId: fields.roleId };
      };
      const created = withRequestedId(addStep(document, label, stepKind()), "step", requested);
      return {
        id: created.id,
        document: setStepFields(context, created.document, created.id, fields, path),
      };
    },
    update: (document, id, { id: _id, ...fields }, path) =>
      setStepFields(context, document, id, fields, path),
  });

/** The launch action with the ID, and the step that owns it. */
const launchOf = (document: WorkflowDocument, id: string) => {
  const stepId = stepOfLaunch(document, id)!;
  const launches = childItems(document, LAUNCH_ACTIONS, stepId);
  return { stepId, launch: launches.find((candidate) => candidate.id === id)! };
};

/**
 * Sets the fields of a launch action. A new label goes through the editor rename, so a kickoff
 * prompt that only this launch action uses keeps its name in step.
 */
const setLaunchFields = (
  document: WorkflowDocument,
  id: string,
  { label, ...fields }: LaunchFields,
): WorkflowDocument => {
  const renamed = label === undefined ? document : renameLaunchAction(document, id, label);
  return withChildList(renamed, LAUNCH_ACTIONS, launchOf(renamed, id).stepId, (launches) =>
    launches.map((launch) => (launch.id === id ? withFields(launch, fields) : launch)),
  );
};

/** Requires an agent step, since only agent steps have launch actions. */
const requireAgentStep = (
  document: WorkflowDocument,
  stepId: string,
  path: WorkflowProblemPath,
): void => {
  requireKnownId(elementIds(document, "step"), stepId, path, "step");
  if (findElement(document.definition, "step", stepId)?.kind !== "agent")
    rejectEdit(
      path,
      `The step "${stepId}" is a human step, and only agent steps have launch actions. Use an agent step.`,
    );
};

/** The launch actions of the workflow. Their IDs are unique in the whole workflow. */
const launchList = (document: WorkflowDocument): ItemList => ({
  ids: elementIds(document, "launchAction"),
  requireValid: (current, id, path) => {
    requireValidElement(
      workflowLaunchActionDefinitionSchema,
      launchOf(current, id).launch,
      path,
      `launch action "${id}"`,
    );
  },
  remove: (current, id, path) => {
    const { stepId } = launchOf(current, id);
    if (childItems(current, LAUNCH_ACTIONS, stepId).length === 1)
      rejectEdit(
        path,
        `The launch action "${id}" is the only one of step "${stepId}". An agent step keeps at least one. Add another launch action first, or remove the step.`,
      );
    return withChildList(current, LAUNCH_ACTIONS, stepId, (launches) =>
      launches.filter((launch) => launch.id !== id),
    );
  },
});

const launchRules: ListRules<
  NonNullable<LaunchBatch["add"]>[number],
  NonNullable<LaunchBatch["update"]>[number]
> = {
  kind: "launchAction",
  name: "launch action",
  list: launchList,
  requireOwner: (document, { stepId }, path) =>
    requireAgentStep(document, stepId, [...path, "stepId"]),
  create: (document, { stepId, id: requested, label, ...fields }) => {
    const next = addLaunchAction(document, stepId, label, requested);
    const id = childItems(next, LAUNCH_ACTIONS, stepId).at(-1)!.id;
    return { id, document: setLaunchFields(next, id, fields) };
  },
  update: (document, id, { id: _id, ...fields }) => setLaunchFields(document, id, fields),
};

const applyLaunchBatch = (edit: DraftEditBatch, batch: LaunchBatch): void => {
  const base = ["launchActions"];
  applyListBatch(edit, launchRules, batch, base);
  batch.order?.forEach(({ stepId, order }, index) => {
    const path = [...base, "order", index];
    requireAgentStep(edit.document, stepId, [...path, "stepId"]);
    applyOrder(edit, {
      part: "launches",
      order,
      ids: childItems(edit.document, LAUNCH_ACTIONS, stepId).map(({ id }) => id),
      path: [...path, "order"],
      name: "launch action",
      reorder: (document) =>
        withChildList(document, LAUNCH_ACTIONS, stepId, (current) =>
          order.map((id) => current.find((launch) => launch.id === id)!),
        ),
    });
  });
};

/**
 * Applies a batch of step edits with the editor rules: IDs from labels, a new agent step binds its
 * role and gets a launch action with its kickoff prompt, and a launch action rename keeps the name
 * of a prompt that only it uses. A launch order list replaces the current list.
 */
export const editWorkflowSteps = (
  document: WorkflowDocument,
  batch: WorkflowStepsEdit,
  context: WorkflowDraftEditContext,
): WorkflowDraftEditOutcome<WorkflowDraftEditSummary> =>
  runBatchEdit(document, (edit) => {
    applyListBatch(edit, stepRules(context), batch);
    if (batch.order) {
      const { order } = batch;
      applyOrder(edit, {
        part: "steps",
        order,
        ids: edit.document.definition.steps.map(({ id }) => id),
        path: ["order"],
        name: "step",
        reorder: (current) =>
          updateDefinition(current, (definition) => ({
            ...definition,
            steps: order.map((id) => definition.steps.find((step) => step.id === id)!),
          })),
      });
    }
    if (batch.launchActions) applyLaunchBatch(edit, batch.launchActions);
    const { launchOrder } = batch;
    if (launchOrder !== undefined)
      edit.apply((current) =>
        updateDefinition(current, (definition) => ({ ...definition, launchOrder })),
      );
  });
