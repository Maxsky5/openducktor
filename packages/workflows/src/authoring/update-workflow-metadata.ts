import {
  type UpdateWorkflowInput,
  workflowIssueTypeDefinitionSchema,
  type WorkflowDocument,
  type WorkflowMetadataEditSummary,
  type WorkflowProblemPath,
} from "@openducktor/contracts";
import type { WorkflowCheckContext } from "../library/checks";
import { BUILTIN_WORKFLOW_ID } from "../library/documents";
import {
  setDefaultIssueType,
  setIssueTypeSupported,
  updateDefinition,
  updateElement,
  withOptional,
} from "./document-edits";
import { elementIds, findElement } from "./document-elements";
import {
  rejectEdit,
  requireFreeId,
  requireUniqueIds,
  requireValidElement,
  runDraftEdit,
  withFields,
  type WorkflowDraftEditContext,
  type WorkflowDraftEditOutcome,
} from "./draft-edit-batch";

/** The input of `odt_update_workflow`, without the workflow ID. */
export type WorkflowMetadataEdit = Omit<UpdateWorkflowInput, "workflowId">;

/**
 * What a workflow field edit reads from the host: the other workflow IDs, and the latest version
 * of the workflow. A published version fixes the workflow ID.
 */
export type WorkflowMetadataEditContext = WorkflowDraftEditContext &
  Pick<WorkflowCheckContext, "takenWorkflowIds"> & {
    readonly latestVersion: number | null;
  };

const withWorkflowId = (
  document: WorkflowDocument,
  id: string,
  context: WorkflowMetadataEditContext,
): WorkflowDocument => {
  const path: WorkflowProblemPath = ["newWorkflowId"];
  if (id === document.definition.id) return document;
  if (context.latestVersion !== null)
    rejectEdit(
      path,
      "The workflow has a published version, so its ID stays. Copy the workflow with odt_create_workflow to get a workflow with another ID.",
    );
  if (id === BUILTIN_WORKFLOW_ID)
    rejectEdit(path, `The built-in workflow uses the ID "${id}". Use another workflow ID.`);
  requireFreeId(context.takenWorkflowIds, id, path, "workflow");
  return updateDefinition(document, (definition) => ({ ...definition, id }));
};

const withIssueTypes = (
  start: WorkflowDocument,
  edit: NonNullable<WorkflowMetadataEdit["issueTypes"]>,
): WorkflowDocument => {
  let document = start;
  const { enable = [], disable = [], update = [] } = edit;
  requireUniqueIds(enable, ["issueTypes", "enable"], "issue type");
  requireUniqueIds(disable, ["issueTypes", "disable"], "issue type");
  disable.forEach((issueType, index) => {
    if (enable.includes(issueType))
      rejectEdit(
        ["issueTypes", "disable", index],
        `The issue type "${issueType}" is in enable and in disable. Name it in one list only.`,
      );
  });
  for (const issueType of enable) document = setIssueTypeSupported(document, issueType, true);
  for (const issueType of disable) document = setIssueTypeSupported(document, issueType, false);
  update.forEach(({ id, ...fields }, index) => {
    const path = ["issueTypes", "update", index];
    if (!elementIds(document, "issueType").has(id))
      rejectEdit(
        [...path, "id"],
        `The workflow does not support the issue type "${id}". Add it to issueTypes.enable first.`,
      );
    document = updateElement(document, "issueType", id, (issueType) =>
      withFields(issueType, fields),
    );
    requireValidElement(
      workflowIssueTypeDefinitionSchema,
      findElement(document.definition, "issueType", id)!,
      path,
      `issue type "${id}"`,
    );
  });
  return document;
};

/**
 * Applies a workflow field edit with the editor rules. The default issue type that equals the
 * first supported type stores nothing, and a removed issue type takes the default with it.
 */
export const updateWorkflowMetadata = (
  document: WorkflowDocument,
  edit: WorkflowMetadataEdit,
  context: WorkflowMetadataEditContext,
): WorkflowDraftEditOutcome<WorkflowMetadataEditSummary> =>
  runDraftEdit(() => {
    let next = document;
    const { name, newWorkflowId, issueTypes, defaultIssueType, pullRequestRoles } = edit;
    if (name !== undefined)
      next = updateDefinition(next, (definition) => ({ ...definition, label: name }));
    if (newWorkflowId !== undefined) next = withWorkflowId(next, newWorkflowId, context);
    if (issueTypes !== undefined) next = withIssueTypes(next, issueTypes);
    if (defaultIssueType !== undefined) {
      if (defaultIssueType !== null && !elementIds(next, "issueType").has(defaultIssueType))
        rejectEdit(
          ["defaultIssueType"],
          `The workflow does not support the issue type "${defaultIssueType}". Pick a supported issue type, or enable it with issueTypes.enable.`,
        );
      next = setDefaultIssueType(next, defaultIssueType);
    }
    if (pullRequestRoles !== undefined) {
      requireUniqueIds(pullRequestRoles, ["pullRequestRoles"], "role");
      const bound = elementIds(next, "role");
      pullRequestRoles.forEach((roleId, index) => {
        if (!bound.has(roleId))
          rejectEdit(
            ["pullRequestRoles", index],
            `The workflow does not bind the role "${roleId}". Bind it with odt_edit_workflow_roles first, or leave it out.`,
          );
      });
      next = updateDefinition(next, (definition) => ({ ...definition, pullRequestRoles }));
    }
    const definition = next.definition;
    const summary = withOptional(
      withOptional<WorkflowMetadataEditSummary, "defaultIssueType">(
        {
          workflowId: definition.id,
          name: definition.label,
          issueTypes: definition.issueTypes,
          pullRequestRoles: definition.pullRequestRoles,
        },
        "defaultIssueType",
        definition.defaultIssueType,
      ),
      "previousWorkflowId",
      definition.id === document.definition.id ? undefined : document.definition.id,
    );
    return { document: next, summary };
  });
