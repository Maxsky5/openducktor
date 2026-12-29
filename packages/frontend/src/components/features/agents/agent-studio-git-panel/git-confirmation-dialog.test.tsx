import { describe, expect, test } from "bun:test";
import { render, screen } from "@testing-library/react";
import { ArrowUp } from "lucide-react";
import { GitConfirmationDialog } from "./git-confirmation-dialog";

describe("GitConfirmationDialog", () => {
  test.each([
    [false, "Force push with lease"],
    [true, "Force pushing..."],
  ])("labels a disabled confirm button when pending is %s", (confirmPending, label) => {
    render(
      <GitConfirmationDialog
        open
        title="Confirm force push"
        description="Force push description"
        closeDisabled={false}
        onClose={() => {}}
        closeTestId="close-button"
        confirmLabel="Force push with lease"
        confirmPendingLabel="Force pushing..."
        confirmPending={confirmPending}
        confirmDisabled
        onConfirm={() => {}}
        confirmTestId="confirm-button"
        confirmIcon={ArrowUp}
        contentTestId="dialog"
      >
        <div>Body</div>
      </GitConfirmationDialog>,
    );

    const confirmButton = screen.getByTestId("confirm-button");
    expect(confirmButton.textContent).toBe(label);
    expect(confirmButton.hasAttribute("disabled")).toBe(true);
  });
});
