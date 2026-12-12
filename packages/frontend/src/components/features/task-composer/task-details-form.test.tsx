import { afterEach, beforeEach, describe, expect, type Mock, spyOn, test } from "bun:test";
import { workspaceQueryKeys } from "@openducktor/frontend-core/queries/workspace";
import { issueTypeChoices } from "@openducktor/frontend-core/tasks/create/task-composer-options";
import { createTestClientConnection } from "@openducktor/frontend-core/test-support/test-client-connection";
import { specPlanBuildWorkflow } from "@openducktor/workflows";
import { fireEvent, render, screen } from "@testing-library/react";
import type { ComponentProps } from "react";
import * as editorModule from "@/components/features/task-description-editor/task-description-editor";
import { QueryProvider } from "@/test-utils/query-provider";
import { createSettingsSnapshotFixture } from "@/test-utils/shared-test-fixtures";
import { TaskDetailsForm } from "./task-details-form";

let editorSpy: Mock<typeof editorModule.default> | null = null;
beforeEach(() => {
  // The rich text editor needs a real layout engine, and this test does not read it.
  editorSpy = spyOn(editorModule, "default").mockImplementation(() => <div />);
});
afterEach(() => editorSpy?.mockRestore());

const BUILTIN_ISSUE_TYPE_CHOICES = issueTypeChoices(specPlanBuildWorkflow);

const renderForm = (overrides: Partial<ComponentProps<typeof TaskDetailsForm>> = {}) => {
  const connection = createTestClientConnection();
  connection.queryClient.setQueryData(
    workspaceQueryKeys.settingsSnapshot(),
    createSettingsSnapshotFixture(),
  );
  return render(
    <QueryProvider connection={connection}>
      <TaskDetailsForm
        issueTypeChoices={BUILTIN_ISSUE_TYPE_CHOICES}
        issueTypeAction={{ kind: "step", open: () => {} }}
        disabled={false}
        state={{
          issueType: "task",
          removeWorktreeOnClose: null,
          title: "",
          priority: 2,
          description: "",
          labels: [],
        }}
        priorityOptions={[{ value: "2", label: "P2" }]}
        knownLabels={[]}
        onStateChange={() => {}}
        workspaceId="repo"
        taskId={null}
        onDescriptionImageUpload={() => Promise.reject(new Error("No upload in this test."))}
        descriptionAssetUploads={[]}
        descriptionAssetPreviews={new Map()}
        {...overrides}
      />
    </QueryProvider>,
  );
};

describe("TaskDetailsForm", () => {
  test("names the priority field by its label", () => {
    renderForm();

    expect(screen.getByRole("button", { name: "Priority *" })).toBeTruthy();
  });

  test("lets an open edit task pick another issue type from the workflow", async () => {
    const selected: string[] = [];
    renderForm({
      taskId: "task-1",
      issueTypeAction: {
        kind: "pick",
        choices: BUILTIN_ISSUE_TYPE_CHOICES,
        select: (issueType) => selected.push(issueType),
      },
    });

    fireEvent.click(screen.getByRole("button", { name: "Change issue type" }));
    fireEvent.click(await screen.findByRole("option", { name: /Feature/ }));

    expect(selected).toEqual(["feature"]);
  });

  test("hides the issue type change button in edit mode when the type cannot change", () => {
    renderForm({
      taskId: "task-1",
      issueTypeAction: null,
    });

    expect(screen.queryByRole("button", { name: /Change/ })).toBeNull();
  });

  test("renders only action.choices in the issue type picker", async () => {
    renderForm({
      taskId: "task-1",
      issueTypeAction: {
        kind: "pick",
        choices: BUILTIN_ISSUE_TYPE_CHOICES.filter(({ value }) => value !== "bug"),
        select: () => {},
      },
    });

    fireEvent.click(screen.getByRole("button", { name: "Change issue type" }));
    expect(await screen.findByRole("option", { name: /Feature/ })).toBeTruthy();
    expect(screen.queryByRole("option", { name: /Bug/ })).toBeNull();
  });

  test("disables the create-mode issue type Change button when the form is disabled", () => {
    renderForm({
      disabled: true,
      issueTypeAction: { kind: "step", open: () => {} },
    });

    expect(screen.getByRole("button", { name: "Change" }).hasAttribute("disabled")).toBe(true);
  });
});
