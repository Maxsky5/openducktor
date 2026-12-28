// The story of the workflow-designer scene, made with the edit functions that the designer tools of
// the product call: the published workflow, and the draft after each call of the agent.
import { NEW_STATE, ROLES, STEPS, WORKFLOW } from "../scenes/workflow-designer/sample";
import { importProduct } from "./product-source";
import type { ProductRole, WorkflowDocument } from "./workflow-editor-product";

/** What an edit changed, as the result of a designer tool lists it. */
export type Summary = Record<"added" | "updated" | "renamed" | "removed", { part: string }[]> & {
  reordered: string[];
};
type Outcome =
  | { ok: true; document: DesignerDocument; summary: Summary }
  | { ok: false; field: string; message: string };
/** The input of an edit tool, as JSON. */
type Json = string | boolean | readonly Json[] | { readonly [key: string]: Json };
type Batch = Readonly<Record<string, Json>>;
type Edit = (document: WorkflowDocument, batch: Batch, context: Context) => Outcome;
type Context = { roles: readonly ProductRole[]; otherWorkflows: readonly never[] };

/** The parts of a definition that the element list counts. */
type DesignerDocument = WorkflowDocument & {
  definition: { roles: { id: string }[]; steps: { id: string; label: string }[] };
};

// SAFETY: the workflows package exports these, and a missing export fails the test.
const workflows = await importProduct<{
  BUILTIN_ROLES: readonly ProductRole[];
  newWorkflowDocument: (id: string, name: string) => WorkflowDocument;
  editWorkflowStates: Edit;
  editWorkflowTransitions: Edit;
  editWorkflowSteps: Edit;
  editWorkflowButtons: Edit;
}>("packages/workflows/src/index.ts");

const builder = workflows.BUILTIN_ROLES.find(({ id }) => id === "build");
if (!builder) throw new Error("The product has no Builder role.");
const reviewer = ROLES[1];

/** The roles of the host: the built-in ones, and the Security reviewer that the agent creates. */
export const HOST_ROLES: readonly ProductRole[] = [
  ...workflows.BUILTIN_ROLES,
  { ...builder, id: reviewer.id, label: reviewer.name },
];

const CONTEXT: Context = { roles: HOST_ROLES, otherWorkflows: [] };

/** One call of a designer tool. A refused batch fails the test with its reason. */
function run(edit: Edit, document: WorkflowDocument, batch: Batch) {
  const outcome = edit(document, batch, CONTEXT);
  if (!outcome.ok) throw new Error(`${outcome.field}: ${outcome.message}`);
  return outcome;
}

/** A transition from `from` to `to`, which an agent with the role `role` sends when it has one. */
const transition = (label: string, from: string, to: string, role?: string) => ({
  label,
  from: [from],
  outcomes: [{ when: true, to }],
  ...(role && { agent: { roles: [role], description: label, note: "optional" } }),
});

/** Version 1: Backlog, In progress with the Builder, Human review, and Done. */
function firstVersion(): DesignerDocument {
  const { editWorkflowStates, editWorkflowTransitions, editWorkflowSteps, editWorkflowButtons } =
    workflows;
  const empty = workflows.newWorkflowDocument(WORKFLOW.id, WORKFLOW.name);
  const { document: states } = run(editWorkflowStates, empty, {
    add: [
      { id: "in_progress", label: "In progress" },
      { id: "human_review", label: "Human review" },
    ],
  });
  const { document: linked } = run(editWorkflowTransitions, states, {
    add: [transition("Start Builder", "open", "in_progress")],
  });
  const { document: staffed } = run(editWorkflowSteps, linked, {
    add: [{ label: STEPS[0].name, kind: "agent", roleId: "build", startEventId: "start_builder" }],
  });
  const { document: sent } = run(editWorkflowTransitions, staffed, {
    add: [
      transition("Builder done", "in_progress", "human_review", "build"),
      transition("Approve", "human_review", "closed"),
    ],
  });
  return run(editWorkflowButtons, sent, {
    add: [
      {
        label: "Start Builder",
        kind: "session",
        stepId: "build",
        eventId: "start_builder",
        launchActionIds: ["start_build"],
        availableWhen: { stateIn: ["open"] },
      },
      {
        label: "Approve",
        kind: "event",
        eventId: "approve",
        availableWhen: { stateIn: ["human_review"] },
      },
    ],
  }).document;
}

export const published = firstVersion();

/** Edit States: the new state, before Human review. */
export const stated = run(workflows.editWorkflowStates, published, {
  add: [{ label: NEW_STATE.label, tone: NEW_STATE.tone }],
  order: ["in_progress", NEW_STATE.id, "human_review"],
});

/** Edit Steps: the step of the new role. */
export const staffed = run(workflows.editWorkflowSteps, stated.document, {
  add: [{ label: STEPS[1].name, kind: "agent", roleId: reviewer.id }],
});

/** Edit Transitions: the way into the new state, and its two results. */
export const routed = run(workflows.editWorkflowTransitions, staffed.document, {
  add: [
    transition("Review passed", NEW_STATE.id, "human_review", reviewer.id),
    transition("Review failed", NEW_STATE.id, "in_progress", reviewer.id),
  ],
  update: [{ id: "builder_done", outcomes: [{ when: true, to: NEW_STATE.id }] }],
});
