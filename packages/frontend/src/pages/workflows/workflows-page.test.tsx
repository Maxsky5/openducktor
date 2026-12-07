import { describe, expect, mock, test } from "bun:test";
import {
  agentRoleDefinitionSchema,
  type WorkflowLibrary,
  type WorkflowLibraryInputs,
  type WorkflowAvailability,
  type WorkflowPublishResult,
  type WorkflowTaskMoveGroup,
  type WorkflowTaskUse,
  type WorkspaceRecord,
} from "@openducktor/contracts";
import { createWorkspaceRecordFixture } from "@openducktor/frontend-core/test-support/shared-test-fixtures";
import { createTestClientConnection } from "@openducktor/frontend-core/test-support/test-client-connection";
import { BUILTIN_ROLES, newWorkflowDocument } from "@openducktor/workflows";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { type ReactNode, useState } from "react";
import { MemoryRouter } from "react-router";
import { QueryProvider } from "@/test-utils/query-provider";
import {
  createTaskWorkflowActionsFixture,
  createTasksStateFixture,
  createWorkspaceStateFixture,
} from "@/test-utils/shared-test-fixtures";
import { TaskWorkflowActionsContext } from "@openducktor/frontend-core/tasks/workflow/task-workflow-actions-context";
import { TasksStateContext } from "@openducktor/frontend-core/app-state/app-state-contexts";
import { WorkspaceProviders } from "@/test-utils/workspace-providers";
import { AppToaster } from "@/components/layout/app-toaster";
import { WorkflowsPage } from "./workflows-page";

const builtinRole = BUILTIN_ROLES[0]!;

const library = ({
  reviewAvailability = { mode: "all" },
  defaultWorkflowId = "spec-plan-build",
  reviewLatestVersion = 2,
  ideaLatestVersion = null,
  ideaDraft = { problemCount: 0, warningCount: 3 },
}: {
  reviewAvailability?: WorkflowAvailability;
  defaultWorkflowId?: string;
  /** The check of a draft reads each published custom workflow from the catalog, which has none. */
  reviewLatestVersion?: number | null;
  ideaLatestVersion?: number | null;
  ideaDraft?: WorkflowLibrary["workflows"][number]["draft"];
} = {}): WorkflowLibrary => {
  return {
    workflows: [
      {
        id: "review-flow",
        name: "Review flow",
        states: [],
        transitionCount: 0,
        source: "custom",
        latestVersion: reviewLatestVersion,
        draft: { problemCount: 2, warningCount: 0 },
        availability: reviewAvailability,
      },
      {
        id: "spec-plan-build",
        name: "Spec, Plan, Build",
        states: [],
        transitionCount: 0,
        source: "builtin",
        latestVersion: null,
        draft: null,
        availability: { mode: "all" },
      },
      {
        id: "idea",
        name: "Idea",
        states: [],
        transitionCount: 0,
        source: "custom",
        latestVersion: ideaLatestVersion,
        draft: ideaDraft,
        availability: { mode: "all" },
      },
    ],
    roles: [
      {
        role: agentRoleDefinitionSchema.parse(builtinRole),
        source: "builtin",
        workflowIds: ["spec-plan-build", "review-flow"],
      },
    ],
    defaultWorkflowId,
  };
};

/** The workspace state of the page. A selection makes the workspace active, as the host does. */
function SwitchableWorkspace({
  initial,
  children,
}: {
  initial: ReturnType<typeof createWorkspaceStateFixture>;
  children: ReactNode;
}) {
  const [activeWorkspace, setActiveWorkspace] = useState(initial.activeWorkspace);
  const value = {
    ...initial,
    activeWorkspace,
    selectWorkspace: async (workspaceId: string) => {
      await initial.selectWorkspace(workspaceId);
      if (activeWorkspace) setActiveWorkspace({ ...activeWorkspace, workspaceId });
    },
  };
  return <WorkspaceProviders value={value}>{children}</WorkspaceProviders>;
}

/** The use of the review workflow: an open task of another repository, and a closed task. */
const otherRepoUse: WorkflowTaskUse = {
  openTasks: [
    {
      workspaceId: "other-repo",
      repoName: "Other repo",
      tasks: [
        {
          taskId: "TASK-7",
          title: "Fix the login",
          version: 2,
          issueType: { id: "bug", label: "Bug" },
          state: { id: "open", label: "Backlog" },
        },
      ],
    },
  ],
  closedTaskCount: 1,
};

