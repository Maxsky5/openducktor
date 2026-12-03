import { describe, expect, test } from "bun:test";
import type { WorkflowDocument } from "@openducktor/contracts";
import { BUILTIN_ROLES } from "../builtin";
import { newWorkflowDocument } from "../library/documents";
import {
  addLaunchAction,
  addStep,
  renameLaunchAction,
  withBuiltinStateFields,
} from "./document-edits";
import type { WorkflowDraftEditContext } from "./draft-edit-batch";
import { editWorkflowSteps, type WorkflowStepsEdit } from "./edit-steps";

const CONTEXT: WorkflowDraftEditContext = { roles: BUILTIN_ROLES, otherWorkflows: [] };
const [SPEC, BUILD] = [BUILTIN_ROLES[0]!.id, BUILTIN_ROLES[2]!.id];

/** An agent step Fix with one launch action, and a human step Check. */
const flow = (): WorkflowDocument => {
  const document = addStep(newWorkflowDocument("flow", "Flow"), "Fix", {
    kind: "agent",
    roleId: BUILD,
  }).document;
  return addStep(document, "Check", { kind: "human" }).document;
};

const edited = (document: WorkflowDocument, batch: WorkflowStepsEdit) => {
  const outcome = editWorkflowSteps(document, batch, CONTEXT);
  if (!outcome.ok) throw new Error(`${outcome.field}: ${outcome.message}`);
  return outcome;
};

const launchesOf = (document: WorkflowDocument, stepId: string) => {
  const step = document.definition.steps.find(({ id }) => id === stepId);
  return step?.kind === "agent" ? step.launchActions : [];
};

describe("editWorkflowSteps", () => {
  test("a new agent step binds its role and gets a launch action and its prompt, as in the editor", () => {
    const document = flow();
    const { document: next, summary } = edited(document, {
      add: [{ label: "Write spec", kind: "agent", roleId: SPEC }],
    });
    expect(next).toEqual(
      withBuiltinStateFields(
        addStep(document, "Write spec", { kind: "agent", roleId: SPEC }).document,
      ),
    );
    expect(summary.added).toEqual([
      { part: "roles", id: SPEC },
      { part: "steps", id: "write_spec" },
      { part: "launches", id: "write_spec/start_write_spec" },
      { part: "prompts", id: "messages.start_write_spec" },
    ]);
  });

  test("an update sets fields, binds a new catalog role, and null removes an optional field", () => {
    const start = edited(flow(), {
      update: [{ id: "fix", startEventId: "start", outputs: ["patch"] }],
    }).document;
    const { document } = edited(start, {
      update: [{ id: "fix", roleId: SPEC, startEventId: null }],
    });
    expect(document.definition.roles.map(({ id }) => id)).toEqual([BUILD, SPEC]);
    expect(document.definition.steps[0]).toMatchObject({ roleId: SPEC, outputs: ["patch"] });
    expect(document.definition.steps[0]).not.toHaveProperty("startEventId");
  });

  test("steps reorder, and launch actions add, rename, reorder, and keep their prompt name", () => {
    const document = flow();
    const { document: next, summary } = edited(document, {
      order: ["check", "fix"],
      launchActions: {
        add: [{ stepId: "fix", label: "Continue fix", startModes: ["fresh", "reuse"] }],
        update: [{ id: "start_fix", label: "Begin fix" }],
        rename: [{ from: "continue_fix", to: "resume_fix" }],
        order: [{ stepId: "fix", order: ["resume_fix", "start_fix"] }],
      },
    });
    let expected = addLaunchAction(document, "fix", "Continue fix");
    expected = renameLaunchAction(expected, "start_fix", "Begin fix");
    expect(next.prompts).toEqual(expected.prompts);
    expect(next.definition.steps.map(({ id }) => id)).toEqual(["check", "fix"]);
    expect(launchesOf(next, "fix").map(({ id, label }) => [id, label])).toEqual([
      ["resume_fix", "Continue fix"],
      ["start_fix", "Begin fix"],
    ]);
    expect(launchesOf(next, "fix")[0]!.startModes).toEqual(["fresh", "reuse"]);
    expect(summary).toEqual({
      added: [
        { part: "launches", id: "fix/resume_fix" },
        { part: "prompts", id: "messages.continue_fix" },
      ],
      updated: [{ part: "launches", id: "fix/start_fix" }],
      renamed: [],
      removed: [],
      reordered: ["steps", "launches"],
    });
  });

  test("launch order rules replace the current rules", () => {
    const launchOrder = [{ when: true, pullRequest: true, order: ["pull_request", "start_fix"] }];
    const { document, summary } = edited(flow(), { launchOrder });
    expect(document.definition.launchOrder).toEqual(launchOrder);
    expect(summary.added).toEqual([{ part: "launch_order", id: "rule[0]" }]);
  });

  test("a step rename renames the references of its launch actions", () => {
    const { summary } = edited(flow(), { rename: [{ from: "fix", to: "repair" }] });
    expect(summary.renamed).toEqual([
      { from: { part: "steps", id: "fix" }, to: { part: "steps", id: "repair" } },
      {
        from: { part: "launches", id: "fix/start_fix" },
        to: { part: "launches", id: "repair/start_fix" },
      },
    ]);
  });

  test("a removed step leaves its prompts and its role binding, as in the editor", () => {
    const { document, summary } = edited(flow(), { remove: ["fix"] });
    expect(document.prompts.map(({ id }) => id)).toContain("messages.start_fix");
    expect(document.definition.roles.map(({ id }) => id)).toEqual([BUILD]);
    expect(summary.removed).toEqual([
      { part: "steps", id: "fix" },
      { part: "launches", id: "fix/start_fix" },
    ]);
  });

  const rejections: [string, WorkflowStepsEdit, string][] = [
    ["an agent step without a role", { add: [{ label: "Go", kind: "agent" }] }, "add[0].roleId"],
    [
      "an unknown catalog role",
      { add: [{ label: "Go", kind: "agent", roleId: "ghost" }] },
      "add[0].roleId",
    ],
    ["a role on a human step", { update: [{ id: "check", roleId: SPEC }] }, "update[0].roleId"],
    ["an order without a step", { order: ["fix"] }, "order"],
    [
      "a launch action on a human step",
      { launchActions: { add: [{ stepId: "check", label: "Go" }] } },
      "launchActions.add[0].stepId",
    ],
    [
      "the removal of the last launch action",
      { launchActions: { remove: ["start_fix"] } },
      "launchActions.remove[0]",
    ],
    [
      "a prompt link without the message prefix",
      {
        launchActions: {
          update: [{ id: "start_fix", template: { kind: "kickoff", id: "kickoff" } }],
        },
      },
      "launchActions.update[0].template.id",
    ],
  ];

  test.each(rejections)("%s changes nothing and names the field", (_name, batch, field) => {
    const document = flow();
    const before = structuredClone(document);
    const outcome = editWorkflowSteps(document, batch, CONTEXT);
    expect(outcome.ok).toBe(false);
    if (!outcome.ok) expect(outcome.field).toBe(field);
    expect(document).toEqual(before);
  });
});
