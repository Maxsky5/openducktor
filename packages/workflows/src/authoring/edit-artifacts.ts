import {
  type EditWorkflowArtifactsInput,
  workflowArtifactDefinitionSchema,
  type WorkflowArtifactDefinition,
  type WorkflowDocument,
  type WorkflowDraftEditSummary,
  type WorkflowProblemPath,
} from "@openducktor/contracts";
import {
  addArtifact,
  addVerdict,
  childItems,
  updateElement,
  VERDICTS,
  withChildList,
} from "./document-edits";
import { elementIds, findElement } from "./document-elements";
import {
  rejectEdit,
  rejectFieldsOfKind,
  requireKnownId,
  requireValidElement,
  runBatchEdit,
  withFields,
  type WorkflowDraftEditOutcome,
} from "./draft-edit-batch";
import {
  applyListBatch,
  definitionListRules,
  type ItemList,
  type ListRules,
  withRequestedId,
} from "./list-batch";

/** The batch of `odt_edit_workflow_artifacts`, without the workflow ID. */
export type WorkflowArtifactsEdit = Omit<EditWorkflowArtifactsInput, "workflowId">;

type ArtifactUpdate = NonNullable<WorkflowArtifactsEdit["update"]>[number];
type ArtifactFields = Omit<ArtifactUpdate, "id">;
type VerdictBatch = NonNullable<WorkflowArtifactsEdit["verdicts"]>;
type ReviewArtifact = Extract<WorkflowArtifactDefinition, { kind: "review" }>;

/** Sets the fields of an item on an artifact. Only a document has a save event and a placeholder. */
const setArtifactFields = (
  document: WorkflowDocument,
  id: string,
  { saveEventId, placeholder, ...fields }: ArtifactFields,
  path: WorkflowProblemPath,
): WorkflowDocument =>
  updateElement(document, "artifact", id, (artifact) => {
    if (artifact.kind === "document")
      return withFields(withFields(artifact, { saveEventId, placeholder }), fields);
    rejectFieldsOfKind(
      { saveEventId, placeholder },
      path,
      (field) =>
        `The review "${id}" has no ${field}. Remove ${field}. Only a document artifact has it.`,
    );
    return withFields(artifact, fields);
  });

const artifactRules = definitionListRules<
  "artifact",
  NonNullable<WorkflowArtifactsEdit["add"]>[number],
  ArtifactUpdate
>({
  kind: "artifact",
  name: "artifact",
  schema: workflowArtifactDefinitionSchema,
  // A new review gets one passing verdict with its own transition, as in the editor.
  create: (document, { id: requested, label, kind, ...fields }, path) => {
    const created = withRequestedId(
      addArtifact(document, label, kind, requested),
      "artifact",
      requested,
    );
    return {
      id: created.id,
      document: setArtifactFields(created.document, created.id, fields, path),
    };
  },
  update: (document, id, { id: _id, ...fields }, path) =>
    setArtifactFields(document, id, fields, path),
});

/** The review with the ID. A document or an unknown artifact stops the edit. */
const requireReview = (
  document: WorkflowDocument,
  id: string,
  path: WorkflowProblemPath,
): ReviewArtifact => {
  requireKnownId(elementIds(document, "artifact"), id, path, "artifact");
  const artifact = findElement(document.definition, "artifact", id)!;
  if (artifact.kind !== "review")
    return rejectEdit(
      path,
      `The artifact "${id}" is a document, and only a review has verdicts. Use a review artifact.`,
    );
  return artifact;
};

/** The verdicts of one review. An edit of a verdict checks the whole review. */
const verdictList = (
  document: WorkflowDocument,
  artifactId: string,
  path: WorkflowProblemPath,
): ItemList => {
  const review = requireReview(document, artifactId, [...path, "artifactId"]);
  return {
    ids: new Set(review.verdicts.map(({ id }) => id)),
    knownName: `verdict of review "${artifactId}"`,
    elementId: (id) => `${artifactId}/${id}`,
    requireValid: (current, _id, itemPath) => {
      requireValidElement(
        workflowArtifactDefinitionSchema,
        findElement(current.definition, "artifact", artifactId)!,
        itemPath,
        `review "${artifactId}"`,
      );
    },
    remove: (current, id, itemPath) => {
      if (review.verdicts.length === 1)
        rejectEdit(
          itemPath,
          `The verdict "${id}" is the only one of review "${artifactId}". A review keeps at least one verdict. Add another verdict first, or remove the artifact.`,
        );
      return withChildList(current, VERDICTS, artifactId, (verdicts) =>
        verdicts.filter((verdict) => verdict.id !== id),
      );
    },
  };
};

const verdictRules: ListRules<
  NonNullable<VerdictBatch["add"]>[number],
  NonNullable<VerdictBatch["update"]>[number],
  NonNullable<VerdictBatch["rename"]>[number],
  NonNullable<VerdictBatch["remove"]>[number]
> = {
  kind: "verdict",
  name: "verdict",
  list: (document, { artifactId }, path) => verdictList(document, artifactId, path),
  removedId: ({ id }, path) => ({ id, path: [...path, "id"] }),
  create: (document, { artifactId, id, label, passes, eventId }) => {
    const next = addVerdict(document, artifactId, { id, label, passes, eventId }).document;
    return { id: childItems(next, VERDICTS, artifactId).at(-1)!.id, document: next };
  },
  update: (document, id, { artifactId, id: _id, ...fields }) =>
    withChildList(document, VERDICTS, artifactId, (verdicts) =>
      verdicts.map((verdict) => (verdict.id === id ? withFields(verdict, fields) : verdict)),
    ),
};

/**
 * Applies a batch of artifact and verdict edits with the editor rules: IDs from labels, and a new
 * review or a new verdict without a transition gets its own new transition.
 */
export const editWorkflowArtifacts = (
  document: WorkflowDocument,
  batch: WorkflowArtifactsEdit,
): WorkflowDraftEditOutcome<WorkflowDraftEditSummary> =>
  runBatchEdit(document, (edit) => {
    applyListBatch(edit, artifactRules, batch);
    if (batch.verdicts) applyListBatch(edit, verdictRules, batch.verdicts, ["verdicts"]);
  });
