import { describe, expect, test } from "bun:test";
import type { WorkflowDocument } from "@openducktor/contracts";
import { BUILTIN_ROLES } from "../builtin";
import { newWorkflowDocument } from "../library/documents";
import { addArtifact, addAutomation, addSignal, addStep } from "./document-edits";
import type { WorkflowDraftEditContext } from "./draft-edit-batch";
import { editWorkflowAutopilot, type WorkflowAutopilotEdit } from "./edit-autopilot";
import { editWorkflowRoles, type WorkflowRolesEdit } from "./edit-roles";

const CONTEXT: WorkflowDraftEditContext = { roles: BUILTIN_ROLES, otherWorkflows: [] };
const [SPEC, PLANNER, BUILD] = [BUILTIN_ROLES[0]!.id, BUILTIN_ROLES[1]!.id, BUILTIN_ROLES[2]!.id];

/** An agent step of the build role, with a spec document. */
const flow = (): WorkflowDocument => {
  const document = addArtifact(newWorkflowDocument("flow", "Flow"), "Spec", "document").document;
  return addStep(document, "Fix", { kind: "agent", roleId: BUILD }).document;
};

const rejectsWithoutChange = <Batch>(
  edit: (
    document: WorkflowDocument,
    batch: Batch,
    context: WorkflowDraftEditContext,
  ) => {
    ok: boolean;
  } & ({ ok: true } | { ok: false; field: string }),
  batch: Batch,
  field: string,
) => {
  const document = flow();
  const before = structuredClone(document);
  const outcome = edit(document, batch, CONTEXT);
  expect(outcome.ok).toBe(false);
  if (!outcome.ok) expect(outcome.field).toBe(field);
  expect(document).toEqual(before);
};

describe("editWorkflowRoles", () => {
  test("bind, update, swap, and unbind apply in this order", () => {
    const outcome = editWorkflowRoles(
      flow(),
      {
        bind: [{ roleId: SPEC, writes: ["spec"], defaultArtifact: "spec" }],
        update: [{ roleId: SPEC, defaultArtifact: null }],
        rename: [{ from: BUILD, to: PLANNER }],
        unbind: [SPEC],
      },
      CONTEXT,
    );
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.document.definition.roles).toEqual([{ id: PLANNER, writes: [] }]);
    // The step follows the swapped role.
    expect(outcome.document.definition.steps[0]).toMatchObject({ roleId: PLANNER });
    expect(outcome.summary).toEqual({
      added: [],
      updated: [],
      renamed: [{ from: { part: "roles", id: BUILD }, to: { part: "roles", id: PLANNER } }],
      removed: [],
      reordered: [],
    });
  });

  test("an unbound role that a step still names stays named, as in the editor", () => {
    const outcome = editWorkflowRoles(flow(), { unbind: [BUILD] }, CONTEXT);
    expect(outcome.ok && outcome.document.definition.steps[0]).toMatchObject({ roleId: BUILD });
  });

  const rejections: [string, WorkflowRolesEdit, string][] = [
    ["an unknown catalog role", { bind: [{ roleId: "ghost" }] }, "bind[0].roleId"],
    ["a role that is already bound", { bind: [{ roleId: BUILD }] }, "bind[0].roleId"],
    ["a swap to an unknown role", { rename: [{ from: BUILD, to: "ghost" }] }, "rename[0].to"],
    ["an unbound role update", { update: [{ roleId: SPEC, writes: [] }] }, "update[0].roleId"],
  ];

  test.each(rejections)("%s changes nothing and names the field", (_name, batch, field) =>
    rejectsWithoutChange(editWorkflowRoles, batch, field),
  );
});

describe("editWorkflowAutopilot", () => {
  test("a new signal can name a new automation of the same batch", () => {
    const document = flow();
    const outcome = editWorkflowAutopilot(document, {
      automations: { add: [{ label: "Start fix", startMode: "fresh" }] },
      signals: { add: [{ label: "Spec done", automations: ["start_fix"] }] },
    });
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    const withAutomation = addAutomation(document, "Start fix").document;
    expect(outcome.document.definition.automations).toEqual([
      { ...withAutomation.definition.automations[0]!, startMode: "fresh" },
    ]);
    expect(outcome.document.definition.signals).toEqual([
      {
        ...addSignal(document, "Spec done").document.definition.signals[0]!,
        automations: ["start_fix"],
      },
    ]);
    expect(outcome.summary.added).toEqual([
      { part: "signals", id: "spec_done" },
      { part: "automations", id: "start_fix" },
    ]);
  });

  test("an automation rename changes the signals that name it", () => {
    const start = editWorkflowAutopilot(flow(), {
      automations: { add: [{ id: "go", label: "Go" }] },
      signals: { add: [{ id: "done", label: "Done", automations: ["go"] }] },
    });
    if (!start.ok) throw new Error(start.message);
    const outcome = editWorkflowAutopilot(start.document, {
      automations: { rename: [{ from: "go", to: "run" }] },
    });
    if (!outcome.ok) throw new Error(outcome.message);
    expect(outcome.document.definition.automations.map(({ id }) => id)).toEqual(["run"]);
    expect(outcome.document.definition.signals[0]?.automations).toEqual(["run"]);
  });

  const rejections: [string, WorkflowAutopilotEdit, string][] = [
    [
      "an unknown signal",
      { signals: { update: [{ id: "nope", label: "x" }] } },
      "signals.update[0].id",
    ],
    [
      "a taken automation ID",
      {
        automations: {
          add: [
            { id: "a", label: "A" },
            { id: "a", label: "B" },
          ],
        },
      },
      "automations.add[1].id",
    ],
  ];

  test.each(rejections)("%s changes nothing and names the field", (_name, batch, field) =>
    rejectsWithoutChange(editWorkflowAutopilot, batch, field),
  );
});
