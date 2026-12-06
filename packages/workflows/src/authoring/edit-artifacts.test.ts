import { describe, expect, test } from "bun:test";
import type { WorkflowDocument } from "@openducktor/contracts";
import { newWorkflowDocument } from "../library/documents";
import {
  addArtifact,
  addVerdict,
  updateDefinition,
  withBuiltinStateFields,
} from "./document-edits";
import { editWorkflowArtifacts, type WorkflowArtifactsEdit } from "./edit-artifacts";

/** A spec document, and a QA review whose verdict a step condition reads. */
const flow = (): WorkflowDocument => {
  let document = addArtifact(newWorkflowDocument("flow", "Flow"), "Spec", "document").document;
  document = addArtifact(document, "QA report", "review").document;
  return updateDefinition(document, (definition) => ({
    ...definition,
    steps: [
      {
        id: "ship",
        label: "Ship",
        kind: "human",
        inputs: ["qa_report"],
        outputs: [],
        requiredWhen: true,
        availableWhen: { artifact: "qa_report", verdict: "approved" },
        completedWhen: false,
      },
    ],
  }));
};

const edited = (document: WorkflowDocument, batch: WorkflowArtifactsEdit) => {
  const outcome = editWorkflowArtifacts(document, batch);
  if (!outcome.ok) throw new Error(`${outcome.field}: ${outcome.message}`);
  return outcome;
};

const review = (document: WorkflowDocument, id: string) => {
  const artifact = document.definition.artifacts.find((item) => item.id === id);
  return artifact?.kind === "review" ? artifact : undefined;
};

describe("editWorkflowArtifacts", () => {
  test("a new review gets a passing verdict with its own transition, as in the editor", () => {
    const document = flow();
    const { document: next, summary } = edited(document, {
      add: [{ label: "Code review", kind: "review", shortLabel: "Review" }],
    });
    const expected = addArtifact(document, "Code review", "review").document;
    expect(next.definition.events).toEqual(expected.definition.events);
    expect(next.definition.artifacts.at(-1)).toEqual({
      ...expected.definition.artifacts.at(-1)!,
      shortLabel: "Review",
    });
    expect(summary.added).toEqual([
      { part: "artifacts", id: "code_review" },
      { part: "transitions", id: "code_review_approved" },
      { part: "verdicts", id: "code_review/approved" },
    ]);
  });

  test("a verdict without a transition gets one, and a verdict with a transition reuses it", () => {
    const document = flow();
    const { document: next } = edited(document, {
      verdicts: {
        add: [
          { artifactId: "qa_report" },
          {
            artifactId: "qa_report",
            label: "Blocked",
            passes: false,
            eventId: "qa_report_approved",
          },
        ],
      },
    });
    expect(next.definition.events).toEqual(
      withBuiltinStateFields(addVerdict(document, "qa_report").document).definition.events,
    );
    expect(review(next, "qa_report")?.verdicts).toEqual([
      { id: "approved", label: "Approved", passes: true, eventId: "qa_report_approved" },
      { id: "rejected", label: "Rejected", passes: false, eventId: "qa_report_rejected" },
      { id: "blocked", label: "Blocked", passes: false, eventId: "qa_report_approved" },
    ]);
  });

  test("artifact and verdict renames change every reference", () => {
    const { document, summary } = edited(flow(), {
      rename: [{ from: "qa_report", to: "qa" }],
      verdicts: { rename: [{ artifactId: "qa", from: "approved", to: "pass" }] },
    });
    expect(document.definition.steps[0]).toMatchObject({
      inputs: ["qa"],
      availableWhen: { artifact: "qa", verdict: "pass" },
    });
    expect(summary.renamed).toEqual([
      { from: { part: "artifacts", id: "qa_report" }, to: { part: "artifacts", id: "qa" } },
      {
        from: { part: "verdicts", id: "qa_report/approved" },
        to: { part: "verdicts", id: "qa/pass" },
      },
    ]);
  });

  test("document fields update, and null removes them", () => {
    const start = edited(flow(), {
      update: [{ id: "spec", saveEventId: "spec_saved", placeholder: "Write here" }],
    }).document;
    const { document } = edited(start, { update: [{ id: "spec", placeholder: null }] });
    expect(document.definition.artifacts[0]).toEqual({
      id: "spec",
      label: "Spec",
      kind: "document",
      saveEventId: "spec_saved",
    });
  });

  test("a removed verdict leaves its transition, as in the editor", () => {
    const start = edited(flow(), { verdicts: { add: [{ artifactId: "qa_report" }] } }).document;
    const { document, summary } = edited(start, {
      verdicts: { remove: [{ artifactId: "qa_report", id: "rejected" }] },
    });
    expect(document.definition.events.map(({ id }) => id)).toContain("qa_report_rejected");
    expect(summary.removed).toEqual([{ part: "verdicts", id: "qa_report/rejected" }]);
  });

  const rejections: [string, WorkflowArtifactsEdit, string][] = [
    [
      "a document field on a review",
      { update: [{ id: "qa_report", placeholder: "x" }] },
      "update[0].placeholder",
    ],
    [
      "a verdict of a document",
      { verdicts: { add: [{ artifactId: "spec" }] } },
      "verdicts.add[0].artifactId",
    ],
    [
      "the removal of the last verdict",
      { verdicts: { remove: [{ artifactId: "qa_report", id: "approved" }] } },
      "verdicts.remove[0]",
    ],
    [
      "a taken verdict ID",
      { verdicts: { add: [{ artifactId: "qa_report", id: "approved" }] } },
      "verdicts.add[0].id",
    ],
    ["an unknown artifact", { remove: ["nope"] }, "remove[0]"],
  ];

  test.each(rejections)("%s changes nothing and names the field", (_name, batch, field) => {
    const document = flow();
    const before = structuredClone(document);
    const outcome = editWorkflowArtifacts(document, batch);
    expect(outcome.ok).toBe(false);
    if (!outcome.ok) expect(outcome.field).toBe(field);
    expect(document).toEqual(before);
  });
});
