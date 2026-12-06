import {
  ODT_WORKFLOW_DESIGNER_TOOLS,
  type OdtWorkflowDesignerToolName,
  type WorkflowProblem,
} from "@openducktor/contracts";
import type { ZodType } from "zod";
import type { ToolMeta } from "./agent-chat-message-card-model.types";
import { readInputString } from "./tool-input-utils";
import { getToolLifecyclePhase } from "./tool-lifecycle";
import { parseToolOutput } from "./tool-output-utils";

/**
 * The icon of a Workflow designer tool card. Each client draws it with the icon of the matching
 * element kind of the workflow editor.
 */
export type DesignerToolIconKind =
  | "workflow"
  | "workflow-settings"
  | "states"
  | "transitions"
  | "buttons"
  | "steps"
  | "artifacts"
  | "roles"
  | "autopilot"
  | "prompt"
  | "publish"
  | "delete"
  | "discard"
  | "availability";

/** The title and the icon of each Workflow designer tool. */
const DESIGNER_TOOL_CARDS = {
  odt_list_workflows: { title: "List Workflows", iconKind: "workflow" },
  odt_read_workflow: { title: "Read Workflow", iconKind: "workflow" },
  odt_read_workflow_prompt: { title: "Read Prompt", iconKind: "prompt" },
  odt_simulate_workflow_task: { title: "Simulate Task", iconKind: "workflow" },
  odt_compare_workflow_draft: { title: "Compare Draft", iconKind: "workflow" },
  odt_read_role: { title: "Read Role", iconKind: "roles" },
  odt_create_workflow: { title: "Create Workflow", iconKind: "workflow" },
  odt_update_workflow: { title: "Update Workflow", iconKind: "workflow-settings" },
  odt_discard_workflow_draft: { title: "Discard Draft", iconKind: "discard" },
  odt_edit_workflow_states: { title: "Edit States", iconKind: "states" },
  odt_edit_workflow_transitions: { title: "Edit Transitions", iconKind: "transitions" },
  odt_edit_workflow_buttons: { title: "Edit Buttons", iconKind: "buttons" },
  odt_edit_workflow_steps: { title: "Edit Steps", iconKind: "steps" },
  odt_edit_workflow_artifacts: { title: "Edit Artifacts", iconKind: "artifacts" },
  odt_edit_workflow_roles: { title: "Edit Roles", iconKind: "roles" },
  odt_edit_workflow_autopilot: { title: "Edit Autopilot", iconKind: "autopilot" },
  odt_edit_workflow_prompt: { title: "Edit Prompt", iconKind: "prompt" },
  odt_create_role: { title: "Create Role", iconKind: "roles" },
  odt_publish_workflow: { title: "Publish Workflow", iconKind: "publish" },
  odt_delete_workflow: { title: "Delete Workflow", iconKind: "delete" },
  odt_set_workflow_availability: { title: "Set Availability", iconKind: "availability" },
  odt_update_role: { title: "Update Role", iconKind: "roles" },
  odt_delete_role: { title: "Delete Role", iconKind: "delete" },
} as const satisfies Record<
  OdtWorkflowDesignerToolName,
  { readonly title: string; readonly iconKind: DesignerToolIconKind }
>;

export const designerToolTitle = (tool: OdtWorkflowDesignerToolName): string =>
  DESIGNER_TOOL_CARDS[tool].title;

export const designerToolIconKind = (tool: OdtWorkflowDesignerToolName): DesignerToolIconKind =>
  DESIGNER_TOOL_CARDS[tool].iconKind;

/** The result of a completed call, or null before the end or for an output in another form. */
const readResult = <Result>(schema: ZodType<Result>, meta: ToolMeta): Result | null =>
  getToolLifecyclePhase(meta) === "completed" ? parseToolOutput(schema, meta.output) : null;

const TOOLS = ODT_WORKFLOW_DESIGNER_TOOLS;

const plural = (count: number, noun: string): string => `${count} ${noun}${count === 1 ? "" : "s"}`;

/** The problem count of a draft, as the editor problems bar counts them. */
const problemsText = (problems: readonly WorkflowProblem[]): string => {
  const errors = problems.filter(({ severity }) => severity === "error").length;
  const warnings = problems.length - errors;
  if (problems.length === 0) return "no problems";
  return [
    errors > 0 ? plural(errors, "error") : null,
    warnings > 0 ? plural(warnings, "warning") : null,
  ]
    .filter((part) => part !== null)
    .join(", ");
};

type EditBatchTool =
  | "odt_edit_workflow_states"
  | "odt_edit_workflow_transitions"
  | "odt_edit_workflow_buttons"
  | "odt_edit_workflow_steps"
  | "odt_edit_workflow_artifacts"
  | "odt_edit_workflow_roles"
  | "odt_edit_workflow_autopilot";

