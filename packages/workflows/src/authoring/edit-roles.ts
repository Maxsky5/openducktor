import {
  type EditWorkflowRolesInput,
  workflowRoleDefinitionSchema,
  type WorkflowDocument,
  type WorkflowDraftEditSummary,
  type WorkflowProblemPath,
} from "@openducktor/contracts";
import { elementKey } from "../library/references";
import { bindRole, deleteElement, updateElement } from "./document-edits";
import { elementIds, findElement } from "./document-elements";
import {
  type DraftEditBatch,
  rejectEdit,
  requireCatalogRole,
  requireKnownId,
  requireValidElement,
  runBatchEdit,
  withFields,
  type WorkflowDraftEditContext,
  type WorkflowDraftEditOutcome,
} from "./draft-edit-batch";

/** The batch of `odt_edit_workflow_roles`, without the workflow ID. */
export type WorkflowRolesEdit = Omit<EditWorkflowRolesInput, "workflowId">;

type RoleFields = Omit<NonNullable<WorkflowRolesEdit["update"]>[number], "roleId">;

/** Requires a catalog role that the workflow does not bind yet. */
const requireFreeCatalogRole = (
  document: WorkflowDocument,
  context: WorkflowDraftEditContext,
  roleId: string,
  path: WorkflowProblemPath,
): void => {
  requireCatalogRole(context, roleId, path);
  if (elementIds(document, "role").has(roleId))
    rejectEdit(
      path,
      `The workflow already binds the role "${roleId}". Change it with update instead of bind.`,
    );
};

const setRoleFields = (
  edit: DraftEditBatch,
  roleId: string,
  fields: RoleFields,
  path: WorkflowProblemPath,
): void => {
  edit.update(elementKey("role", roleId), (document) =>
    updateElement(document, "role", roleId, (role) => withFields(role, fields)),
  );
  requireValidElement(
    workflowRoleDefinitionSchema,
    findElement(edit.document.definition, "role", roleId)!,
    path,
    `role "${roleId}"`,
  );
};

/**
 * Applies a batch of role bindings with the editor rules. A bound role must exist in the host
 * role catalog. An unbound role that other elements still name shows as a problem.
 */
export const editWorkflowRoles = (
  document: WorkflowDocument,
  batch: WorkflowRolesEdit,
  context: WorkflowDraftEditContext,
): WorkflowDraftEditOutcome<WorkflowDraftEditSummary> =>
  runBatchEdit(document, (edit) => {
    batch.bind?.forEach(({ roleId, ...fields }, index) => {
      const path = ["bind", index];
      requireFreeCatalogRole(edit.document, context, roleId, [...path, "roleId"]);
      edit.apply((current) => bindRole(current, roleId).document);
      setRoleFields(edit, roleId, fields, path);
    });
    batch.update?.forEach(({ roleId, ...fields }, index) => {
      const path = ["update", index];
      requireKnownId(elementIds(edit.document, "role"), roleId, [...path, "roleId"], "bound role");
      setRoleFields(edit, roleId, fields, path);
    });
    // A rename binds another catalog role in every place of the old one, as Swap in the editor.
    batch.rename?.forEach(({ from, to }, index) => {
      const path = ["rename", index];
      requireKnownId(elementIds(edit.document, "role"), from, [...path, "from"], "bound role");
      requireFreeCatalogRole(edit.document, context, to, [...path, "to"]);
      edit.rename("role", from, to);
    });
    batch.unbind?.forEach((roleId, index) => {
      const path = ["unbind", index];
      requireKnownId(elementIds(edit.document, "role"), roleId, path, "bound role");
      edit.apply((current) => deleteElement(current, elementKey("role", roleId)));
    });
  });
