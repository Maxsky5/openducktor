import { describe, expect, test } from "bun:test";
import type { WorkflowDocument } from "@openducktor/contracts";
import { newWorkflowDocument } from "../library/documents";
import { addBoardButton, addEvent, addState } from "./create-elements";
import { updateDefinition, withBuiltinStateFields } from "./document-edits";
import { editWorkflowTransitions, type WorkflowTransitionsEdit } from "./edit-transitions";

/** Backlog, Fixing, Done, with a transition to Fixing, its button, and a button rule. */
const flow = (): WorkflowDocument => {
  const withState = addState(newWorkflowDocument("flow", "Flow"), "Fixing").document;
  const created = addEvent(withState, "open", "fixing", "start");
  const document = addBoardButton(created.document, created.document.definition.events[0]!);
  return updateDefinition(document, (definition) => ({
    ...definition,
    actionPriority: [{ when: true, actions: [definition.actions[0]!.id] }],
  }));
};

const edited = (document: WorkflowDocument, batch: WorkflowTransitionsEdit) => {
  const outcome = editWorkflowTransitions(document, batch);
  if (!outcome.ok) throw new Error(`${outcome.field}: ${outcome.message}`);
  return outcome;
};

describe("editWorkflowTransitions", () => {
  test("a new transition gets the ID and name that the editor gives it", () => {
    const document = flow();
    const { document: next, summary } = edited(document, {
      add: [{ from: ["fixing"], outcomes: [{ when: true, to: "closed" }] }],
    });
    expect(next).toEqual(withBuiltinStateFields(addEvent(document, "fixing", "closed").document));
    expect(next.definition.events[1]).toMatchObject({ id: "move_to_done", label: "Move to Done" });
    expect(summary.added).toEqual([{ part: "transitions", id: "move_to_done" }]);
  });

  test("a label names the ID, and every field of the input applies", () => {
    const { document } = edited(flow(), {
      add: [
        {
          label: "Mark fixed",
          from: ["fixing", "open"],
          guards: [{ id: "has_spec", when: { artifact: "spec", present: true } }],
          outcomes: [
            { when: { stateIn: ["fixing"] }, to: "closed", signal: "fixed" },
            { when: true, to: null },
          ],
          agent: { roles: ["build"], description: "The fix is done.", note: "optional" },
        },
      ],
    });
    expect(document.definition.events[1]).toEqual({
      id: "mark_fixed",
      label: "Mark fixed",
      from: ["fixing", "open"],
      guards: [{ id: "has_spec", when: { artifact: "spec", present: true } }],
      outcomes: [
        { when: { stateIn: ["fixing"] }, to: "closed", signal: "fixed" },
        { when: true, to: null },
      ],
      agent: { roles: ["build"], description: "The fix is done.", note: "optional" },
    });
  });

  test("an update sets fields, and null removes the name and the agent settings", () => {
    const start = edited(flow(), {
      update: [
        {
          id: "start",
          effects: [{ id: "worktree.reset", clearsSessionsOf: ["build"] }],
          agent: { roles: ["spec"], description: "Start it.", note: "required" },
        },
      ],
    }).document;
    const { document, summary } = edited(start, {
      update: [{ id: "start", label: null, agent: null, from: ["open", "closed"] }],
    });
    expect(document.definition.events[0]).toEqual({
      id: "start",
      from: ["open", "closed"],
      guards: [],
      outcomes: [{ when: true, to: "fixing" }],
      effects: [{ id: "worktree.reset", clearsSessionsOf: ["build"] }],
    });
    expect(summary.updated).toEqual([{ part: "transitions", id: "start" }]);
  });

  test("a rename changes the buttons that send the transition", () => {
    const { document, summary } = edited(flow(), { rename: [{ from: "start", to: "begin" }] });
    expect(document.definition.actions[0]).toMatchObject({ kind: "event", eventId: "begin" });
    expect(summary.renamed).toEqual([
      { from: { part: "transitions", id: "start" }, to: { part: "transitions", id: "begin" } },
    ]);
  });

  test("a removed transition takes its event buttons out of the buttons and their rules", () => {
    const document = flow();
    const button = document.definition.actions[0]!.id;
    const { document: next, summary } = edited(document, { remove: ["start"] });
    expect(next.definition.actions).toEqual([]);
    expect(next.definition.actionPriority).toEqual([{ when: true, actions: [] }]);
    expect(summary.removed).toEqual([
      { part: "buttons", id: button },
      { part: "transitions", id: "start" },
    ]);
  });

  const rejections: [string, WorkflowTransitionsEdit, string][] = [
    ["an unknown transition", { remove: ["nope"] }, "remove[0]"],
    [
      "a taken new ID",
      { add: [{ id: "start", from: ["open"], outcomes: [{ when: true, to: null }] }] },
      "add[0].id",
    ],
    [
      "a transition without outcomes",
      { update: [{ id: "start", outcomes: [] }] },
      "update[0].outcomes",
    ],
    ["a transition without sources", { update: [{ id: "start", from: [] }] }, "update[0].from"],
  ];

  test.each(rejections)("%s changes nothing and names the field", (_name, batch, field) => {
    const document = flow();
    const before = structuredClone(document);
    const outcome = editWorkflowTransitions(document, batch);
    expect(outcome.ok).toBe(false);
    if (!outcome.ok) expect(outcome.field).toBe(field);
    expect(document).toEqual(before);
  });
});
