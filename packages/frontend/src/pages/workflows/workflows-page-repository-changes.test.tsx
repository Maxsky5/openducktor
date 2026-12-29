import { TEST_RUNNER_ID } from "@openducktor/frontend-core/test-support/runner-fixture";
import { describe, expect, jest, mock, test } from "bun:test";
import type { WorkflowImportPreview, WorkflowLibraryInputs } from "@openducktor/contracts";
import { MINIMUM_LOADER_MS } from "@openducktor/frontend-core/lib/use-minimum-loader";
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { clickAndSettle } from "@/test-utils/trigger-tooltip";
import {
  currentPath,
  menuCommand,
  mine,
  openRepositories,
  publishedVersions,
  renderRepositories as render,
  reviewFlowFile,
  team,
  teamFiles,
  teammateFile,
} from "./workflows-page.test-support";

/** Team repo has a file of review flow that matches no published version. */
const changedInTeam = {
  workspaceGetSharedRepoSettings: teamFiles([reviewFlowFile("edited")]),
  workflowRepositoryVersions: publishedVersions,
};

const CHANGED_CELL = "Review flow: in Team repo; changed in 1 repository";

const savedFile = async (_input: WorkflowLibraryInputs["workflow_repository_save"]) => ({
  path: "/team/.openducktor/workflows/review-flow.workflow.yaml",
  revision: "rev-2",
});

const reviewFlowPreview = (existingDraft: boolean): WorkflowImportPreview => ({
  outcome: "ready",
  name: "Review flow",
  workflowId: "review-flow",
  match: "custom",
  existingDraft,
  roles: [],
});

/**
 * Clicks the control that opens an import dialog. The dialog holds its loader for
 * `MINIMUM_LOADER_MS` while the preview reads, so fake timers pass that time at once.
 */
const openImport = async (control: HTMLElement) => {
  jest.useFakeTimers();
  try {
    fireEvent.click(control);
    await act(async () => jest.advanceTimersByTime(0));
    await act(async () => jest.advanceTimersByTime(MINIMUM_LOADER_MS));
  } finally {
    jest.useRealTimers();
  }
};

