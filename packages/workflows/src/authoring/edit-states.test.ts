import { describe, expect, test } from "bun:test";
import type { CompiledWorkflowDefinition, WorkflowDocument } from "@openducktor/contracts";
import { BUILTIN_ROLES } from "../builtin";
import { newWorkflowDocument } from "../library/documents";
import { addBoardButton, addEvent, addState, newStateNotification } from "./create-elements";
import { updateDefinition, withBuiltinStateFields } from "./document-edits";
import type { WorkflowDraftEditContext } from "./draft-edit-batch";
import { editWorkflowStates, type WorkflowStatesEdit } from "./edit-states";

const CONTEXT: WorkflowDraftEditContext = { roles: BUILTIN_ROLES, otherWorkflows: [] };

/** Backlog, Triage, Fixing, Done, with a transition and its button from Triage to Fixing. */
const flow = (): WorkflowDocument => {
  let document = addState(newWorkflowDocument("flow", "Flow"), "Triage").document;
  document = addState(document, "Fixing").document;
  const created = addEvent(document, "triage", "fixing", "start fixing");
  const event = created.document.definition.events.at(-1)!;
  document = addBoardButton(created.document, event);
  return updateDefinition(document, (definition) => ({
    ...definition,
    actionOrder: [{ when: true, actions: [definition.actions[0]!.id] }],
  }));
};

const edited = (document: WorkflowDocument, batch: WorkflowStatesEdit) => {
  const outcome = editWorkflowStates(document, batch, CONTEXT);
  if (!outcome.ok) throw new Error(`${outcome.field}: ${outcome.message}`);
  return outcome;
};

const stateIds = (document: WorkflowDocument) => document.definition.states.map(({ id }) => id);

