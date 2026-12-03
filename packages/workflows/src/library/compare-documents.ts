import {
  jsonValuesEqual,
  type JsonObject,
  type JsonValue,
  type WorkflowComparisonPart,
  type WorkflowDocument,
  type WorkflowDocumentDefinition,
  type WorkflowDraftComparison,
  type WorkflowFieldChange,
  type WorkflowItemChange,
  type WorkflowPartChanges,
  type WorkflowVersionDocument,
} from "@openducktor/contracts";
import { z } from "zod";
import { withBuiltinSharedFields } from "./builtin-shared-fields";
import { columnOrder } from "./column-order";
import { versionToDocument } from "./documents";

/** A value that a comparison shows. A longer text or a structured value shows only its field. */
const shortValueSchema = z.union([z.string().max(80), z.number(), z.boolean()]);

type Item = { readonly id: string; readonly fields: JsonObject };

/** The value that a comparison shows: a short value, null for an unset field, else nothing. */
const shownValue = (value: JsonValue) =>
  value === undefined ? null : shortValueSchema.safeParse(value).data;

const fieldChanges = (before: JsonObject, after: JsonObject): WorkflowFieldChange[] => {
  const fields = [...new Set([...Object.keys(before), ...Object.keys(after)])];
  return fields.flatMap((field) => {
    if (jsonValuesEqual(before[field], after[field])) return [];
    const [shownBefore, shownAfter] = [shownValue(before[field]), shownValue(after[field])];
    return shownBefore === undefined || shownAfter === undefined
      ? [{ field }]
      : [{ field, before: shownBefore, after: shownAfter }];
  });
};

/** Whether the items that both lists keep have another order. */
const keptOrderChanged = (before: readonly string[], after: readonly string[]): boolean => {
  const [beforeIds, afterIds] = [new Set(before), new Set(after)];
  const keptBefore = before.filter((id) => afterIds.has(id));
  const keptAfter = after.filter((id) => beforeIds.has(id));
  return keptBefore.some((id, index) => keptAfter[index] !== id);
};

const compareItems = (
  part: WorkflowComparisonPart,
  before: readonly Item[],
  after: readonly Item[],
  orderChanged = keptOrderChanged(
    before.map(({ id }) => id),
    after.map(({ id }) => id),
  ),
): WorkflowPartChanges => {
  const beforeById = new Map(before.map((item) => [item.id, item.fields]));
  const afterIds = new Set(after.map(({ id }) => id));
  const updated: WorkflowItemChange[] = [];
  for (const { id, fields } of after) {
    const previous = beforeById.get(id);
    if (previous === undefined) continue;
    const changed = fieldChanges(previous, fields);
    if (changed.length > 0) updated.push({ id, fields: changed });
  }
  return {
    part,
    added: after.filter(({ id }) => !beforeById.has(id)).map(({ id }) => id),
    removed: before.filter(({ id }) => !afterIds.has(id)).map(({ id }) => id),
    updated,
    orderChanged,
  };
};

/** An item with its ID and the other fields, without the fields that another part compares. */
const itemOf = <Value extends JsonObject & { readonly id: string }>(
  { id, ...fields }: Value,
  without: readonly string[] = [],
): Item => ({
  id,
  fields: Object.fromEntries(Object.entries(fields).filter(([field]) => !without.includes(field))),
});

/** The ID of the rule at an index of a rule list, which has no IDs. */
export const ruleId = (index: number): string => `rule[${index}]`;

const rulesOf = (rules: readonly JsonObject[]): Item[] =>
  rules.map((fields, index) => ({ id: ruleId(index), fields }));

const launchesOf = (definition: WorkflowDocumentDefinition): Item[] =>
  definition.steps.flatMap((step) =>
    step.kind === "agent"
      ? step.launchActions.map((launch) => itemOf({ ...launch, id: `${step.id}/${launch.id}` }))
      : [],
  );