const EDIT_BATCH_TOOLS: ReadonlySet<OdtWorkflowDesignerToolName> = new Set<EditBatchTool>([
  "odt_edit_workflow_states",
  "odt_edit_workflow_transitions",
  "odt_edit_workflow_buttons",
  "odt_edit_workflow_steps",
  "odt_edit_workflow_artifacts",
  "odt_edit_workflow_roles",
  "odt_edit_workflow_autopilot",
]);

const isEditBatchTool = (tool: OdtWorkflowDesignerToolName): tool is EditBatchTool =>
  EDIT_BATCH_TOOLS.has(tool);

/** What a completed call did, such as `1 added · 2 updated · no problems`. */
const resultDetails = (tool: OdtWorkflowDesignerToolName, meta: ToolMeta): (string | null)[] => {
  if (isEditBatchTool(tool)) {
    const result = readResult(TOOLS[tool].result, meta);
    if (result === null) return [];
    const counts = [
      [result.added.length, "added"],
      [result.updated.length, "updated"],
      [result.renamed.length, "renamed"],
      [result.removed.length, "removed"],
    ] as const;
    return [
      ...counts.filter(([count]) => count > 0).map(([count, verb]) => `${count} ${verb}`),
      ...(result.reordered.length > 0 ? ["new order"] : []),
      problemsText(result.problems),
    ];
  }
  switch (tool) {
    case "odt_create_workflow": {
      const result = readResult(TOOLS[tool].result, meta);
      const from = readInputString(meta.input, ["from"]);
      return result
        ? [result.name, from ? `copy of ${from}` : null, problemsText(result.problems)]
        : [];
    }
    case "odt_update_workflow": {
      const result = readResult(TOOLS[tool].result, meta);
      return result ? [problemsText(result.problems)] : [];
    }
    case "odt_edit_workflow_prompt": {
      const result = readResult(TOOLS[tool].result, meta);
      return result ? [`${result.promptId} ${result.outcome}`, problemsText(result.problems)] : [];
    }
    case "odt_discard_workflow_draft": {
      const result = readResult(TOOLS[tool].result, meta);
      if (result === null) return [];
      return [result.outcome === "deleted" ? "workflow deleted" : "back to the latest version"];
    }
    case "odt_publish_workflow": {
      const result = readResult(TOOLS[tool].result, meta);
      if (result === null) return [];
      return result.outcome === "published"
        ? [`version ${result.version}`, `${plural(result.movedCount, "task")} moved`]
        : [problemsText(result.problems)];
    }
    case "odt_set_workflow_availability": {
      const result = readResult(TOOLS[tool].result, meta);
      return result?.isDefault ? ["default workflow"] : [];
    }
    case "odt_create_role":
    case "odt_update_role": {
      const result = readResult(TOOLS[tool].result, meta);
      if (result === null) return [];
      return result.outcome === "saved" ? [result.role.label] : [problemsText(result.problems)];
    }
    default:
      return [];
  }
};

/**
 * The summary line of a Workflow designer call: the workflow or role that it acts on, then what a
 * completed call changed. A read call names only its target, because its output is a large
 * document.
 */
export const readDesignerToolSummary = (
  tool: OdtWorkflowDesignerToolName,
  meta: ToolMeta,
): string => {
  const details = resultDetails(tool, meta);
  const target =
    readInputString(meta.input, ["workflowId", "roleId"]) ??
    (tool === "odt_create_workflow" && details.length === 0
      ? readInputString(meta.input, ["name", "from"])
      : null);
  return [target, ...details].filter((part): part is string => Boolean(part)).join(" · ");
};

/**
 * The workflow that a call leaves to open in the editor, or null. A deleted workflow, a role, and
 * a call that did not complete have none.
 */
export const readDesignerToolWorkflowId = (
  tool: OdtWorkflowDesignerToolName,
  meta: ToolMeta,
): string | null => {
  if (getToolLifecyclePhase(meta) !== "completed") return null;
  if (tool === "odt_create_workflow")
    return readResult(TOOLS[tool].result, meta)?.workflowId ?? null;
  if (tool === "odt_delete_workflow") return null;
  if (tool === "odt_discard_workflow_draft") {
    const result = readResult(TOOLS[tool].result, meta);
    return result?.outcome === "kept" ? result.workflowId : null;
  }
  if (tool === "odt_update_workflow")
    return readResult(TOOLS[tool].result, meta)?.workflowId ?? null;
  return readInputString(meta.input, ["workflowId"]);
};
