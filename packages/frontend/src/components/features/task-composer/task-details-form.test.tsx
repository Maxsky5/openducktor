import { afterEach, beforeEach, describe, expect, type Mock, spyOn, test } from "bun:test";
import { workspaceQueryKeys } from "@openducktor/frontend-core/queries/workspace";
import { createTestClientConnection } from "@openducktor/frontend-core/test-support/test-client-connection";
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

const ISSUE_TYPE_CHOICES: ComponentProps<typeof TaskDetailsForm>["issueTypeChoices"] = [
  { value: "task", label: "Task", description: "General engineering work.", icon: "task" },
  { value: "feature", label: "Feature", description: "New product capability.", icon: "feature" },
  { value: "bug", label: "Bug", description: "Fix a defect.", icon: "bug" },
];

const renderForm = (overrides: Partial<ComponentProps<typeof TaskDetailsForm>> = {}) => {
  const connection = createTestClientConnection();
  connection.queryClient.setQueryData(
    workspaceQueryKeys.settingsSnapshot(),
    createSettingsSnapshotFixture(),
  );
  return render(
    <QueryProvider connection={connection}>
      <TaskDetailsForm
        issueTypeChoices={ISSUE_TYPE_CHOICES}
        mode="create"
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
        onRequestTypeChange={() => {}}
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
    const patches: unknown[] = [];
    renderForm({
      mode: "edit",
      taskId: "task-1",
      canChangeIssueType: true,
      onStateChange: (patch) => patches.push(patch),
    });

    fireEvent.click(screen.getByRole("button", { name: "Change issue type" }));
    fireEvent.click(await screen.findByRole("option", { name: /Feature/ }));

    expect(patches).toEqual([{ issueType: "feature" }]);
  });

  test("hides the issue type change button in edit mode when the type cannot change", () => {
    renderForm({
      mode: "edit",
      taskId: "task-1",
      canChangeIssueType: false,
    });

    expect(screen.queryByRole("button", { name: /Change/ })).toBeNull();
  });
});
