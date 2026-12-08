import { afterEach, beforeEach, describe, expect, type Mock, spyOn, test } from "bun:test";
import { workspaceQueryKeys } from "@openducktor/frontend-core/queries/workspace";
import { createTestClientConnection } from "@openducktor/frontend-core/test-support/test-client-connection";
import { render, screen } from "@testing-library/react";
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

describe("TaskDetailsForm", () => {
  test("names the priority field by its label", () => {
    const connection = createTestClientConnection();
    connection.queryClient.setQueryData(
      workspaceQueryKeys.settingsSnapshot(),
      createSettingsSnapshotFixture(),
    );
    render(
      <QueryProvider connection={connection}>
        <TaskDetailsForm
          issueTypeChoices={[{ value: "task", label: "Task", description: "A task." }]}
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
        />
      </QueryProvider>,
    );

    expect(screen.getByRole("button", { name: "Priority *" })).toBeTruthy();
  });
});
