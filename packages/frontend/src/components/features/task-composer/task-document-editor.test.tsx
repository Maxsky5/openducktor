import { setupTestingLibraryFakeTimers } from "@openducktor/frontend-core/test-support/testing-library-fake-timers";
import { MINIMUM_LOADER_MS } from "@openducktor/frontend-core/lib/use-minimum-loader";
import { expect, jest, test } from "bun:test";
import { act, render, screen } from "@testing-library/react";
import { TaskDocumentEditor } from "./task-document-editor";

setupTestingLibraryFakeTimers();

const editor = (isLoading: boolean, markdown: string) => (
  <TaskDocumentEditor
    title="Spec"
    subtitle="Edit the spec markdown for this task."
    placeholder="# Spec"
    markdown={markdown}
    view="write"
    onViewChange={() => {}}
    updatedAt={null}
    isLoading={isLoading}
    isSaving={false}
    error={null}
    hasUnsavedChanges={false}
    onMarkdownChange={() => {}}
    onRetryLoad={() => {}}
  />
);

test("a document that loads names its state and keeps the controls of the editor", () => {
  const view = render(editor(true, ""));
  expect(screen.getByRole("status").textContent).toBe("Loading document…");
  expect(screen.queryByRole("textbox")).toBeNull();
  expect(screen.getByText("Preview")).toBeTruthy();

  view.rerender(editor(false, "# Plan"));
  act(() => jest.advanceTimersByTime(MINIMUM_LOADER_MS));
  expect(screen.getByRole("status").textContent).toBe("");
  expect(screen.getByRole<HTMLTextAreaElement>("textbox").value).toBe("# Plan");
});
