import { expect, test } from "bun:test";
import { render, screen } from "@testing-library/react";
import { TaskCreateDiscardDialog } from "./task-create-discard-dialog";

const actions = { onOpenChange: () => {}, onKeepEditing: () => {}, onDiscardChanges: () => {} };

test("names the document only when the discard keeps the task changes", () => {
  const view = render(<TaskCreateDiscardDialog intent={{ type: "close-modal" }} {...actions} />);
  expect(screen.getByText("Your changes have not been saved.")).toBeTruthy();

  view.rerender(
    <TaskCreateDiscardDialog intent={{ type: "switch-section", next: "details" }} {...actions} />,
  );
  expect(screen.getByText("Your changes to this document have not been saved.")).toBeTruthy();
});
