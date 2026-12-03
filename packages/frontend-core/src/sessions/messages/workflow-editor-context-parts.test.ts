import { describe, expect, test } from "bun:test";
import {
  appendWorkflowEditorContext,
  type WorkflowEditorChatContext,
} from "@openducktor/contracts";
import {
  appendWorkflowEditorContextToParts,
  restoreWorkflowEditorContext,
  stripWorkflowEditorContextFromParts,
} from "./workflow-editor-context-parts";

const CONTEXT: WorkflowEditorChatContext = {
  workflowId: "bug-fix",
  name: "Bug fix",
  source: "custom",
  hasDraft: true,
  version: null,
};

const FILE = {
  kind: "file_reference" as const,
  file: { id: "f", path: "src/a.ts", name: "a.ts", kind: "code" as const },
};

describe("stripWorkflowEditorContextFromParts", () => {
  test("removes the context from the last text part and keeps the other parts", () => {
    const parts = [
      { kind: "text" as const, text: "Add a QA state" },
      FILE,
      { kind: "text" as const, text: appendWorkflowEditorContext("after the file", CONTEXT) },
    ];

    expect(stripWorkflowEditorContextFromParts(parts)).toEqual([
      { kind: "text", text: "Add a QA state" },
      FILE,
      { kind: "text", text: "after the file" },
    ]);
  });

  test("drops a text part that holds only the context", () => {
    const parts = [FILE, { kind: "text" as const, text: appendWorkflowEditorContext("", CONTEXT) }];

    expect(stripWorkflowEditorContextFromParts(parts)).toEqual([FILE]);
  });

  test("keeps a message without a valid trailing context", () => {
    const parts = [
      {
        kind: "text" as const,
        text: "<openducktor_workflow_context>{}</openducktor_workflow_context>",
      },
    ];

    expect(stripWorkflowEditorContextFromParts(parts)).toEqual(parts);
  });

  test("leaves a synthetic text part alone", () => {
    const synthetic = {
      kind: "text" as const,
      text: appendWorkflowEditorContext("runtime", CONTEXT),
      synthetic: true,
    };

    expect(stripWorkflowEditorContextFromParts([synthetic])).toEqual([synthetic]);
  });
});

describe("restoreWorkflowEditorContext", () => {
  const original = [{ kind: "text" as const, text: appendWorkflowEditorContext("Old", CONTEXT) }];

  test("adds the original context after the edited text", () => {
    expect(restoreWorkflowEditorContext(original, [{ kind: "text", text: "New" }])).toEqual([
      { kind: "text", text: appendWorkflowEditorContext("New", CONTEXT) },
    ]);
  });

  test("adds the context in a text part of its own after a reference", () => {
    expect(restoreWorkflowEditorContext(original, [FILE])).toEqual([
      FILE,
      { kind: "text", text: appendWorkflowEditorContext("", CONTEXT) },
    ]);
  });

  test("keeps the edit of a message without a context", () => {
    const original = [{ kind: "text" as const, text: "Old" }];
    const edited = [{ kind: "text" as const, text: "New" }];

    expect(restoreWorkflowEditorContext(original, edited)).toEqual(edited);
  });
});

describe("appendWorkflowEditorContextToParts", () => {
  const COMMAND = {
    kind: "slash_command" as const,
    command: { id: "review", trigger: "review", title: "review", hints: [] },
  };

  test("adds the context after the last text, and the transcript shows only the text", () => {
    const parts = appendWorkflowEditorContextToParts([{ kind: "text", text: "Add QA" }], CONTEXT);

    expect(parts).toEqual([{ kind: "text", text: appendWorkflowEditorContext("Add QA", CONTEXT) }]);
    expect(stripWorkflowEditorContextFromParts(parts)).toEqual([{ kind: "text", text: "Add QA" }]);
  });

  test("adds the context in a text part of its own after a reference", () => {
    expect(appendWorkflowEditorContextToParts([FILE], CONTEXT)).toEqual([
      FILE,
      { kind: "text", text: appendWorkflowEditorContext("", CONTEXT) },
    ]);
  });

  test("keeps a slash command and its arguments as the user wrote them", () => {
    const parts = [COMMAND, { kind: "text" as const, text: "the draft" }];

    expect(appendWorkflowEditorContextToParts(parts, CONTEXT)).toEqual(parts);
  });
});
