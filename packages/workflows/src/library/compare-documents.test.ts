import { describe, expect, test } from "bun:test";
import {
  workflowDraftComparisonSchema,
  type WorkflowDocument,
  type WorkflowPartChanges,
  type WorkflowVersionDocument,
} from "@openducktor/contracts";
import { reviewTaskDocument } from "../../test-support/review-task-workflow";
import { compareWorkflowDocuments } from "./compare-documents";
import { definitionOfDocument, nextVersionPrompts } from "./documents";

const publishedVersion = (document: WorkflowDocument): WorkflowVersionDocument => ({
  definition: definitionOfDocument(document, 3),
  prompts: nextVersionPrompts(document.prompts, []),
  layout: structuredClone(document.layout),
});

/** The changes of a draft that differs from version 3 by the edit. */
const changesAfter = (edit: (draft: WorkflowDocument) => void): WorkflowPartChanges[] => {
  const draft = reviewTaskDocument();
  const version = publishedVersion(draft);
  edit(draft);
  const comparison = compareWorkflowDocuments(draft, version);
  // The host sends the comparison through the strict tool result schema.
  expect(workflowDraftComparisonSchema.parse(comparison)).toEqual(comparison);
  if (comparison.outcome !== "compared") throw new Error("The draft has a published version.");
  expect(comparison.version).toBe(3);
  return comparison.changes;
};

const part = (
  name: WorkflowPartChanges["part"],
  changes: Partial<Omit<WorkflowPartChanges, "part">>,
): WorkflowPartChanges => ({
  part: name,
  added: [],
  removed: [],
  updated: [],
  orderChanged: false,
  ...changes,
});

const find = <Value extends { readonly id: string }>(values: Value[], id: string): Value => {
  const value = values.find((candidate) => candidate.id === id);
  if (!value) throw new Error(`The review workflow has no "${id}".`);
  return value;
};