const renderPage = ({
  withWorkspace,
  workflowAvailabilitySet = async () => {},
  workflowDefaultSet = async () => {},
  workflowPublish = async () => ({ outcome: "published", version: 1 }),
  workflowTaskMovesGet = async () => [],
  builtinOnly = false,
  taskUse = { openTasks: [], closedTaskCount: 0 },
  workflowTaskUseGet = async () => taskUse,
  deleteHeld,
  libraryOptions = {},
  tasksState = createTasksStateFixture(),
  workflowActions = createTaskWorkflowActionsFixture(),
  selectWorkspace = async () => {},
  workspaces,
  withToaster = false,
}: {
  withWorkspace: boolean;
  builtinOnly?: boolean;
  workflowAvailabilitySet?: (
    input: WorkflowLibraryInputs["workflow_availability_set"],
  ) => Promise<void>;
  workflowDefaultSet?: (input: WorkflowLibraryInputs["workflow_default_set"]) => Promise<void>;
  workflowPublish?: (
    input: WorkflowLibraryInputs["workflow_publish"],
  ) => Promise<WorkflowPublishResult>;
  workflowTaskMovesGet?: () => Promise<WorkflowTaskMoveGroup[]>;
  libraryOptions?: Parameters<typeof library>[0];
  /** The tasks that use the published workflow. */
  taskUse?: WorkflowTaskUse;
  workflowTaskUseGet?: () => Promise<WorkflowTaskUse>;
  /** The host deletes a workflow only when this resolves. */
  deleteHeld?: Promise<void>;
  tasksState?: ReturnType<typeof createTasksStateFixture>;
  workflowActions?: ReturnType<typeof createTaskWorkflowActionsFixture>;
  selectWorkspace?: (workspaceId: string) => Promise<void>;
  /** The open repositories. The fixture has one by default. */
  workspaces?: WorkspaceRecord[];
  /** Shows the toasts of the page. */
  withToaster?: boolean;
}) => {
  // The host forgets a deleted workflow, as the library reads it next.
  const deleted = new Set<string>();
  const connection = createTestClientConnection({
    client: {
      workflowLibraryList: async () => {
        const value = library(libraryOptions);
        const kept = value.workflows.filter(
          ({ id, source }) => !deleted.has(id) && (!builtinOnly || source === "builtin"),
        );
        return { ...value, workflows: kept };
      },
      workflowDelete: async ({ workflowId }) => {
        await deleteHeld;
        deleted.add(workflowId);
      },
      workflowAvailabilitySet,
      workflowDefaultSet,
      workflowPublish,
      workflowTaskMovesGet,
      workflowVersionsList: async () => [
        {
          version: 2,
          publishedAt: "2026-11-01T10:00:00Z",
          taskCount:
            taskUse.closedTaskCount +
            taskUse.openTasks.reduce((sum, group) => sum + group.tasks.length, 0),
        },
      ],
      workflowTaskUseGet,
      // A new workflow, whose check warns that no transition leaves Backlog.
      workflowDocumentGet: async ({ workflowId }) => ({
        workflowId,
        source: "custom",
        kind: "draft",
        version: null,
        latestVersion: null,
        draftUpdatedAtMs: 1,
        document: newWorkflowDocument(workflowId, workflowId),
      }),
    },
  });
  const overrides: Parameters<typeof createWorkspaceStateFixture>[0] = withWorkspace
    ? { selectWorkspace }
    : { activeWorkspace: null };
  if (workspaces) overrides.workspaces = workspaces;
  const workspace = createWorkspaceStateFixture(overrides);
  return render(
    <QueryProvider connection={connection}>
      <SwitchableWorkspace initial={workspace}>
        <TasksStateContext value={tasksState}>
          <TaskWorkflowActionsContext value={workflowActions}>
            <MemoryRouter>
              <WorkflowsPage />
              {withToaster ? <AppToaster /> : null}
            </MemoryRouter>
          </TaskWorkflowActionsContext>
        </TasksStateContext>
      </SwitchableWorkspace>
    </QueryProvider>,
  );
};

const rows = () =>
  within(screen.getByRole("region", { name: "Workflow list" })).getAllByRole("listitem");

