import { describe, expect, mock, test } from "bun:test";
import type { WorkflowLibraryInputs } from "@openducktor/contracts";
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import {
  brokenFile,
  menuCommand,
  mine,
  openRepositories,
  publishedVersions,
  renderRepositories as render,
  reviewFlowFile,
  rows,
  team,
  teamFiles,
  teammateFile,
  clickAndSettle,
  type WorkflowFile,
} from "./workflows-page.test-support";

describe("WorkflowsPage repositories", () => {
  test("reads one review for each workspace, and the versions only of a shared workflow", async () => {
    const workspaceGetSharedRepoSettings = mock(teamFiles([reviewFlowFile("rev-2")]));
    const workflowRepositoryVersions = mock(
      (_input: WorkflowLibraryInputs["workflow_repository_versions"]) => publishedVersions(),
    );
    render({ workspaceGetSharedRepoSettings, workflowRepositoryVersions });
    expect(
      await screen.findByRole("button", {
        name: "Repositories of Review flow: in Team repo. Change them",
      }),
    ).toBeTruthy();
    expect(workspaceGetSharedRepoSettings.mock.calls.map(([scope]) => scope)).toEqual([mine, team]);
    await waitFor(() => expect(workflowRepositoryVersions).toHaveBeenCalledTimes(1));
    expect(workflowRepositoryVersions.mock.calls[0]![0]).toEqual({ workflowId: "review-flow" });
    // A built-in workflow shows no cell, and a workflow without a published version a button off.
    expect(screen.getAllByRole("button", { name: /^Repositories of/ })).toHaveLength(1);
    const unpublished = screen.getByRole("button", { name: "Save Idea in repository" });
    expect(unpublished.hasAttribute("disabled")).toBe(true);
    expect(
      screen.queryByRole("button", { name: "Save Spec, Plan, Build in repository" }),
    ).toBeNull();
  });

  test("reads the reviews again when Save in repositories opens", async () => {
    const workspaceGetSharedRepoSettings = mock(teamFiles([reviewFlowFile("rev-2")]));
    render({ workspaceGetSharedRepoSettings });
    const trigger = await screen.findByRole("button", {
      name: "Repositories of Review flow: in Team repo. Change them",
    });
    expect(workspaceGetSharedRepoSettings).toHaveBeenCalledTimes(2);
    // A teammate removed the file since the page read it.
    workspaceGetSharedRepoSettings.mockImplementation(teamFiles([]));
    fireEvent.click(trigger);
    // The list shows the repository without the file before Apply.
    await waitFor(() =>
      expect(screen.getByRole("checkbox", { name: "Team repo" }).getAttribute("aria-checked")).toBe(
        "false",
      ),
    );
    expect(workspaceGetSharedRepoSettings).toHaveBeenCalledTimes(4);
    const popover = screen.getByRole("dialog");
    fireEvent.keyDown(popover, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  test("opens Save in repositories from the menu of a row", async () => {
    render({});
    await screen.findByRole("button", { name: "Save Review flow in repository" });
    const command = await menuCommand("Review flow", "Save in repositories…");
    fireEvent.click(command!);
    const popover = await screen.findByRole("dialog");
    expect(within(popover).getByRole("heading", { name: "Save in repositories" })).toBeTruthy();
    const unpublished = await menuCommand("Idea", "Save in repositories… Publish a version first.");
    expect(unpublished?.hasAttribute("data-disabled")).toBe(true);
  });

  test("shows the repositories of a workflow without a published version, and asks to publish one", async () => {
    const ideaFile: WorkflowFile = {
      state: "valid",
      path: ".openducktor/workflows/idea.workflow.yaml",
      authoredWorkflowId: "idea",
      workflowId: "repository:workspace-2:idea",
      label: "Idea",
      text: "workflow:\n  id: idea\n",
      revision: "idea-file-1",
      roles: [],
    };
    render({ workspaceGetSharedRepoSettings: teamFiles([ideaFile]) });
    const popover = await openRepositories(
      "Idea: in Team repo. Publish a version first to change them",
    );
    expect(within(popover).getByText(/Idea has no published version/)).toBeTruthy();
    expect(
      within(within(popover).getByRole("list", { name: "Repositories with the file" })).getByText(
        "Team repo",
      ),
    ).toBeTruthy();
    expect(within(popover).queryByRole("button", { name: "Apply" })).toBeNull();
    fireEvent.keyDown(popover, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  test("saves in several repositories at once and shows each result in its row", async () => {
    const workflowRepositorySave = mock(
      async (input: WorkflowLibraryInputs["workflow_repository_save"]) => {
        if (input.scope.workspaceId === team.workspaceId)
          throw new Error("The checkout is locked.");
        return { path: "/repo/.openducktor/workflows/review-flow.workflow.yaml", revision: "r1" };
      },
    );
    render({ workflowRepositorySave });
    fireEvent.click(await screen.findByRole("button", { name: "Save Review flow in repository" }));
    const popover = await screen.findByRole("dialog");
    const apply = within(popover).getByRole("button", { name: "Apply" });
    expect(apply.hasAttribute("disabled")).toBe(true);
    expect(within(popover).getByText("No changes")).toBeTruthy();
    fireEvent.click(within(popover).getByRole("checkbox", { name: "OpenDucktor" }));
    fireEvent.click(within(popover).getByRole("checkbox", { name: "Team repo" }));
    expect(within(popover).getByText("Save in 2")).toBeTruthy();
    fireEvent.click(apply);
    await waitFor(() => expect(workflowRepositorySave).toHaveBeenCalledTimes(2));
    expect(workflowRepositorySave.mock.calls.map(([input]) => input)).toEqual([
      { scope: mine, workflowId: "review-flow", version: 2, destinationRevision: "absent" },
      { scope: team, workflowId: "review-flow", version: 2, destinationRevision: "absent" },
    ]);
    expect(await within(popover).findByText("The checkout is locked.")).toBeTruthy();
    expect(within(popover).getByText("Saved")).toBeTruthy();
    // The failed row stays checked and pending, so Apply can try it again.
    expect(within(popover).getByText("Save in 1")).toBeTruthy();
    expect(
      within(popover).getByRole("checkbox", { name: "Team repo" }).hasAttribute("disabled"),
    ).toBe(false);
  });

  test("updates a checked older file with the revision that the review read", async () => {
    const workflowRepositorySave = mock(
      async (_input: WorkflowLibraryInputs["workflow_repository_save"]) => ({
        path: "/team/.openducktor/workflows/review-flow.workflow.yaml",
        revision: "review-file-2",
      }),
    );
    render({
      workspaceGetSharedRepoSettings: teamFiles([reviewFlowFile("rev-1")]),
      workflowRepositoryVersions: publishedVersions,
      workflowRepositorySave,
    });
    const popover = await openRepositories(
      "Review flow: in Team repo; older version in 1 repository",
    );
    expect(within(popover).getByText("Older version")).toBeTruthy();
    expect(within(popover).getByText("Update 1")).toBeTruthy();
    // The repository with the file comes first.
    expect(
      within(popover)
        .getAllByRole("checkbox")
        .map((box) => box.getAttribute("aria-checked")),
    ).toEqual(["true", "false"]);
    // Every change succeeds, so the list closes.
    await clickAndSettle(within(popover).getByRole("button", { name: "Apply" }));
    expect(workflowRepositorySave).toHaveBeenCalledTimes(1);
    expect(workflowRepositorySave.mock.calls[0]![0]).toEqual({
      scope: team,
      workflowId: "review-flow",
      version: 2,
      destinationRevision: "rev-1",
    });
    expect(popover.isConnected).toBe(false);
  });

  test("removes the file from a cleared repository after a confirmation", async () => {
    const workflowRepositoryRemove = mock(
      async (_input: WorkflowLibraryInputs["workflow_repository_remove"]) => {},
    );
    render({
      workspaceGetSharedRepoSettings: teamFiles([reviewFlowFile("rev-2")]),
      workflowRepositoryVersions: publishedVersions,
      workflowRepositoryRemove,
    });
    const popover = await openRepositories("Review flow: in Team repo");
    expect(within(popover).queryByRole("button", { name: /^Remove/ })).toBeNull();
    fireEvent.click(within(popover).getByRole("checkbox", { name: "Team repo" }));
    expect(within(popover).getByText("Remove 1")).toBeTruthy();
    fireEvent.click(within(popover).getByRole("button", { name: "Apply" }));
    const dialog = await screen.findByRole("dialog", { name: "Remove from repository" });
    expect(within(dialog).getByText("Remove Review flow from Team repo?")).toBeTruthy();
    expect(workflowRepositoryRemove).not.toHaveBeenCalled();
    await clickAndSettle(within(dialog).getByRole("button", { name: "Remove" }));
    expect(workflowRepositoryRemove).toHaveBeenCalledTimes(1);
    expect(workflowRepositoryRemove.mock.calls[0]![0]).toEqual({
      scope: team,
      path: ".openducktor/workflows/review-flow.workflow.yaml",
      expectedRevision: "rev-2",
    });
    // The confirmation and the list both close after the removal.
    expect(popover.isConnected).toBe(false);
    expect(screen.queryByRole("dialog", { name: "Remove from repository" })).toBeNull();
  });

  test("saves and removes in one Apply after a confirmation that lists both", async () => {
    const workflowRepositorySave = mock(
      async (_input: WorkflowLibraryInputs["workflow_repository_save"]) => ({
        path: "/repo/.openducktor/workflows/review-flow.workflow.yaml",
        revision: "r1",
      }),
    );
    const workflowRepositoryRemove = mock(
      async (_input: WorkflowLibraryInputs["workflow_repository_remove"]) => {
        throw new Error("The file changed since the review.");
      },
    );
    render({
      workspaceGetSharedRepoSettings: teamFiles([reviewFlowFile("rev-2")]),
      workflowRepositoryVersions: publishedVersions,
      workflowRepositorySave,
      workflowRepositoryRemove,
    });
    const popover = await openRepositories("Review flow: in Team repo");
    fireEvent.click(within(popover).getByRole("checkbox", { name: "OpenDucktor" }));
    fireEvent.click(within(popover).getByRole("checkbox", { name: "Team repo" }));
    expect(within(popover).getByText("Save in 1 · Remove 1")).toBeTruthy();
    fireEvent.click(within(popover).getByRole("button", { name: "Apply" }));
    const dialog = await screen.findByRole("dialog", { name: "Remove from repository" });
    expect(within(dialog).getByText("Delete the file from Team repo")).toBeTruthy();
    expect(within(dialog).getByText("Save version 2 in 1 repository")).toBeTruthy();
    fireEvent.click(within(dialog).getByRole("button", { name: "Apply" }));
    await waitFor(() => expect(workflowRepositoryRemove).toHaveBeenCalledTimes(1));
    expect(workflowRepositorySave.mock.calls[0]![0].scope).toEqual(mine);
    expect(await within(popover).findByText("The file changed since the review.")).toBeTruthy();
    expect(within(popover).getByText("Saved")).toBeTruthy();
    expect(within(popover).getByText("Remove 1")).toBeTruthy();
    // A failed change keeps the list open, so the user can try again.
    expect(popover.isConnected).toBe(true);
  });

  test("filters the repositories by name and path", async () => {
    render({});
    fireEvent.click(await screen.findByRole("button", { name: "Save Review flow in repository" }));
    const popover = await screen.findByRole("dialog");
    const search = within(popover).getByRole("textbox", { name: "Search repositories" });
    fireEvent.change(search, { target: { value: "team" } });
    expect(
      within(popover)
        .getAllByRole("checkbox")
        .map((box) => box.id && popover.querySelector(`label[for="${box.id}"]`)?.textContent),
    ).toEqual(["Team repo"]);
    fireEvent.change(search, { target: { value: "/repo" } });
    expect(within(popover).getByRole("checkbox", { name: "OpenDucktor" })).toBeTruthy();
    expect(within(popover).queryByRole("checkbox", { name: "Team repo" })).toBeNull();
    fireEvent.change(search, { target: { value: "nothing" } });
    expect(within(popover).getByText("No repository matches “nothing”.")).toBeTruthy();
  });

  test("lists the files without a library workflow with their workspace and problems", async () => {
    const workflowRepositoryRemove = mock(
      async (_input: WorkflowLibraryInputs["workflow_repository_remove"]) => {},
    );
    render({
      workspaceGetSharedRepoSettings: teamFiles([teammateFile, brokenFile]),
      workflowRepositoryRemove,
    });
    await waitFor(() => expect(rows()).toHaveLength(5));
    const [, , , teammate, broken] = rows();
    expect(teammate!.textContent).toContain("Bug flow");
    expect(teammate!.textContent).toContain("In Team repo");
    expect(within(teammate!).getByText("Show the file")).toBeTruthy();
    expect(broken!.textContent).toContain("The file is not YAML. Correct the file.");
    const remove = await menuCommand("broken.workflow.yaml in Team repo", "Remove from repository");
    fireEvent.click(remove!);
    const dialog = await screen.findByRole("dialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "Remove" }));
    // The menu trigger takes the focus back and has no tooltip, so the closed dialog is the end.
    await waitFor(() => expect(dialog.isConnected).toBe(false));
    expect(workflowRepositoryRemove).toHaveBeenCalledTimes(1);
    expect(workflowRepositoryRemove.mock.calls[0]![0]).toEqual({
      scope: team,
      path: ".openducktor/workflows/broken.workflow.yaml",
      expectedRevision: "broken-file-1",
    });
  });

  test("filters the list by workspace and asks to trust an untrusted repository", async () => {
    const openSettings = mock(() => {});
    render(
      {
        workspaceGetSharedRepoSettings: teamFiles(
          [reviewFlowFile("rev-2"), teammateFile],
          "untrusted",
        ),
        workflowRepositoryVersions: publishedVersions,
      },
      { withWorkspace: true, openSettings },
    );
    await waitFor(() => expect(rows()).toHaveLength(4));
    fireEvent.click(screen.getByRole("button", { name: "Workspace: All workspaces" }));
    fireEvent.click(await screen.findByRole("option", { name: "Team repo" }));
    expect(screen.getByRole("button", { name: "Workspace: Team repo" })).toBeTruthy();
    await waitFor(() => expect(rows()).toHaveLength(2));
    expect(rows()[0]!.textContent).toContain("Review flow");
    expect(rows()[1]!.textContent).toContain("Bug flow");
    expect(
      screen.getByText(
        "The repository of Team repo has shared workflows. Trust it in Repository settings to use them for new tasks.",
      ),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Open Repository settings" }));
    expect(openSettings).toHaveBeenCalledWith({
      deepLink: { kind: "repository-configuration", workspaceId: "workspace-2" },
    });
  });

  test("shows no repositories and no filter on a host without the shared files of a checkout", async () => {
    render({}, { withWorkspace: true, sharedFiles: false });
    await waitFor(() => expect(rows()).toHaveLength(3));
    expect(screen.queryByRole("button", { name: /^Repositories of/ })).toBeNull();
    expect(screen.queryByRole("button", { name: /^Workspace:/ })).toBeNull();
  });
});