describe("compareWorkflowDocuments", () => {
  test("a workflow without a published version reports that the whole draft is new", () => {
    expect(compareWorkflowDocuments(reviewTaskDocument(), null)).toEqual({
      outcome: "unpublished",
    });
  });

  test("the canvas layout, key order, and built-in shared state fields do not count", () => {
    const changes = changesAfter((draft) => {
      draft.layout.states.writing = { x: 40, y: 80 };
      const writing = find(draft.definition.states, "writing");
      find(draft.definition.states, "open").label = "Old backlog";
      draft.definition.states[1] = {
        studioRole: writing.studioRole,
        label: writing.label,
        id: "writing",
      };
    });
    expect(changes).toEqual([]);
  });

  test.each<{
    name: string;
    edit: (draft: WorkflowDocument) => void;
    changes: WorkflowPartChanges[];
  }>([
    {
      name: "workflow metadata",
      edit: ({ definition }) => {
        definition.label = "Editorial flow";
        definition.defaultIssueType = "bug";
        definition.pullRequestRoles = ["writer"];
      },
      changes: [
        part("workflow", {
          updated: [
            {
              id: "review",
              fields: [
                { field: "label", before: "Review", after: "Editorial flow" },
                { field: "defaultIssueType", before: null, after: "bug" },
                { field: "pullRequestRoles" },
              ],
            },
          ],
        }),
      ],
    },
    {
      name: "issue types",
      edit: ({ definition }) => {
        find(definition.issueTypes, "bug").label = "Bug fix";
        definition.issueTypes.push({ id: "task", label: "Task" });
      },
      changes: [
        part("issue_types", {
          added: ["task"],
          updated: [{ id: "bug", fields: [{ field: "label", before: "Fix", after: "Bug fix" }] }],
        }),
      ],
    },
    {
      name: "states and board order",
      edit: ({ definition }) => {
        find(definition.states, "writing").label = "Drafting";
        const reviewing = definition.states.splice(3, 1);
        definition.states.splice(4, 0, ...reviewing, { id: "archived", label: "Archived" });
      },
      changes: [
        part("states", {
          added: ["archived"],
          updated: [
            { id: "writing", fields: [{ field: "label", before: "Writing", after: "Drafting" }] },
          ],
          orderChanged: true,
        }),
      ],
    },
    {
      name: "transitions",
      edit: ({ definition }) => {
        find(definition.events, "hold").guards.push({ id: "drafted", when: true });
        definition.events = definition.events.filter(({ id }) => id !== "pause-writing");
      },
      changes: [
        part("transitions", {
          removed: ["pause-writing"],
          updated: [{ id: "hold", fields: [{ field: "guards" }] }],
        }),
      ],
    },
    {
      name: "a button kind",
      edit: ({ definition }) => {
        const index = definition.actions.findIndex(({ id }) => id === "hold");
        definition.actions[index] = {
          id: "hold",
          kind: "view",
          label: "Hold",
          availableWhen: { stateIn: ["approval"] },
        };
      },
      changes: [
        part("buttons", {
          updated: [
            {
              id: "hold",
              fields: [
                { field: "kind", before: "event", after: "view" },
                { field: "eventId", before: "hold", after: null },
              ],
            },
          ],
        }),
      ],
    },
    {
      name: "button order and priority",
      edit: ({ definition }) => {
        definition.actionOrder[0]?.actions.reverse();
        definition.actionPriority.push({ when: true, actions: ["hold"] });
      },
      changes: [
        part("button_order", { updated: [{ id: "rule[0]", fields: [{ field: "actions" }] }] }),
        part("button_priority", { added: ["rule[0]"] }),
      ],
    },
    {
      name: "steps and step order",
      edit: ({ definition }) => {
        definition.steps.reverse();
        find(definition.steps, "edit").label = "Reviewer";
      },
      changes: [
        part("steps", {
          updated: [
            { id: "edit", fields: [{ field: "label", before: "Editor", after: "Reviewer" }] },
          ],
          orderChanged: true,
        }),
      ],
    },
    {
      name: "launches and their order in a step",
      edit: ({ definition }) => {
        const write = find(definition.steps, "write");
        const edit = find(definition.steps, "edit");
        if (write.kind !== "agent" || edit.kind !== "agent")
          throw new Error("Agent steps expected.");
        write.launchActions.reverse();
        find(write.launchActions, "write_start").label = "Write";
        edit.launchActions.push({
          ...structuredClone(find(edit.launchActions, "edit_review")),
          id: "edit_recheck",
        });
      },
      changes: [
        part("launches", {
          added: ["edit/edit_recheck"],
          updated: [
            {
              id: "write/write_start",
              fields: [{ field: "label", before: "Start writing", after: "Write" }],
            },
          ],
          orderChanged: true,
        }),
      ],
    },
    {
      name: "launch order rules",
      edit: ({ definition }) => {
        definition.launchOrder.push({ when: true, pullRequest: true, order: ["pull_request"] });
      },
      changes: [part("launch_order", { added: ["rule[0]"] })],
    },
    {
      name: "artifacts and verdicts",
      edit: ({ definition }) => {
        find(definition.artifacts, "draft").shortLabel = "Text";
        const review = find(definition.artifacts, "review");
        if (review.kind !== "review") throw new Error("A review artifact expected.");
        find(review.verdicts, "accept").label = "Approved";
        review.verdicts.push({ id: "reject", label: "Reject", passes: false, eventId: "hold" });
      },
      changes: [
        part("artifacts", {
          updated: [
            { id: "draft", fields: [{ field: "shortLabel", before: null, after: "Text" }] },
          ],
        }),
        part("verdicts", {
          added: ["review/reject"],
          updated: [
            {
              id: "review/accept",
              fields: [{ field: "label", before: "Accepted", after: "Approved" }],
            },
          ],
        }),
      ],
    },
    {
      name: "bound roles",
      edit: ({ definition }) => {
        find(definition.roles, "writer").writes.push("review");
      },
      changes: [part("roles", { updated: [{ id: "writer", fields: [{ field: "writes" }] }] })],
    },
    {
      name: "prompts, with a long template shown by its field name only",
      edit: (draft) => {
        const prompt = find(draft.prompts, "messages.write_start");
        prompt.label = "Write start";
        prompt.template = `${"Write the draft and check each source before you save it. ".repeat(2)}{{task.id}}`;
      },
      changes: [
        part("prompts", {
          updated: [
            {
              id: "messages.write_start",
              fields: [
                { field: "label", before: "messages.write_start", after: "Write start" },
                { field: "template" },
              ],
            },
          ],
        }),
      ],
    },
    {
      name: "Autopilot signals and automations",
      edit: ({ definition }) => {
        find(definition.signals, "reviewAccepted").description = "Runs on an accepted review.";
        definition.automations = definition.automations.filter(({ id }) => id !== "startRevision");
      },
      changes: [
        part("signals", {
          updated: [
            {
              id: "reviewAccepted",
              fields: [
                {
                  field: "description",
                  before: "Runs when an editor accepts the draft.",
                  after: "Runs on an accepted review.",
                },
              ],
            },
          ],
        }),
        part("automations", { removed: ["startRevision"] }),
      ],
    },
  ])("reports changed $name", ({ edit, changes }) => {
    expect(changesAfter(edit)).toEqual(changes);
  });
});