/** Opens the "…" menu of a row and returns its command by label. */
const menuCommand = async (rowName: string, command: string) => {
  const trigger = await screen.findByRole("button", { name: `Actions for ${rowName}` });
  fireEvent.keyDown(trigger, { key: "Enter" });
  await screen.findByRole("menu");
  return screen.queryByRole("menuitem", { name: command });
};

/** Opens Publish from the menu of Idea, whose draft has warnings, once its check is done. */
const openIdeaPublish = async () => {
  fireEvent.click((await menuCommand("Idea", "Publish"))!);
  const dialog = await screen.findByRole("dialog", { name: "Publish the draft" });
  const publish = await within(dialog).findByRole("button", { name: "Publish anyway" });
  await waitFor(() => expect(publish.hasAttribute("disabled")).toBe(false));
  return { dialog, publish };
};

const closeMenu = () =>
  fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" });

describe("WorkflowsPage", () => {
  test("lists the built-in workflow first, then the custom workflows with their status", async () => {
    renderPage({ withWorkspace: false });
    await waitFor(() => expect(rows()).toHaveLength(3));
    const [builtin, idea, review] = rows();
    expect(builtin!.textContent).toContain("Spec, Plan, Build");
    expect(builtin!.textContent).toContain("Built-in");
    expect(idea!.textContent).toContain("Draft");
    expect(idea!.textContent).toContain("3 to check");
    expect(review!.textContent).toContain("Version 2 · Unpublished changes");
    expect(review!.textContent).toContain("2 problems to fix");
  });

  test("gives every custom workflow the same actions, with Export off until a version exists", async () => {
    renderPage({ withWorkspace: false });
    await waitFor(() => expect(rows()).toHaveLength(3));
    expect(await menuCommand("Spec, Plan, Build", "Export as YAML")).toBeNull();
    expect(screen.queryByRole("menuitem", { name: "Delete" })).toBeNull();
    expect(screen.getByRole("menuitem", { name: "View" })).toBeTruthy();
    closeMenu();
    const ideaExport = await menuCommand("Idea", "Export as YAML Publish a version first.");
    expect(ideaExport?.hasAttribute("data-disabled")).toBe(true);
    expect(screen.getByRole("menuitem", { name: "Delete" })).toBeTruthy();
    expect(screen.getByRole("menuitem", { name: "Open in the editor" })).toBeTruthy();
    closeMenu();
    const reviewExport = await menuCommand("Review flow", "Export as YAML");
    expect(reviewExport?.hasAttribute("data-disabled")).toBe(false);
  });

  test("shows where each workflow is available, with or without a selected repository", async () => {
    renderPage({
      withWorkspace: false,
      libraryOptions: { reviewAvailability: { mode: "except", workspaceIds: ["workspace-1"] } },
    });
    await waitFor(() => expect(rows()).toHaveLength(3));
    const [builtin, idea, review] = rows();
    expect(builtin!.textContent).toContain("All repositories");
    expect(idea!.textContent).toContain("All repositories");
    expect(review!.textContent).toContain("All except OpenDucktor");
    expect(screen.queryAllByRole("switch")).toHaveLength(0);
  });

  test("marks the default, and offers Make default only to a published workflow for all", async () => {
    renderPage({
      withWorkspace: true,
      libraryOptions: { reviewAvailability: { mode: "only", workspaceIds: ["workspace-1"] } },
    });
    await waitFor(() => expect(rows()).toHaveLength(3));
    expect(rows()[0]!.textContent).toContain("Default");
    expect(await menuCommand("Spec, Plan, Build", "Make it the default")).toBeNull();
    closeMenu();
    const idea = await menuCommand("Idea", "Make it the default Publish a version first.");
    expect(idea?.hasAttribute("data-disabled")).toBe(true);
    closeMenu();
    // A workflow that some repositories cannot use can still become the default, in a dialog.
    const review = await menuCommand("Review flow", "Make it the default");
    expect(review?.hasAttribute("data-disabled")).toBe(false);
  });

  test("makes a limited workflow available to all repositories, then the default", async () => {
    const calls: string[] = [];
    const workflowAvailabilitySet = mock(
      async (input: WorkflowLibraryInputs["workflow_availability_set"]) => {
        calls.push(`availability:${input.availability.mode}`);
      },
    );
    const workflowDefaultSet = mock(
      async (input: WorkflowLibraryInputs["workflow_default_set"]) => {
        calls.push(`default:${input.workflowId}`);
      },
    );
    renderPage({
      withWorkspace: true,
      workflowAvailabilitySet,
      workflowDefaultSet,
      libraryOptions: { reviewAvailability: { mode: "only", workspaceIds: ["workspace-1"] } },
    });
    fireEvent.click((await menuCommand("Review flow", "Make it the default"))!);
    const dialog = await screen.findByRole("dialog", { name: "Make it the default" });
    expect(dialog.textContent).toContain("Make it available to all repositories. Now: Only");
    fireEvent.click(within(dialog).getByRole("button", { name: "Make it the default" }));
    await waitFor(() => expect(calls).toEqual(["availability:all", "default:review-flow"]));
    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: "Make it the default" })).toBeNull(),
    );
  });

  test("opens the publish dialog from the Publish button of a draft row", async () => {
    renderPage({ withWorkspace: true, libraryOptions: { reviewLatestVersion: null } });
    await waitFor(() => expect(rows()).toHaveLength(3));
    const [, idea, review] = rows();
    const publish = within(idea!).getByRole("button", { name: "Publish Idea" });
    // A draft with problems offers no Publish button.
    expect(within(review!).queryByRole("button", { name: "Publish Review flow" })).toBeNull();
    fireEvent.click(publish);
    const dialog = await screen.findByRole("dialog", { name: "Publish the draft" });
    fireEvent.click(await within(dialog).findByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(document.activeElement === publish).toBe(true));
  });

  test("gives the focus to the row menu when a publication removes the Publish button", async () => {
    // The library reads these options on each read, so the publication changes the next read.
    const libraryOptions: Parameters<typeof library>[0] = { reviewLatestVersion: null };
    renderPage({
      withWorkspace: true,
      libraryOptions,
      workflowPublish: async () => {
        libraryOptions.ideaLatestVersion = 1;
        libraryOptions.ideaDraft = null;
        return { outcome: "published", version: 1 };
      },
    });
    const menuButton = await screen.findByRole("button", { name: "Actions for Idea" });
    fireEvent.click(screen.getByRole("button", { name: "Publish Idea" }));
    const dialog = await screen.findByRole("dialog", { name: "Publish the draft" });
    const publish = await within(dialog).findByRole("button", { name: "Publish anyway" });
    await waitFor(() => expect(publish.hasAttribute("disabled")).toBe(false));
    fireEvent.click(publish);
    await waitFor(() => expect(document.activeElement === menuButton).toBe(true));
  });

  test("limits a workflow to the repositories that the user checks", async () => {
    const workflowAvailabilitySet = mock(
      async (_input: WorkflowLibraryInputs["workflow_availability_set"]) => {},
    );
    renderPage({ withWorkspace: true, workflowAvailabilitySet });
    fireEvent.click(
      await screen.findByRole("button", {
        name: "Availability of Review flow: All repositories. Change it",
      }),
    );
    const dialog = await screen.findByRole("dialog");
    fireEvent.click(within(dialog).getByRole("radio", { name: /Only these/ }));
    fireEvent.click(await within(dialog).findByRole("checkbox", { name: /OpenDucktor/ }));
    fireEvent.click(within(dialog).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(workflowAvailabilitySet).toHaveBeenCalledTimes(1));
    expect(workflowAvailabilitySet.mock.calls[0]![0]).toEqual({
      workflowId: "review-flow",
      availability: { mode: "only", workspaceIds: ["workspace-1"] },
    });
  });

  test("searches a long list of repositories by name", async () => {
    const names = ["alpha", "beta", "gamma", "delta", "epsilon", "zeta", "eta"];
    renderPage({
      withWorkspace: true,
      workspaces: names.map((name) =>
        createWorkspaceRecordFixture({
          workspaceId: name,
          workspaceName: name,
          repoPath: `/code/${name}`,
        }),
      ),
    });
    fireEvent.click(
      await screen.findByRole("button", {
        name: "Availability of Review flow: All repositories. Change it",
      }),
    );
    const dialog = await screen.findByRole("dialog");
    fireEvent.click(within(dialog).getByRole("radio", { name: /Only these/ }));
    const search = within(dialog).getByLabelText("Search repositories");
    const repositories = () =>
      within(dialog)
        .getAllByRole("checkbox")
        .filter((box) => box !== within(dialog).getByRole("checkbox", { name: /^Select all/ }));
    expect(repositories()).toHaveLength(7);
    fireEvent.change(search, { target: { value: "ETA" } });
    // Beta, zeta, and eta.
    expect(repositories()).toHaveLength(3);
    fireEvent.click(within(dialog).getByRole("checkbox", { name: "Select all shown" }));
    expect(dialog.textContent).toContain("3 of 7 checked");
    fireEvent.change(search, { target: { value: "zeta" } });
    expect(within(dialog).getByRole("checkbox", { name: /zeta/ })).toBeTruthy();
    expect(repositories()).toHaveLength(1);
    fireEvent.change(search, { target: { value: "nothing" } });
    expect(dialog.textContent).toContain("No repository matches “nothing”.");
    fireEvent.change(search, { target: { value: "" } });
    const selectAll = within(dialog).getByRole("checkbox", { name: "Select all" });
    expect(selectAll.getAttribute("data-state")).toBe("indeterminate");
    fireEvent.click(selectAll);
    expect(dialog.textContent).toContain("7 of 7 checked");
    fireEvent.click(selectAll);
    expect(dialog.textContent).toContain("0 of 7 checked");
  });

  test("keeps a separate list for Only these and All except these", async () => {
    renderPage({
      withWorkspace: true,
      libraryOptions: { reviewAvailability: { mode: "only", workspaceIds: ["workspace-1"] } },
    });
    fireEvent.click(
      await screen.findByRole("button", {
        name: "Availability of Review flow: Only OpenDucktor. Change it",
      }),
    );
    const dialog = await screen.findByRole("dialog");
    const repository = () => within(dialog).getByRole("checkbox", { name: /OpenDucktor/ });
    expect(repository().getAttribute("data-state")).toBe("checked");
    fireEvent.click(within(dialog).getByRole("radio", { name: /All except these/ }));
    expect(repository().getAttribute("data-state")).toBe("unchecked");
    fireEvent.click(within(dialog).getByRole("radio", { name: /Only these/ }));
    expect(repository().getAttribute("data-state")).toBe("checked");
  });

  test("keeps the default workflow available to every repository", async () => {
    renderPage({ withWorkspace: true });
    fireEvent.click(
      await screen.findByRole("button", {
        name: "Availability of Spec, Plan, Build: All repositories. Change it",
      }),
    );
    const dialog = await screen.findByRole("dialog");
    expect(
      within(dialog)
        .getByRole("radio", { name: /Only these/ })
        .hasAttribute("disabled"),
    ).toBe(true);
    expect(dialog.textContent).toContain("Make another workflow the default to limit it.");
  });

  test("makes a workflow the default from its menu", async () => {
    const workflowDefaultSet = mock(
      async (_input: WorkflowLibraryInputs["workflow_default_set"]) => {},
    );
    renderPage({ withWorkspace: true, workflowDefaultSet });
    fireEvent.click((await menuCommand("Review flow", "Make it the default"))!);
    await waitFor(() =>
      expect(workflowDefaultSet).toHaveBeenCalledWith({ workflowId: "review-flow" }),
    );
  });

  test("offers Publish only for a custom workflow with a draft, and keeps it off while the draft has problems", async () => {
    renderPage({ withWorkspace: true });
    await waitFor(() => expect(rows()).toHaveLength(3));
    expect(await menuCommand("Spec, Plan, Build", "Publish")).toBeNull();
    closeMenu();
    const blocked = await menuCommand("Review flow", "Publish Fix the problems first.");
    expect(blocked?.hasAttribute("data-disabled")).toBe(true);
  });

  test("publishes the draft of a workflow from its menu", async () => {
    const workflowPublish = mock(
      async (
        _input: WorkflowLibraryInputs["workflow_publish"],
      ): Promise<WorkflowPublishResult> => ({
        outcome: "published",
        version: 1,
      }),
    );
    renderPage({
      withWorkspace: true,
      workflowPublish,
      libraryOptions: { reviewLatestVersion: null },
    });
    const { dialog, publish } = await openIdeaPublish();
    // The dialog checks the draft as the editor does, and links to the editor to fix it.
    expect(within(dialog).getByRole("heading", { name: /to check$/ })).toBeTruthy();
    expect(within(dialog).getByText(/No transition leaves/)).toBeTruthy();
    expect(within(dialog).getByRole("link", { name: "open the workflow" })).toBeTruthy();
    fireEvent.click(publish);
    await waitFor(() =>
      expect(workflowPublish).toHaveBeenCalledWith({ workflowId: "idea", moveTasks: [] }),
    );
    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: "Publish the draft" })).toBeNull(),
    );
  });

  test("keeps the warning link inactive while the publication runs, and shows its failure", async () => {
    let reject: (cause: Error) => void = () => {};
    const workflowPublish = mock(
      () =>
        new Promise<WorkflowPublishResult>((_resolve, fail) => {
          reject = fail;
        }),
    );
    renderPage({
      withWorkspace: true,
      workflowPublish,
      libraryOptions: { reviewLatestVersion: null },
    });
    const { dialog, publish } = await openIdeaPublish();
    const link = within(dialog).getByRole("link", { name: "open the workflow" });
    expect(link.closest("[inert]")).toBeNull();
    fireEvent.click(publish);
    await waitFor(() => expect(link.closest("[inert]")).not.toBeNull());
    reject(new Error("The host stopped."));
    expect(await within(dialog).findByText("The host stopped.")).toBeTruthy();
    expect(link.closest("[inert]")).toBeNull();
  });

  test("reads the tasks on older versions once while a new version publishes", async () => {
    const workflowTaskMovesGet = mock(async () => []);
    renderPage({
      withWorkspace: true,
      workflowPublish: async () => ({ outcome: "published", version: 2 }),
      workflowTaskMovesGet,
      libraryOptions: { reviewLatestVersion: null, ideaLatestVersion: 1 },
    });
    fireEvent.click((await openIdeaPublish()).publish);
    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: "Publish the draft" }) === null).toBe(true),
    );
    // The publication marks the task list stale, and the dialog reads nothing until it closes.
    expect(workflowTaskMovesGet).toHaveBeenCalledTimes(1);
  });

  test("says when the warnings of a draft could not load, and still offers Publish anyway", async () => {
    // The check reads Review flow from the catalog, which has no published custom workflow.
    renderPage({ withWorkspace: true });
    const { dialog } = await openIdeaPublish();
    expect(within(dialog).getByText(/^The warnings could not load\./)).toBeTruthy();
  });

  test("gives the focus back to the row menu when the publish dialog closes", async () => {
    renderPage({ withWorkspace: true, libraryOptions: { reviewLatestVersion: null } });
    fireEvent.click((await menuCommand("Idea", "Publish"))!);
    const dialog = await screen.findByRole("dialog", { name: "Publish the draft" });
    fireEvent.click(await within(dialog).findByRole("button", { name: "Cancel" }));
    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: "Publish the draft" })).toBeNull(),
    );
    const menuButton = screen.getByRole("button", { name: "Actions for Idea" });
    await waitFor(() => expect(document.activeElement === menuButton).toBe(true));
  });

  test("gives the focus back to the availability button that opened its dialog", async () => {
    renderPage({ withWorkspace: true });
    const opener = await screen.findByRole("button", { name: /^Availability of Idea:/ });
    fireEvent.click(opener);
    const dialog = await screen.findByRole("dialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await waitFor(() => expect(document.activeElement === opener).toBe(true));
  });

  test("moves the focus to the workflow list when the deleted row is gone", async () => {
    renderPage({ withWorkspace: true });
    const list = await screen.findByRole("region", { name: "Workflow list" });
    fireEvent.click((await menuCommand("Idea", "Delete"))!);
    const dialog = await screen.findByRole("dialog", { name: "Delete workflow" });
    const confirm = await within(dialog).findByRole("button", { name: "Delete workflow" });
    await waitFor(() => expect(confirm.hasAttribute("disabled")).toBe(false));
    fireEvent.click(confirm);
    // A role query of the whole page is slow here, so the checks read the page directly.
    await waitFor(() => expect(list.querySelectorAll("li")).toHaveLength(2));
    await waitFor(() => expect(document.activeElement === list).toBe(true));
    expect(document.querySelector('[role="dialog"]')).toBeNull();
  });

  test("reads nothing of a deleted workflow while the delete finishes", async () => {
    const workflowTaskUseGet = mock(async () => ({ openTasks: [], closedTaskCount: 0 }));
    const { promise: deleteHeld, resolve: finishDelete } = Promise.withResolvers<void>();
    renderPage({ withWorkspace: true, workflowTaskUseGet, deleteHeld });
    const list = await screen.findByRole("region", { name: "Workflow list" });
    fireEvent.click((await menuCommand("Review flow", "Delete"))!);
    const dialog = await screen.findByRole("dialog", { name: "Delete workflow" });
    const confirm = await within(dialog).findByRole("button", { name: "Delete workflow" });
    await waitFor(() => expect(confirm.hasAttribute("disabled")).toBe(false));
    fireEvent.click(confirm);
    await waitFor(() => expect(confirm.hasAttribute("disabled")).toBe(true));
    finishDelete();
    await waitFor(() => expect(list.querySelectorAll("li")).toHaveLength(2));
    // The delete marks the reads of the workflow stale, and the host no longer has it.
    expect(workflowTaskUseGet).toHaveBeenCalledTimes(1);
  });

  test("closes the publish toast of a workflow that the user deletes", async () => {
    renderPage({
      withWorkspace: true,
      withToaster: true,
      libraryOptions: { reviewLatestVersion: null },
    });
    fireEvent.click((await openIdeaPublish()).publish);
    expect(await screen.findByText("Published version 1.")).toBeTruthy();
    fireEvent.click((await menuCommand("Idea", "Delete"))!);
    const deleteDialog = await screen.findByRole("dialog", { name: "Delete workflow" });
    fireEvent.click(await within(deleteDialog).findByRole("button", { name: "Delete workflow" }));
    // A failed check of an element prints the whole page, so the check compares to null instead.
    await waitFor(() => expect(screen.queryByText("Published version 1.") === null).toBe(true));
  });

  test("explains a workflow and opens the new workflow form while no custom workflow exists", async () => {
    renderPage({ withWorkspace: false, builtinOnly: true });
    const card = await screen.findByRole("region", { name: "Make a workflow of your own" });
    for (const step of ["1. Columns", "2. Transitions", "3. Agents", "4. Publish"])
      expect(within(card).getByText(step)).toBeTruthy();
    fireEvent.click(within(card).getByRole("button", { name: "New workflow" }));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByRole("radio", { name: /Copy of Spec, Plan, Build/ })).toBeTruthy();
    expect(within(dialog).getByRole("radio", { name: /Blank workflow/ })).toBeTruthy();
  });

  test("shows no empty-state card when a custom workflow exists", async () => {
    renderPage({ withWorkspace: false });
    await waitFor(() => expect(rows()).toHaveLength(3));
    expect(screen.queryByRole("region", { name: "Make a workflow of your own" })).toBeNull();
  });

  test("names each open task that stops the delete, with its repository and its state", async () => {
    renderPage({ withWorkspace: true, taskUse: otherRepoUse });
    fireEvent.click((await menuCommand("Review flow", "Delete"))!);
    const dialog = await screen.findByRole("dialog");
    await within(dialog).findByText("1 open task uses it. Close or delete it first.");
    const tasks = await within(dialog).findByRole("region", { name: "Open tasks in Other repo" });
    expect(tasks.textContent).toContain("Fix the login");
    expect(tasks.textContent).toContain("Backlog");
    expect(tasks.textContent).toContain("TASK-7");
    expect(within(dialog).queryByRole("button", { name: "Delete workflow" })).toBeNull();
    expect(within(dialog).getAllByRole("button", { name: "Close" }).length).toBeGreaterThan(0);
  });

  test("deletes a workflow that only closed tasks use, and keeps their versions", async () => {
    renderPage({ withWorkspace: true, taskUse: { openTasks: [], closedTaskCount: 2 } });
    fireEvent.click((await menuCommand("Review flow", "Delete"))!);
    const dialog = await screen.findByRole("dialog");
    expect(await within(dialog).findByRole("button", { name: "Delete workflow" })).toBeTruthy();
    expect(dialog.textContent).toContain(
      "Delete this workflow. Its closed tasks keep the versions that they use.",
    );
    expect(dialog.textContent).toContain("Keep its 1 published version for 2 closed tasks");
    expect(dialog.textContent).not.toContain("Delete its 1 published version");
  });

  test("opens the details of a task of this repository on the same page", async () => {
    const onOpenTaskDetails = mock((_taskId: string) => {});
    const selectWorkspace = mock(async (_workspaceId: string) => {});
    const taskUse: WorkflowTaskUse = {
      openTasks: [{ ...otherRepoUse.openTasks[0]!, workspaceId: "workspace-1" }],
      closedTaskCount: 0,
    };
    renderPage({
      withWorkspace: true,
      taskUse,
      selectWorkspace,
      workflowActions: createTaskWorkflowActionsFixture({ onOpenTaskDetails }),
    });
    fireEvent.click((await menuCommand("Review flow", "Delete"))!);
    const dialog = await screen.findByRole("dialog");
    fireEvent.click(await within(dialog).findByRole("button", { name: "Open task Fix the login" }));
    expect(onOpenTaskDetails).toHaveBeenCalledWith("TASK-7");
    expect(selectWorkspace).not.toHaveBeenCalled();
    expect(screen.getByRole("region", { name: "Workflow list" })).toBeTruthy();
  });

  test("selects the repository of a task of another repository, then opens its details", async () => {
    const onOpenTaskDetails = mock((_taskId: string) => {});
    // The switch ends after the delete dialog is gone, as a slow switch does.
    const switched = Promise.withResolvers<void>();
    const selectWorkspace = mock((_workspaceId: string) => switched.promise);
    renderPage({
      withWorkspace: true,
      taskUse: otherRepoUse,
      selectWorkspace,
      workflowActions: createTaskWorkflowActionsFixture({ onOpenTaskDetails }),
    });
    fireEvent.click((await menuCommand("Review flow", "Delete"))!);
    const dialog = await screen.findByRole("dialog");
    fireEvent.click(await within(dialog).findByRole("button", { name: "Open task Fix the login" }));
    expect(selectWorkspace).toHaveBeenCalledWith("other-repo");
    await waitFor(() => expect(document.querySelector('[role="dialog"]') === null).toBe(true));

    await act(async () => switched.resolve());

    await waitFor(() => expect(onOpenTaskDetails).toHaveBeenCalledWith("TASK-7"));
    expect(screen.getByRole("region", { name: "Workflow list" })).toBeTruthy();
  });

  test("stops the delete of the default workflow", async () => {
    renderPage({ withWorkspace: true, libraryOptions: { defaultWorkflowId: "review-flow" } });
    fireEvent.click((await menuCommand("Review flow", "Delete"))!);
    const dialog = await screen.findByRole("dialog");
    expect(
      await within(dialog).findByText(
        "It is the default workflow. Make another workflow the default first.",
      ),
    ).toBeTruthy();
    expect(within(dialog).queryByRole("button", { name: "Delete workflow" })).toBeNull();
  });

  test("lets a workflow that nothing uses be deleted", async () => {
    renderPage({ withWorkspace: true });
    fireEvent.click((await menuCommand("Review flow", "Delete"))!);
    const dialog = await screen.findByRole("dialog");
    await waitFor(() => expect(dialog.textContent).toContain("This cannot be undone."));
    expect(
      (await within(dialog).findByRole("region", { name: "What changes" })).textContent,
    ).toContain("Delete the workflow");
    expect(
      within(dialog).getByRole("button", { name: "Delete workflow" }).hasAttribute("disabled"),
    ).toBe(false);
  });

  test("lists workflow roles with the workflows that use them", async () => {
    renderPage({ withWorkspace: false });
    await waitFor(() => expect(screen.getByText("Workflow roles")).toBeTruthy());
    // Each workflow name is its own chip, since a name can hold a comma.
    const roles = screen.getByRole("region", { name: "Workflow roles" });
    expect(within(roles).getAllByText("Spec, Plan, Build").length).toBeGreaterThan(0);
    expect(within(roles).getAllByText("Review flow").length).toBeGreaterThan(0);
    expect(await menuCommand(builtinRole.label, "View")).toBeTruthy();
    expect(screen.queryByRole("menuitem", { name: "Delete" })).toBeNull();
  });

  test("gives the focus back to the role menu when the role form closes", async () => {
    renderPage({ withWorkspace: false });
    const menuButton = await screen.findByRole("button", {
      name: `Actions for ${builtinRole.label}`,
    });
    fireEvent.click((await menuCommand(builtinRole.label, "Duplicate"))!);
    const dialog = await screen.findByRole("dialog");
    fireEvent.click(await within(dialog).findByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(document.activeElement === menuButton).toBe(true));
  });
});
