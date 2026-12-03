import { describe, expect, test } from "bun:test";
import type { WorkflowDocument } from "@openducktor/contracts";
import { BUILTIN_ROLES } from "../builtin";
import { builtinWorkflowDocument, newWorkflowDocument } from "../library/documents";
import { addMessagePrompt, addStep, deleteElement, withBuiltinStateFields } from "./document-edits";
import { editWorkflowPrompt, type WorkflowPromptEdit } from "./edit-workflow-prompt";

/** An agent step whose launch action uses the prompt `messages.start_fix`. */
const flow = (): WorkflowDocument =>
  addStep(newWorkflowDocument("flow", "Flow"), "Fix", {
    kind: "agent",
    roleId: BUILTIN_ROLES[2]!.id,
  }).document;

const edited = (document: WorkflowDocument, edit: WorkflowPromptEdit) => {
  const outcome = editWorkflowPrompt(document, edit);
  if (!outcome.ok) throw new Error(`${outcome.field}: ${outcome.message}`);
  return outcome;
};

const promptOf = (document: WorkflowDocument, id: string) =>
  document.prompts.find((prompt) => prompt.id === id);

describe("editWorkflowPrompt", () => {
  test("a message prompt from a label gets the ID and text that the editor gives it", () => {
    const document = flow();
    const { document: next, summary } = edited(document, { operation: "add", label: "Nudge" });
    expect(next).toEqual(withBuiltinStateFields(addMessagePrompt(document, "Nudge").document));
    expect(summary).toEqual({
      outcome: "added",
      promptId: "messages.nudge",
      prompt: { id: "messages.nudge", purpose: "message", label: "Nudge", description: "" },
    });
  });

  test("a requested message prompt ID and fields apply", () => {
    const { document } = edited(flow(), {
      operation: "add",
      promptId: "messages.review",
      label: "Review",
      requiredPlaceholders: ["task.id"],
      template: "Review {{task.id}}.",
    });
    expect(promptOf(document, "messages.review")).toEqual({
      id: "messages.review",
      purpose: "message",
      label: "Review",
      description: "",
      requiredPlaceholders: ["task.id"],
      template: "Review {{task.id}}.",
    });
  });

  test("a missing base prompt comes back with its built-in text", () => {
    const start = deleteElement(flow(), "prompt:workflow.rules");
    const { document } = edited(start, { operation: "add", promptId: "workflow.rules" });
    expect(promptOf(document, "workflow.rules")).toEqual(
      promptOf(builtinWorkflowDocument(), "workflow.rules"),
    );
  });

  test("an exact replacement changes one part of the template", () => {
    const { document } = edited(flow(), {
      operation: "update",
      promptId: "messages.start_fix",
      replace: { find: "Work on task", with: "Fix task" },
    });
    expect(promptOf(document, "messages.start_fix")?.template).toBe(
      "Fix task {{task.id}}: {{task.title}}.\n\n{{task.description}}",
    );
  });

  test("a rename changes the launch actions that use the prompt", () => {
    const { document, summary } = edited(flow(), {
      operation: "update",
      promptId: "messages.start_fix",
      newPromptId: "messages.fix",
      label: "Fix it",
    });
    const step = document.definition.steps[0];
    expect(step?.kind === "agent" && step.launchActions[0]!.template.id).toBe("messages.fix");
    expect(summary).toMatchObject({
      outcome: "updated",
      promptId: "messages.fix",
      previousPromptId: "messages.start_fix",
      prompt: { label: "Fix it" },
    });
  });

  test("a removal leaves the references, as in the editor", () => {
    const { document, summary } = edited(flow(), {
      operation: "remove",
      promptId: "messages.start_fix",
    });
    expect(promptOf(document, "messages.start_fix")).toBeUndefined();
    expect(summary).toEqual({ outcome: "removed", promptId: "messages.start_fix" });
  });

  const rejections: [string, WorkflowPromptEdit, string][] = [
    [
      "a replacement text that the template does not hold",
      {
        operation: "update",
        promptId: "messages.start_fix",
        replace: { find: "absent", with: "" },
      },
      "replace.find",
    ],
    [
      "a replacement text that the template holds twice",
      {
        operation: "update",
        promptId: "messages.start_fix",
        replace: { find: "{{task.", with: "" },
      },
      "replace.find",
    ],
    [
      "a template and a replacement",
      {
        operation: "update",
        promptId: "messages.start_fix",
        template: "x",
        replace: { find: "Work", with: "" },
      },
      "replace",
    ],
    [
      "an update without changes",
      { operation: "update", promptId: "messages.start_fix" },
      "operation",
    ],
    [
      "a base prompt rename",
      { operation: "update", promptId: "workflow.rules", newPromptId: "messages.rules" },
      "newPromptId",
    ],
    [
      "new required placeholders of a base prompt",
      { operation: "update", promptId: "workflow.rules", requiredPlaceholders: ["task.id"] },
      "requiredPlaceholders",
    ],
    [
      "an ID without the message prefix",
      { operation: "add", promptId: "review", label: "R" },
      "promptId",
    ],
    [
      "a base prompt that the draft has",
      { operation: "add", promptId: "workflow.rules" },
      "promptId",
    ],
    ["a message prompt without a label", { operation: "add" }, "label"],
    ["an unknown prompt", { operation: "remove", promptId: "messages.nope" }, "promptId"],
    [
      "a field that remove does not take",
      { operation: "remove", promptId: "messages.start_fix", label: "x" },
      "label",
    ],
  ];

  test.each(rejections)("%s changes nothing and names the field", (_name, edit, field) => {
    const document = flow();
    const before = structuredClone(document);
    const outcome = editWorkflowPrompt(document, edit);
    expect(outcome.ok).toBe(false);
    if (!outcome.ok) expect(outcome.field).toBe(field);
    expect(document).toEqual(before);
  });
});