describe("editWorkflowStates", () => {
  test("a new state gets the ID, place, and tone that the editor gives it", () => {
    const document = flow();
    const { document: next, summary } = edited(document, { add: [{ label: "In review" }] });
    expect(next).toEqual(withBuiltinStateFields(addState(document, "In review").document));
    expect(stateIds(next)).toEqual(["open", "triage", "fixing", "in_review", "closed"]);
    expect(summary).toEqual({
      added: [{ part: "states", id: "in_review" }],
      updated: [],
      renamed: [],
      removed: [],
      reordered: [],
    });
  });

  test("a new state copies the look of the same state ID in another workflow", () => {
    const other: CompiledWorkflowDefinition = {
      schemaVersion: 1,
      revision: 1,
      facts: [],
      ...updateDefinition(newWorkflowDocument("other", "Other"), (definition) => ({
        ...definition,
        states: [...definition.states, { id: "triage", label: "Sorting", tone: "warning" }],
      })).definition,
    };
    const document = newWorkflowDocument("flow", "Flow");
    const outcome = editWorkflowStates(
      document,
      { add: [{ label: "Triage" }] },
      { ...CONTEXT, otherWorkflows: [other] },
    );
    expect(outcome.ok && outcome.document.definition.states[1]).toEqual({
      id: "triage",
      label: "Sorting",
      tone: "warning",
    });
  });

  test("a requested ID and fields apply, and a notification starts from the editor defaults", () => {
    const { document } = edited(flow(), {
      add: [
        {
          id: "review",
          label: "Review",
          tone: "review",
          mergeDetection: true,
          notification: { title: "Ready", defaultSetting: { sound: "none" } },
        },
      ],
    });
    const state = document.definition.states.find(({ id }) => id === "review");
    const defaults = newStateNotification({ id: "review", label: "Review" });
    expect(state).toEqual({
      id: "review",
      label: "Review",
      tone: "review",
      mergeDetection: true,
      notification: {
        ...defaults,
        title: "Ready",
        defaultSetting: { ...defaults.defaultSetting, sound: "none" },
      },
    });
  });

  test("a state ID of the built-in workflow takes its built-in name before its notification", () => {
    const { document } = edited(flow(), {
      add: [{ id: "blocked", label: "Waiting", notification: {} }],
    });
    const state = document.definition.states.find(({ id }) => id === "blocked");
    expect(state?.label).toBe("Blocked needs input");
    expect(state?.notification).toMatchObject({
      kind: "workflow.blocked",
      label: "Blocked needs input",
      defaultSetting: { enabled: true, target: "both", sound: "bloom" },
    });
  });

  test("an update sets fields, and null removes an optional field or the notification", () => {
    const start = edited(flow(), {
      update: [{ id: "triage", title: "Triage board", notification: { title: "Sort it" } }],
    }).document;
    const { document, summary } = edited(start, {
      update: [{ id: "triage", title: null, notification: null, historyLatest: true }],
    });
    expect(document.definition.states[1]).toEqual({
      id: "triage",
      label: "Triage",
      tone: "pending",
      historyLatest: true,
    });
    expect(summary.updated).toEqual([{ part: "states", id: "triage" }]);
  });

  test("a rename changes every reference and is reported against the first ID", () => {
    const { document, summary } = edited(flow(), {
      rename: [{ from: "fixing", to: "fix" }],
    });
    expect(stateIds(document)).toContain("fix");
    expect(document.definition.events[0]!.outcomes[0]!.to).toBe("fix");
    expect(summary.renamed).toEqual([
      { from: { part: "states", id: "fixing" }, to: { part: "states", id: "fix" } },
    ]);
  });

  test("a removed state takes the transitions that only it uses and their buttons", () => {
    const document = flow();
    const [event] = document.definition.events;
    const [button] = document.definition.actions;
    const { document: next, summary } = edited(document, { remove: ["fixing"] });
    expect(next.definition.events).toEqual([]);
    expect(next.definition.actions).toEqual([]);
    expect(next.definition.actionOrder).toEqual([{ when: true, actions: [] }]);
    expect(summary.removed).toEqual([
      { part: "states", id: "fixing" },
      { part: "buttons", id: button!.id },
      { part: "transitions", id: event!.id },
    ]);
  });

  test("an order moves the other states and keeps open first and closed last", () => {
    const { document, summary } = edited(flow(), { order: ["fixing", "triage"] });
    expect(stateIds(document)).toEqual(["open", "fixing", "triage", "closed"]);
    expect(summary.reordered).toEqual(["states"]);
  });

  test("add, update, rename, and remove apply in this order in one batch", () => {
    const { document, summary } = edited(flow(), {
      add: [{ label: "Review" }],
      update: [{ id: "review", tone: "info" }],
      rename: [{ from: "review", to: "qa" }],
      remove: ["triage"],
      order: ["qa", "fixing"],
    });
    expect(stateIds(document)).toEqual(["open", "qa", "fixing", "closed"]);
    expect(summary.added).toEqual([{ part: "states", id: "qa" }]);
    // The transition that only leaves Triage goes with it.
    expect(summary.removed).toEqual([
      { part: "states", id: "triage" },
      { part: "buttons", id: "move_to_fixing" },
      { part: "transitions", id: "start_fixing" },
    ]);
  });

  const rejections: [string, WorkflowStatesEdit, string][] = [
    ["an unknown state", { update: [{ id: "nope", label: "Nope" }] }, "update[0].id"],
    ["a core state removal", { remove: ["open"] }, "remove[0]"],
    ["a core state rename", { rename: [{ from: "closed", to: "done" }] }, "rename[0].from"],
    ["a taken new ID", { add: [{ id: "triage", label: "Again" }] }, "add[0].id"],
    ["a taken rename ID", { rename: [{ from: "triage", to: "fixing" }] }, "rename[0].to"],
    ["an ID with spaces", { add: [{ id: " review", label: "Review" }] }, "add[0].id"],
    ["an order without a state", { order: ["triage"] }, "order"],
    ["an order with a core state", { order: ["open", "triage", "fixing"] }, "order[0]"],
    ["a state named twice in an order", { order: ["triage", "triage"] }, "order[1]"],
    [
      "an invalid notification kind",
      // SAFETY: the test sends a kind that the input schema rejects, as a host call could.
      { update: [{ id: "triage", notification: { kind: "task.moved" as `workflow.${string}` } }] },
      "update[0].notification.kind",
    ],
    [
      "a later failure in the batch",
      { add: [{ label: "Review" }], remove: ["closed"] },
      "remove[0]",
    ],
  ];

  test.each(rejections)("%s changes nothing and names the field", (_name, batch, field) => {
    const document = flow();
    const before = structuredClone(document);
    const outcome = editWorkflowStates(document, batch, CONTEXT);
    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    expect(outcome.field).toBe(field);
    expect(outcome.message.length).toBeGreaterThan(20);
    expect(document).toEqual(before);
  });
});