/** Whether a step that both definitions keep has its kept launches in another order. */
const launchOrderChanged = (
  before: WorkflowDocumentDefinition,
  after: WorkflowDocumentDefinition,
): boolean => {
  const launchIds = (definition: WorkflowDocumentDefinition) =>
    new Map(
      definition.steps.flatMap((step) =>
        step.kind === "agent" ? [[step.id, step.launchActions.map(({ id }) => id)] as const] : [],
      ),
    );
  const afterSteps = launchIds(after);
  return [...launchIds(before)].some(([stepId, ids]) => {
    const afterIds = afterSteps.get(stepId);
    return afterIds !== undefined && keptOrderChanged(ids, afterIds);
  });
};

const verdictsOf = (definition: WorkflowDocumentDefinition): Item[] =>
  definition.artifacts.flatMap((artifact) =>
    artifact.kind === "review"
      ? artifact.verdicts.map((verdict) =>
          itemOf({ ...verdict, id: `${artifact.id}/${verdict.id}` }),
        )
      : [],
  );

/** The workflow fields, as one item with the ID of the draft. */
const workflowItemOf = (definition: WorkflowDocumentDefinition, id: string): Item => ({
  id,
  fields: {
    id: definition.id,
    label: definition.label,
    defaultIssueType: definition.defaultIssueType,
    pullRequestRoles: definition.pullRequestRoles,
  },
});

/**
 * Compares a draft with the latest published version of its workflow, part by part. Each part
 * lists the IDs of added and removed items and the changed fields of updated items. The canvas
 * layout does not count. Both sides get the built-in shared state fields, as the host compiles
 * them, so an app update of the built-in workflow does not show as a change.
 */
export const compareWorkflowDocuments = (
  draft: WorkflowDocument,
  latestVersion: WorkflowVersionDocument | null,
): WorkflowDraftComparison => {
  if (latestVersion === null) return { outcome: "unpublished" };
  const published = versionToDocument(latestVersion);
  const before = withBuiltinSharedFields(published.definition);
  const after = withBuiltinSharedFields(draft.definition);
  const items = <Value extends JsonObject & { readonly id: string }>(
    values: readonly Value[],
    without?: readonly string[],
  ) => values.map((value) => itemOf(value, without));
  const boardOrder = (definition: WorkflowDocumentDefinition) =>
    columnOrder(definition.states).map(({ state }) => state.id);
  const parts = [
    compareItems("workflow", [workflowItemOf(before, after.id)], [workflowItemOf(after, after.id)]),
    compareItems("issue_types", items(before.issueTypes), items(after.issueTypes)),
    compareItems(
      "states",
      items(before.states),
      items(after.states),
      keptOrderChanged(boardOrder(before), boardOrder(after)),
    ),
    compareItems("transitions", items(before.events), items(after.events)),
    compareItems("buttons", items(before.actions), items(after.actions)),
    compareItems("button_order", rulesOf(before.actionOrder), rulesOf(after.actionOrder)),
    compareItems("button_priority", rulesOf(before.actionPriority), rulesOf(after.actionPriority)),
    compareItems(
      "steps",
      items(before.steps, ["launchActions"]),
      items(after.steps, ["launchActions"]),
    ),
    compareItems(
      "launches",
      launchesOf(before),
      launchesOf(after),
      launchOrderChanged(before, after),
    ),
    compareItems("launch_order", rulesOf(before.launchOrder), rulesOf(after.launchOrder)),
    compareItems(
      "artifacts",
      items(before.artifacts, ["verdicts"]),
      items(after.artifacts, ["verdicts"]),
    ),
    compareItems("verdicts", verdictsOf(before), verdictsOf(after)),
    compareItems("roles", items(before.roles), items(after.roles)),
    compareItems("prompts", items(published.prompts), items(draft.prompts)),
    compareItems("signals", items(before.signals), items(after.signals)),
    compareItems("automations", items(before.automations), items(after.automations)),
  ];
  return {
    outcome: "compared",
    version: latestVersion.definition.revision,
    changes: parts.filter(
      ({ added, removed, updated, orderChanged }) =>
        added.length > 0 || removed.length > 0 || updated.length > 0 || orderChanged,
    ),
  };
};
