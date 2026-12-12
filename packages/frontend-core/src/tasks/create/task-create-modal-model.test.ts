import type { TaskUpdatePatch } from "@openducktor/contracts";
import { describe, expect, test } from "bun:test";
import type { ComposerState } from "./task-composer-types";
import {
  diffTaskUpdatePatch,
  hasUnsavedDocumentChanges,
  isDocumentNewerOnHost,
  isDocumentSection,
  toTaskCreateInput,
  toTaskUpdatePatch,
} from "./task-create-modal-model";

const baseState: ComposerState = {
  issueType: "feature",
  removeWorktreeOnClose: null,
  title: "  Implement sync  ",
  priority: 2,
  description: "line one\n\nline two",
  labels: ["backend", "urgent"],
};

describe("task-create-modal-model", () => {
  test("detects document sections", () => {
    expect(isDocumentSection({ artifactCode: "spec" })).toBe(true);
    expect(isDocumentSection({ artifactCode: "plan" })).toBe(true);
    expect(isDocumentSection("details")).toBe(false);
  });

  test("builds create payload with normalized multi-line content", () => {
    expect(toTaskCreateInput(baseState)).toEqual({
      title: "Implement sync",
      issueType: "feature",
      priority: 2,
      description: "line one\n\nline two",
      labels: ["backend", "urgent"],
      removeWorktreeOnClose: null,
    });
  });

  test("builds update payload with issueType and trimmed fields", () => {
    expect(toTaskUpdatePatch(baseState)).toEqual({
      title: "Implement sync",
      issueType: "feature",
      priority: 2,
      description: "line one\n\nline two",
      labels: ["backend", "urgent"],
      removeWorktreeOnClose: null,
    });
  });

  test("trims outer Markdown whitespace in create and update payloads", () => {
    const description = "  ---\r\ntitle: exact\r\n---\r\n\r\n-   item  \r\n  ";
    const state = { ...baseState, description };
    const expected = "---\r\ntitle: exact\r\n---\r\n\r\n-   item";

    expect(toTaskCreateInput(state).description).toBe(expected);
    expect(toTaskUpdatePatch(state).description).toBe(expected);
  });

  test.each<{
    name: string;
    next: ComposerState;
    canEditIssueType: boolean;
    expected: TaskUpdatePatch;
  }>([
    {
      name: "returns an empty patch when nothing changed",
      next: baseState,
      canEditIssueType: true,
      expected: {},
    },
    {
      name: "keeps only changed fields including issueType when allowed",
      next: { ...baseState, title: "  New title  ", issueType: "bug" },
      canEditIssueType: true,
      expected: { title: "New title", issueType: "bug" },
    },
    {
      name: "omits issueType when issue type edits are not allowed",
      next: { ...baseState, title: "  New title  ", issueType: "bug" },
      canEditIssueType: false,
      expected: { title: "New title" },
    },
    {
      name: "trims description and treats changed labels as dirty",
      next: { ...baseState, description: "  line one  ", labels: ["backend"] },
      canEditIssueType: true,
      expected: { description: "line one", labels: ["backend"] },
    },
  ])("diffTaskUpdatePatch $name", ({ next, canEditIssueType, expected }) => {
    expect(diffTaskUpdatePatch(next, baseState, canEditIssueType)).toEqual(expected);
  });

  test("reports unsaved document changes by active section", () => {
    expect(hasUnsavedDocumentChanges("spec", { spec: true, plan: false })).toBe(true);
    expect(hasUnsavedDocumentChanges("plan", { spec: true, plan: false })).toBe(false);
    expect(hasUnsavedDocumentChanges(null, { spec: true, plan: true })).toBe(false);
  });

  test("treats only a newer host document as a conflict", () => {
    const loaded = "2026-07-25T10:00:00.000Z";
    expect(isDocumentNewerOnHost(loaded, "2026-07-25T11:00:00.000Z")).toBe(true);
    expect(isDocumentNewerOnHost(null, loaded)).toBe(true);
    expect(isDocumentNewerOnHost(loaded, loaded)).toBe(false);
    expect(isDocumentNewerOnHost(loaded, "2026-07-25T09:00:00.000Z")).toBe(false);
    expect(isDocumentNewerOnHost(loaded, undefined)).toBe(false);
    expect(isDocumentNewerOnHost(null, undefined)).toBe(false);
  });
});