describe("WorkflowsPage changed repository files", () => {
  test("keeps a changed file on Apply and marks it apart from an older file", async () => {
    const workflowRepositorySave = mock(savedFile);
    render({ ...changedInTeam, workflowRepositorySave });
    const popover = await openRepositories(CHANGED_CELL);
    expect(within(popover).getByText("Changed in repository")).toBeTruthy();
    expect(
      within(popover).getByText("Changed outside your library. Apply leaves it as it is."),
    ).toBeTruthy();
    expect(within(popover).getByText("No changes")).toBeTruthy();
    // A save elsewhere leaves the changed file as it is.
    fireEvent.click(within(popover).getByRole("checkbox", { name: "OpenDucktor" }));
    expect(within(popover).getByText("Save in 1")).toBeTruthy();
    await clickAndSettle(within(popover).getByRole("button", { name: "Apply" }));
    expect(screen.queryByRole("dialog", { name: /Replace|Remove/ })).toBeNull();
    expect(workflowRepositorySave.mock.calls.map(([input]) => input.scope)).toEqual([mine]);
  });

  test("replaces a changed file only after a confirmation that names the lost changes", async () => {
    const workflowRepositorySave = mock(savedFile);
    render({ ...changedInTeam, workflowRepositorySave });
    const popover = await openRepositories(CHANGED_CELL);
    fireEvent.click(within(popover).getByRole("button", { name: "Overwrite" }));
    expect(within(popover).getByText("Replace 1")).toBeTruthy();
    expect(
      within(popover).getByText("Apply overwrites it with your version 2. Its changes are lost."),
    ).toBeTruthy();
    fireEvent.click(within(popover).getByRole("button", { name: "Apply" }));
    const dialog = await screen.findByRole("dialog", { name: "Replace the repository changes" });
    expect(within(dialog).getByText("Replace the file in Team repo with version 2")).toBeTruthy();
    expect(
      within(dialog).getByText(
        "The repository changes in Team repo will be lost. Commit and push the changes to share them.",
      ),
    ).toBeTruthy();
    expect(workflowRepositorySave).not.toHaveBeenCalled();
    await clickAndSettle(within(dialog).getByRole("button", { name: "Replace" }));
    expect(workflowRepositorySave.mock.calls[0]![0]).toEqual({
      runnerId: TEST_RUNNER_ID,
      scope: team,
      workflowId: "review-flow",
      version: 2,
      destinationRevision: "edited",
    });
  });

  test("Overwrite turns off again", async () => {
    render(changedInTeam);
    const popover = await openRepositories(CHANGED_CELL);
    fireEvent.click(within(popover).getByRole("button", { name: "Overwrite" }));
    fireEvent.click(within(popover).getByRole("button", { name: "Overwrite" }));
    expect(within(popover).getByText("No changes")).toBeTruthy();
  });

  test("removes a cleared changed file after a confirmation that says the changes are lost", async () => {
    const workflowRepositoryRemove = mock(
      async (_input: WorkflowLibraryInputs["workflow_repository_remove"]) => {},
    );
    render({ ...changedInTeam, workflowRepositoryRemove });
    const popover = await openRepositories(CHANGED_CELL);
    fireEvent.click(within(popover).getByRole("checkbox", { name: "Team repo" }));
    expect(within(popover).getByText("Apply removes it. Its changes are lost.")).toBeTruthy();
    fireEvent.click(within(popover).getByRole("button", { name: "Apply" }));
    const dialog = await screen.findByRole("dialog", { name: "Remove from repository" });
    expect(
      within(dialog).getByText(
        "The repository changes in Team repo will be lost. Commit and push the changes to share them.",
      ),
    ).toBeTruthy();
    await clickAndSettle(within(dialog).getByRole("button", { name: "Remove" }));
    expect(workflowRepositoryRemove.mock.calls[0]![0]).toEqual({
      runnerId: TEST_RUNNER_ID,
      scope: team,
      path: ".openducktor/workflows/review-flow.workflow.yaml",
      expectedRevision: "edited",
    });
  });

  test("Import makes the file the draft and opens the editor", async () => {
    const workflowImportCommit = mock(
      async (_input: WorkflowLibraryInputs["workflow_import_commit"]) => ({
        workflowId: "review-flow",
      }),
    );
    render({
      ...changedInTeam,
      workflowImportPreview: async () => reviewFlowPreview(false),
      workflowImportCommit,
    });
    const popover = await openRepositories(CHANGED_CELL);
    await openImport(within(popover).getByRole("button", { name: "Import" }));
    const dialog = await screen.findByRole("dialog", { name: "Import the repository file" });
    const use = await within(dialog).findByRole("button", { name: "Import" });
    await waitFor(() => expect(use.hasAttribute("disabled")).toBe(false));
    fireEvent.click(use);
    await waitFor(() => expect(currentPath()).toBe("/workflows/review-flow"));
    expect(workflowImportCommit.mock.calls[0]![0]).toEqual({
      text: "formatVersion: 1\n",
      target: "update",
      roleChoices: {},
    });
  });

  test("asks before the file replaces an unpublished draft", async () => {
    const workflowImportCommit = mock(
      async (_input: WorkflowLibraryInputs["workflow_import_commit"]) => ({
        workflowId: "review-flow",
      }),
    );
    render({
      ...changedInTeam,
      workflowImportPreview: async () => reviewFlowPreview(true),
      workflowImportCommit,
    });
    const popover = await openRepositories(CHANGED_CELL);
    await openImport(within(popover).getByRole("button", { name: "Import" }));
    const dialog = await screen.findByRole("dialog", { name: "Import the repository file" });
    const confirm = await within(dialog).findByRole("checkbox", {
      name: "The workflow has an unpublished draft. Replace it with the file content. The changes of the draft are lost.",
    });
    const use = within(dialog).getByRole("button", { name: "Import" });
    expect(use.hasAttribute("disabled")).toBe(true);
    fireEvent.click(confirm);
    expect(use.hasAttribute("disabled")).toBe(false);
    fireEvent.click(use);
    await waitFor(() => expect(workflowImportCommit).toHaveBeenCalledTimes(1));
  });

  test("Add to library imports a file without a library workflow as a new workflow", async () => {
    const workflowImportCommit = mock(
      async (_input: WorkflowLibraryInputs["workflow_import_commit"]) => ({
        workflowId: "bug-flow",
      }),
    );
    render({
      workspaceGetSharedRepoSettings: teamFiles([teammateFile]),
      workflowImportPreview: async () => ({
        outcome: "ready",
        name: "Bug flow",
        workflowId: "bug-flow",
        match: "none",
        existingDraft: false,
        roles: [],
      }),
      workflowImportCommit,
    });
    const add = await menuCommand("Bug flow in Team repo", "Add to library");
    await openImport(add!);
    const dialog = await screen.findByRole("dialog", { name: "Add to library" });
    const button = await within(dialog).findByRole("button", { name: "Add to library" });
    await waitFor(() => expect(button.hasAttribute("disabled")).toBe(false));
    fireEvent.click(button);
    await waitFor(() => expect(currentPath()).toBe("/workflows/bug-flow"));
    expect(workflowImportCommit.mock.calls[0]![0]).toEqual({
      text: "workflow:\n  id: bug-flow\n",
      target: "new",
      roleChoices: {},
    });
  });
});
