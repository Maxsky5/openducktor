import { describe, expect, test } from "bun:test";
import type { WorkflowDocument } from "@openducktor/contracts";
import { BUILTIN_ROLES } from "../builtin";
import { newWorkflowDocument } from "../library/documents";
import { addAction, addEvent, addState, withActionKind } from "./create-elements";
import { addStep, withBuiltinStateFields } from "./document-edits";
import { editWorkflowButtons, type WorkflowButtonsEdit } from "./edit-buttons";

const ROLE = BUILTIN_ROLES[0]!.id;

/** Backlog, Fixing, Done, a transition to Fixing, an agent step, and a button that moves the task. */
const flow = (): WorkflowDocument => {
  let document = addState(newWorkflowDocument("flow", "Flow"), "Fixing").document;
  document = addEvent(document, "open", "fixing", "start").document;
  document = addStep(document, "Fix", { kind: "agent", roleId: ROLE }).document;
  return addAction(document, "Start", "event").document;
};

const edited = (document: WorkflowDocument, batch: WorkflowButtonsEdit) => {
  const outcome = editWorkflowButtons(document, batch);
  if (!outcome.ok) throw new Error(`${outcome.field}: ${outcome.message}`);
  return outcome;
};

describe("editWorkflowButtons", () => {
  test("a new button gets the ID and the free references that the editor gives it", () => {
    const document = flow();
    const { document: next, summary } = edited(document, {
      add: [{ label: "Fix now", kind: "session" }],
    });
    expect(next).toEqual(
      withBuiltinStateFields(addAction(document, "Fix now", "session").document),
    );
    expect(next.definition.actions[1]).toMatchObject({
      id: "fix_now",
      launchActionIds: ["start_fix"],
      stepId: "fix",
    });
    expect(summary.added).toEqual([{ part: "buttons", id: "fix_now" }]);
  });

  test("a new kind keeps the shared fields, as the editor converts a button", () => {
    const start = edited(flow(), {
      update: [{ id: "start", description: "Starts the fix.", icon: "open" }],
    }).document;
    const { document } = edited(start, { update: [{ id: "start", kind: "view" }] });
    expect(document).toEqual(withBuiltinStateFields(withActionKind(start, "start", "view")));
    expect(document.definition.actions[0]).toEqual({
      id: "start",
      label: "Start",
      kind: "view",
      availableWhen: true,
      description: "Starts the fix.",
      icon: "open",
    });
  });

  test("session launch actions set the step, and an empty event launch list goes", () => {
    const { document } = edited(flow(), {
      add: [{ id: "resume", label: "Resume", kind: "session", launchActionIds: ["start_fix"] }],
      update: [{ id: "start", launchActionIds: [] }],
    });
    expect(document.definition.actions).toEqual([
      { id: "start", label: "Start", kind: "event", eventId: "start", availableWhen: true },
      {
        id: "resume",
        label: "Resume",
        kind: "session",
        availableWhen: true,
        launchActionIds: ["start_fix"],
        stepId: "fix",
      },
    ]);
  });

  test("order and priority rules replace the current rules, reported rule by rule", () => {
    const start = edited(flow(), { actionOrder: [{ when: true, actions: [] }] }).document;
    const rules = [
      { when: true, actions: ["start"] },
      { when: true, actions: [] },
    ];
    const { document, summary } = edited(start, { actionOrder: rules, actionPriority: [] });
    expect(document.definition.actionOrder).toEqual(rules);
    expect(summary.updated).toEqual([{ part: "button_order", id: "rule[0]" }]);
    expect(summary.added).toEqual([{ part: "button_order", id: "rule[1]" }]);
  });

  test("a removed button leaves its references, as in the editor", () => {
    const start = edited(flow(), { actionOrder: [{ when: true, actions: ["start"] }] }).document;
    const { document } = edited(start, { remove: ["start"] });
    expect(document.definition.actions).toEqual([]);
    expect(document.definition.actionOrder).toEqual([{ when: true, actions: ["start"] }]);
  });

  const rejections: [string, WorkflowButtonsEdit, string][] = [
    [
      "a field of another kind",
      { update: [{ id: "start", target: "task_details" }] },
      "update[0].target",
    ],
    [
      "a transition on an approval button",
      { add: [{ label: "Approve", kind: "approval", eventId: "start" }] },
      "add[0].eventId",
    ],
    [
      "a session button without launch actions",
      { update: [{ id: "start", kind: "session", launchActionIds: null }] },
      "update[0].launchActionIds",
    ],
    ["an unknown button", { update: [{ id: "nope", label: "Nope" }] }, "update[0].id"],
  ];

  test.each(rejections)("%s changes nothing and names the field", (_name, batch, field) => {
    const document = flow();
    const before = structuredClone(document);
    const outcome = editWorkflowButtons(document, batch);
    expect(outcome.ok).toBe(false);
    if (!outcome.ok) expect(outcome.field).toBe(field);
    expect(document).toEqual(before);
  });
});
