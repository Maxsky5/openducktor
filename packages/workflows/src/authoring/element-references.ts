import {
  jsonValuesEqual,
  type WorkflowComparisonPart,
  type WorkflowDocument,
  type WorkflowDocumentDefinition,
  type WorkflowElementReference,
} from "@openducktor/contracts";
import { ruleId } from "../library/compare-documents";
import {
  parseElementKey,
  type WorkflowElementKey,
  type WorkflowElementKind,
} from "../library/references";
import { RULE_LISTS } from "./document-elements";

/** The part of each element kind in the edit and comparison results. */
const PART_OF_KIND = {
  workflow: "workflow",
  issueType: "issue_types",
  role: "roles",
  artifact: "artifacts",
  verdict: "verdicts",
  state: "states",
  step: "steps",
  launchAction: "launches",
  action: "buttons",
  event: "transitions",
  signal: "signals",
  automation: "automations",
  prompt: "prompts",
  actionOrder: "button_order",
  actionPriority: "button_priority",
  launchOrder: "launch_order",
} as const satisfies Record<WorkflowElementKind, WorkflowComparisonPart>;

/** The ID of a launch action in its part: `step/launch`. */
const launchId = (definition: WorkflowDocumentDefinition, id: string): string => {
  const step = definition.steps.find(
    (candidate) =>
      candidate.kind === "agent" && candidate.launchActions.some((launch) => launch.id === id),
  )!;
  return `${step.id}/${id}`;
};

/**
 * The reference of the element that an editor key names in a document. A verdict key already has
 * the ID `artifact/verdict`. A rule list key names a whole list, so `ruleChanges` gives its rules.
 */
export const elementReference = (
  document: WorkflowDocument,
  key: WorkflowElementKey,
): WorkflowElementReference => {
  const { kind, id } = parseElementKey(key);
  return {
    part: PART_OF_KIND[kind],
    id: kind === "launchAction" ? launchId(document.definition, id) : id,
  };
};

type RuleChanges = {
  readonly added: WorkflowElementReference[];
  readonly updated: WorkflowElementReference[];
  readonly removed: WorkflowElementReference[];
};

/** The rules that changed at each place of the rule lists, as a comparison gives them. */
export const ruleChanges = (
  before: WorkflowDocumentDefinition,
  after: WorkflowDocumentDefinition,
): RuleChanges => {
  const changes: RuleChanges = { added: [], updated: [], removed: [] };
  for (const list of RULE_LISTS) {
    const part = PART_OF_KIND[list];
    const [beforeRules, afterRules] = [before[list], after[list]];
    const length = Math.max(beforeRules.length, afterRules.length);
    for (let index = 0; index < length; index += 1) {
      const reference = { part, id: ruleId(index) };
      if (index >= beforeRules.length) changes.added.push(reference);
      else if (index >= afterRules.length) changes.removed.push(reference);
      else if (!jsonValuesEqual(beforeRules[index], afterRules[index]))
        changes.updated.push(reference);
    }
  }
  return changes;
};
