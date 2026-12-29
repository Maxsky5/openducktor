import { specPlanBuildWorkflow } from "@openducktor/workflows";
import { createReviewTaskWorkflow } from "@openducktor/workflows/test-support";

import { afterEach, beforeEach, describe, expect, mock, spyOn, test } from "bun:test";
import type { ComposerState } from "@openducktor/frontend-core/tasks/create/task-composer-types";
import type { TaskCreateWorkspacePicker } from "@openducktor/frontend-core/tasks/create/use-task-create-workspace";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryProvider } from "@/test-utils/query-provider";
import { act, createElement } from "react";
import {
  createTaskCardFixture,
  createWorkspaceRecordFixture,
} from "@/test-utils/shared-test-fixtures";
import * as taskDetailsFormModule from "@/components/features/task-composer/task-details-form";
import * as taskCreateModalControllerModule from "./use-task-create-modal-controller";
import {
  TEST_RUNNER_ID,
  testTwoRunnerWorkspace,
  testWorkspaceRecordCheckouts,
} from "@openducktor/frontend-core/test-support/runner-fixture";

const taskCreateDiscardDialogModule = await import("./task-create-discard-dialog");
const taskDocumentEditorModule =
  await import("@/components/features/task-composer/task-document-editor");
let testSpies: Array<{ mockRestore(): void }> = [];

const noDocumentSaveInProgress = (): "spec" | "plan" | null => null;
const noFooterError = (): string | null => null;

const emptyDocument = {
  serverMarkdown: "",
  draftMarkdown: "",
  updatedAt: null,
  isLoading: false,
  loaded: true,
  error: null,
};

const workspacePickerFixture = (
  overrides: Partial<TaskCreateWorkspacePicker> = {},
): TaskCreateWorkspacePicker => ({
  target: null,
  selected: null,
  choices: [],
  canChange: false,
  isLocked: false,
  blockedReason: null,
  select: () => {},
  removeImages: () => {},
  ...overrides,
});

const controllerMock: ReturnType<
  typeof taskCreateModalControllerModule.useTaskCreateModalController
> = {
  taskWorkflow: specPlanBuildWorkflow,
  issueTypeChoices: specPlanBuildWorkflow.definition.issueTypes.map(
    ({ id, label, description, icon }) => ({
      value: id,
      label,
      description: description ?? "",
      guidance: description ?? "",
      icon,
    }),
  ),
  issueTypeAction: null,
  typeStepChoices: specPlanBuildWorkflow.definition.issueTypes.map(
    ({ id, label, description, icon }) => ({
      value: id,
      label,
      description: description ?? "",
      guidance: description ?? "",
      icon,
    }),
  ),
  workflowSummary: undefined,
  defaultWorkflowId: specPlanBuildWorkflow.reference.id,
  workflowsForType: [],
  selectWorkflow: (_workflowId: string) => {},
  workflowSource: null,
  workflowSourceError: null,
  workflowRead: {
    checkout: { error: null, issues: null },
    repositorySource: undefined,
    taskWorkflow: specPlanBuildWorkflow,
    workflowChoices: [specPlanBuildWorkflow],
    defaultWorkflow: specPlanBuildWorkflow,
    pending: false,
    error: null,
    selectionError: null,
  },
  mode: "edit",
  workspaceId: "workspace-1",
  onDialogOpenChange: (_open: boolean) => {},
  isBusy: false,
  isFormDisabled: false,
  isRecoveryBlocked: false,
  isSaveOrRecoveryLocked: false,
  step: "details",
  setStep: (_step: "type" | "workflow" | "details") => {},
  steps: ["type", "details"],
  stepAfter: null,
  stepBefore: null,
  editSection: { artifactCode: "spec" },
  isTaskDraftDirty: false,
  dirtyDocuments: { spec: false, plan: false },
  requestSectionChange: (
    _section: import("@openducktor/frontend-core/tasks/create/task-composer-types").EditTaskSection,
  ) => {},
  isTypeStepVisible: false,
  isWorkflowStepVisible: false,
  selectedCreateIssueType: "task",
  selectCreateIssueType: (_issueType: string) => {},
  activeDocumentSection: "spec",
  activeDraft: "# Spec",
  views: {
    spec: "split",
    plan: "split",
  },
  setDocumentView: (_section: string, _view: "write" | "split" | "preview") => {},
  activeDocument: { ...emptyDocument },
  documents: {
    spec: { ...emptyDocument },
    plan: { ...emptyDocument },
  },
  isSavingDocument: noDocumentSaveInProgress(),
  isActiveDocumentDirty: false,
  updateDocumentDraft: (_section: string, _value: string) => {},
  loadDocumentSection: async (_section: string, _force?: boolean) => {},
  state: {
    issueType: "task",
    removeWorktreeOnClose: null,
    title: "Task",
    priority: 2,
    description: "",
    labels: [],
  },
  priorityOptions: [],
  knownLabels: [],
  labelsError: null,
  updateState: (_patch: Partial<ComposerState>) => {},
  footerError: noFooterError(),
  footerErrorOutcomeUnknown: false,
  workspacePicker: null,
  destinationError: noFooterError(),
  isEditingDocument: true,
  close: async () => {},
  discardCurrentDocumentDraft: () => {},
  taskId: "TASK-123",
  saveActiveDocument: async () => {},
  submit: async () => {},
  pendingDiscardIntent: null,
  clearPendingDiscardIntent: () => {},
  confirmDiscard: async () => {},
  stageDescriptionImage: async () => {
    throw new Error("Image staging is not used in this test.");
  },
  descriptionAssetUploads: [],
  descriptionAssetPreviews: new Map(),
};

let controllerForTest = controllerMock;

describe("TaskCreateModal", () => {
  let TaskCreateModal: typeof import("./task-create-modal").TaskCreateModal;

  beforeEach(async () => {
    testSpies = [
      spyOn(taskCreateDiscardDialogModule, "TaskCreateDiscardDialog").mockImplementation(() =>
        createElement("div", { "data-testid": "mock-task-create-discard-dialog" }),
      ),
      spyOn(taskCreateModalControllerModule, "useTaskCreateModalController").mockImplementation(
        () => controllerForTest,
      ),
      spyOn(taskDocumentEditorModule, "TaskDocumentEditor").mockImplementation(() =>
        createElement("div", null, "Mock task document editor"),
      ),
    ];
    ({ TaskCreateModal } = await import("./task-create-modal"));
  });

  afterEach(() => {
    for (const testSpy of testSpies) testSpy.mockRestore();
    testSpies = [];
    controllerForTest = controllerMock;
  });

  test("a picked workflow that is gone keeps the title on screen beside the reason", async () => {
    const error = "Runner offline. Reconnect Studio to continue.";
    controllerForTest = {
      ...controllerMock,
      mode: "create",
      taskId: null,
      taskWorkflow: undefined,
      workflowRead: {
        ...controllerMock.workflowRead,
        taskWorkflow: undefined,
        selectionError: error,
      },
      activeDocumentSection: null,
      isEditingDocument: false,
      state: { ...controllerMock.state, title: "My task" },
      footerError: error,
    };
    const rendered = render(
      createElement(TaskCreateModal, { open: true, onOpenChange: () => {}, tasks: [] }),
      { wrapper: QueryProvider },
    );
    try {
      expect(screen.getByDisplayValue("My task")).toBeTruthy();
      expect(screen.getAllByText(error)).toHaveLength(1);
    } finally {
      await act(async () => rendered.unmount());
    }
  });

  test("the workflow step asks which runner adds its repository workflows", async () => {
    const select = mock((_runnerId: string | null) => {});
    const { list, remote } = testTwoRunnerWorkspace();
    controllerForTest = {
      ...controllerMock,
      mode: "create",
      taskId: null,
      step: "workflow",
      isWorkflowStepVisible: true,
      workflowsForType: [specPlanBuildWorkflow],
      workflowSource: {
        runnerId: TEST_RUNNER_ID,
        options: [
          { runner: list.runners[0]!, problem: null, disabled: false },
          { runner: { ...remote, status: "offline" }, problem: "Offline", disabled: true },
        ],
        issues: "review.yaml is not valid.",
        longestList: 1,
        select,
      },
      activeDocumentSection: null,
      isEditingDocument: false,
    };
    const rendered = render(
      createElement(TaskCreateModal, { open: true, onOpenChange: () => {}, tasks: [] }),
      { wrapper: QueryProvider },
    );
    try {
      const source = within(screen.getByRole("radiogroup", { name: "Repository workflows" }));
      expect(source.getByRole("radio", { checked: true }).textContent).toBe("This computer");
      expect(source.getByRole("radio", { name: "Studio · Offline" })).toHaveProperty(
        "disabled",
        true,
      );
      expect(screen.getByText("review.yaml is not valid.")).toBeTruthy();
      fireEvent.click(source.getByRole("radio", { name: "None" }));
      expect(select).toHaveBeenCalledWith(null);
    } finally {
      await act(async () => rendered.unmount());
    }
  });

  test("a workflow that loads keeps the title on screen and blocks only the save", async () => {
    controllerForTest = {
      ...controllerMock,
      mode: "create",
      taskId: null,
      taskWorkflow: undefined,
      workflowRead: { ...controllerMock.workflowRead, taskWorkflow: undefined, pending: true },
      activeDocumentSection: null,
      isEditingDocument: false,
      state: { ...controllerMock.state, title: "My task" },
    };
    const rendered = render(
      createElement(TaskCreateModal, { open: true, onOpenChange: () => {}, tasks: [] }),
      { wrapper: QueryProvider },
    );
    try {
      expect(screen.getByDisplayValue("My task")).toHaveProperty("disabled", false);
      expect(screen.getByRole("button", { name: "Create task" })).toHaveProperty("disabled", true);
    } finally {
      await act(async () => rendered.unmount());
    }
  });

  test("returns keyboard focus to the control that opened the task dialog", async () => {
    controllerForTest = {
      ...controllerMock,
      mode: "create",
      taskId: null,
      step: "type",
      isTypeStepVisible: true,
      activeDocumentSection: null,
      isEditingDocument: false,
    };
    const trigger = document.createElement("button");
    trigger.textContent = "New task";
    document.body.append(trigger);
    trigger.focus();
    const props = { open: true, onOpenChange: () => {}, tasks: [] };
    const rendered = render(createElement(TaskCreateModal, props));
    try {
      const dialog = screen.getByRole("dialog", { name: "Create task" });
      await waitFor(() => expect(dialog.contains(document.activeElement)).toBe(true), {
        timeout: 250,
      });
      await act(async () => {
        rendered.rerender(createElement(TaskCreateModal, { ...props, open: false }));
      });
      // Formatting DOM nodes on a failed poll can block the timer that restores focus.
      await waitFor(() => expect(document.activeElement === trigger).toBe(true), {
        timeout: 250,
      });
    } finally {
      await act(async () => rendered.unmount());
      trigger.remove();
    }
  });

  test("shows only the types first, then the workflows that take the picked type", async () => {
    const review = createReviewTaskWorkflow();
    const typeStep = {
      ...controllerMock,
      mode: "create" as const,
      taskId: null,
      step: "type" as const,
      isTypeStepVisible: true,
      selectedCreateIssueType: null,
      activeDocumentSection: null,
      isEditingDocument: false,
      steps: ["type", "workflow", "details"] as const,
    };
    controllerForTest = typeStep;
    const props = { open: true, onOpenChange: () => {}, tasks: [] };
    const rendered = render(createElement(TaskCreateModal, props));
    try {
      await screen.findByRole("dialog", { name: "Create task" });
      expect(screen.getAllByText("Workflow").length).toBeGreaterThan(0);
      expect(screen.queryByRole("radiogroup", { name: "Workflows" })).toBeNull();
      // Nothing to continue with before a type.
      expect(screen.queryByRole("button", { name: /Continue/ })).toBeNull();

      const picks: string[] = [];
      const nextSteps: string[] = [];
      controllerForTest = {
        ...typeStep,
        step: "workflow",
        isTypeStepVisible: false,
        isWorkflowStepVisible: true,
        workflowsForType: [specPlanBuildWorkflow, review],
        selectedCreateIssueType: "bug",
        steps: ["type", "workflow", "details"],
        stepAfter: "details",
        stepBefore: "type",
        selectWorkflow: (workflowId: string) => {
          picks.push(workflowId);
        },
        setStep: (nextStep: "type" | "workflow" | "details") => {
          nextSteps.push(nextStep);
        },
      };
      rendered.rerender(createElement(TaskCreateModal, { ...props }));
      const list = screen.getByRole("radiogroup", { name: "Workflows" });
      const picked = screen.getByRole("radio", { checked: true });
      expect(list.contains(picked)).toBe(true);
      expect(picked.textContent).toContain(specPlanBuildWorkflow.definition.label);
      expect(picked.textContent).toContain("Default");
      // The track reads as the path of a new task, from the first column to Done.
      const path = document.getElementById(picked.getAttribute("aria-describedby")!);
      expect(path?.textContent).toStartWith("Backlog, then ");
      expect(path?.textContent).toContain("(optional)");
      expect(path?.textContent).toEndWith("then Done");
      expect(screen.getAllByRole("radio")).toHaveLength(2);
      expect(screen.getByRole("button", { name: /Back/ })).toBeTruthy();
      expect(screen.getByRole("button", { name: /Continue/ })).toBeTruthy();
      // An arrow key only moves the pick, so a keyboard user can compare the workflows.
      fireEvent.keyDown(picked, { key: "ArrowDown" });
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 0));
      });
      expect(picks).toEqual([review.reference.id]);
      expect(nextSteps).toEqual([]);
      // A pointer click on a workflow picks it and goes on to the details, as a click on a type does.
      fireEvent.click(screen.getByRole("radio", { checked: false }), { detail: 1 });
      expect(nextSteps).toEqual(["details"]);
      // A click on the picked default workflow goes on too.
      fireEvent.click(picked, { detail: 1 });
      expect(nextSteps).toEqual(["details", "details"]);
    } finally {
      await act(async () => rendered.unmount());
    }
  });

  test("renders the edit modal shell for the document editor flow", async () => {
    const task = createTaskCardFixture({ id: "TASK-123" });
    const rendered = render(
      createElement(TaskCreateModal, {
        open: true,
        onOpenChange: () => {},
        tasks: [task],
        task,
      }),
    );

    expect(await screen.findByText("Edit task")).toBeTruthy();
    expect(screen.getByText("Mock task document editor")).toBeTruthy();
    expect(screen.getByText("Save Spec")).toBeTruthy();
    const dialog = screen.getByRole("dialog", { name: "Edit task" });
    const sections = within(dialog);
    const spec = sections.getByRole("button", { name: "Spec", pressed: true });
    expect(spec.closest('[role="tablist"]')).toBeNull();
    expect(sections.getByRole("button", { name: "Details", pressed: false })).toBeTruthy();
    const scrollRegion = dialog.querySelector("fieldset .overflow-y-auto");
    expect(scrollRegion?.closest("fieldset")?.classList.contains("min-h-0")).toBe(true);
    expect(scrollRegion?.closest("fieldset")?.classList.contains("flex")).toBe(true);

    await act(async () => {
      rendered.unmount();
    });
  });

  test("keeps its sections and its footer while a document loads", async () => {
    controllerForTest = {
      ...controllerMock,
      activeDocument: { ...emptyDocument, isLoading: true, loaded: false },
    };
    const task = createTaskCardFixture({ id: "TASK-123" });
    render(
      createElement(TaskCreateModal, { open: true, onOpenChange: () => {}, tasks: [task], task }),
    );

    const dialog = within(await screen.findByRole("dialog", { name: "Edit task" }));
    expect(dialog.getByRole("button", { name: "Details" })).toBeTruthy();
    expect(dialog.getByRole("button", { name: "Save Spec" })).toBeTruthy();
    expect(dialog.getByText("Mock task document editor")).toBeTruthy();
  });

  test("marks a picked repository workflow in the type and workflow of the details", async () => {
    controllerForTest = {
      ...controllerMock,
      mode: "create",
      taskId: null,
      editSection: "details",
      activeDocumentSection: null,
      isEditingDocument: false,
      taskWorkflow: specPlanBuildWorkflow,
      workflowSummary: {
        label: specPlanBuildWorkflow.definition.label,
        fromRepository: true,
      },
    };
    const shown: unknown[] = [];
    testSpies.push(
      spyOn(taskDetailsFormModule, "TaskDetailsForm").mockImplementation((props) => {
        shown.push(props.workflow);
        return createElement("div", null, "Mock task details form");
      }),
    );
    const rendered = render(
      createElement(TaskCreateModal, { open: true, onOpenChange: () => {}, tasks: [] }),
    );
    await screen.findByText("Mock task details form");
    expect(shown.at(-1)).toEqual({
      label: specPlanBuildWorkflow.definition.label,
      fromRepository: true,
    });
    await act(async () => {
      rendered.unmount();
    });
  });

  test("names the task workspace and blocks Create while that workspace is closed", async () => {
    controllerForTest = {
      ...controllerMock,
      mode: "create",
      taskId: null,
      editSection: "details",
      activeDocumentSection: null,
      isEditingDocument: false,
      workspacePicker: workspacePickerFixture({
        target: { workspaceId: "alpha", workspaceName: "Alpha" },
      }),
      destinationError: "Alpha is closed. Reopen it or pick another workspace to create this task.",
      footerError: "Alpha is closed. Reopen it or pick another workspace to create this task.",
    };
    testSpies.push(
      spyOn(taskDetailsFormModule, "TaskDetailsForm").mockImplementation(() =>
        createElement("div", null, "Mock task details form"),
      ),
    );
    const rendered = render(
      createElement(TaskCreateModal, { open: true, onOpenChange: () => {}, tasks: [] }),
    );

    expect(await screen.findByText("Create a task in Alpha.")).toBeTruthy();
    expect(
      screen.getByText("Alpha is closed. Reopen it or pick another workspace to create this task."),
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: "Create task" }).hasAttribute("disabled")).toBe(true);

    await act(async () => {
      rendered.unmount();
    });
  });

  test("tells apart workspaces with the same name by their repository", async () => {
    const alphaWork = createWorkspaceRecordFixture({
      workspaceId: "alpha-1",
      workspaceName: "Alpha",
      checkouts: testWorkspaceRecordCheckouts("/work/alpha"),
    });
    const alphaFork = createWorkspaceRecordFixture({
      workspaceId: "alpha-2",
      workspaceName: "Alpha",
      checkouts: testWorkspaceRecordCheckouts("/forks/alpha"),
    });
    controllerForTest = {
      ...controllerMock,
      mode: "create",
      taskId: null,
      editSection: "details",
      activeDocumentSection: null,
      isEditingDocument: false,
      workspaceId: "alpha-1",
      workspacePicker: workspacePickerFixture({
        target: { workspaceId: "alpha-1", workspaceName: "Alpha" },
        selected: alphaWork,
        choices: [alphaWork, alphaFork],
        canChange: true,
      }),
    };
    testSpies.push(
      spyOn(taskDetailsFormModule, "TaskDetailsForm").mockImplementation(() =>
        createElement("div", null, "Mock task details form"),
      ),
    );
    const rendered = render(
      createElement(TaskCreateModal, { open: true, onOpenChange: () => {}, tasks: [] }),
    );

    // The details step keeps the picker, so a closed workspace can be replaced from there. The
    // title line shows no path; the menu shows the repository of each workspace.
    const picker = await screen.findByRole("button", { name: "Workspace: Alpha" });
    expect(screen.queryByText("/work/alpha")).toBeNull();
    fireEvent.click(picker);
    expect(await screen.findByRole("option", { name: /\/work\/alpha/ })).toBeTruthy();
    expect(screen.getByRole("option", { name: /\/forks\/alpha/ })).toBeTruthy();

    await act(async () => {
      rendered.unmount();
    });
  });

  test("lets the type step pick the workspace while the workflow cannot load", async () => {
    const picked: string[] = [];
    let removedImages = 0;
    const alpha = createWorkspaceRecordFixture({ workspaceId: "alpha", workspaceName: "Alpha" });
    const createStep = {
      ...controllerMock,
      mode: "create" as const,
      taskId: null,
      step: "type" as const,
      isTypeStepVisible: true,
      editSection: "details" as const,
      activeDocumentSection: null,
      isEditingDocument: false,
      isFormDisabled: true,
      workspaceId: "alpha",
      workspacePicker: workspacePickerFixture({
        target: { workspaceId: "alpha", workspaceName: "Alpha" },
        selected: alpha,
        choices: [
          alpha,
          createWorkspaceRecordFixture({ workspaceId: "beta", workspaceName: "Beta" }),
        ],
        canChange: true,
        select: (workspaceId) => {
          picked.push(workspaceId);
        },
      }),
    };
    controllerForTest = createStep;
    const rendered = render(
      createElement(TaskCreateModal, { open: true, onOpenChange: () => {}, tasks: [] }),
    );

    const picker = await screen.findByRole("button", { name: "Workspace: Alpha" });
    expect(picker.textContent).toContain("Alpha");
    expect(picker.closest("fieldset")).toBeNull();
    fireEvent.click(picker);
    fireEvent.click(await screen.findByRole("option", { name: /Beta/ }));
    expect(picked).toEqual(["beta"]);

    controllerForTest = {
      ...createStep,
      workspacePicker: {
        ...createStep.workspacePicker,
        canChange: false,
        blockedReason: "Description images belong to this workspace.",
        removeImages: () => {
          removedImages += 1;
        },
      },
    };
    rendered.rerender(
      createElement(TaskCreateModal, { open: true, onOpenChange: () => {}, tasks: [] }),
    );
    const blockedPicker = screen.getByRole("button", { name: "Workspace: Alpha" });
    expect(blockedPicker.hasAttribute("disabled")).toBe(true);
    const hint = document.getElementById(blockedPicker.getAttribute("aria-describedby") ?? "");
    expect(hint?.textContent).toBe("Description images belong to this workspace.");
    fireEvent.click(screen.getByRole("button", { name: "Remove images" }));
    expect(removedImages).toBe(1);

    await act(async () => {
      rendered.unmount();
    });
  });

  test("lets the user pick the one open workspace while the chosen one is closed", async () => {
    const beta = createWorkspaceRecordFixture({ workspaceId: "beta", workspaceName: "Beta" });
    const chosen: string[] = [];
    controllerForTest = {
      ...controllerMock,
      mode: "create",
      taskId: null,
      editSection: "details",
      activeDocumentSection: null,
      isEditingDocument: false,
      workspacePicker: workspacePickerFixture({
        target: { workspaceId: "alpha", workspaceName: "Alpha" },
        choices: [beta],
        canChange: true,
        select: (workspaceId) => chosen.push(workspaceId),
      }),
      destinationError: "Alpha is closed. Reopen it or pick another workspace to create this task.",
    };
    testSpies.push(
      spyOn(taskDetailsFormModule, "TaskDetailsForm").mockImplementation(() =>
        createElement("div", null, "Mock task details form"),
      ),
    );
    const rendered = render(
      createElement(TaskCreateModal, { open: true, onOpenChange: () => {}, tasks: [] }),
    );

    await act(async () => {
      fireEvent.click(await screen.findByRole("button", { name: "Workspace: Alpha" }));
    });
    await act(async () => {
      fireEvent.click(screen.getByRole("option", { name: "Beta" }));
    });

    expect(chosen).toEqual(["beta"]);

    await act(async () => {
      rendered.unmount();
    });
  });

  test("shows a single open workspace as text, without a menu", async () => {
    const only = createWorkspaceRecordFixture({ workspaceId: "alpha", workspaceName: "Alpha" });
    controllerForTest = {
      ...controllerMock,
      mode: "create",
      taskId: null,
      step: "type",
      isTypeStepVisible: true,
      editSection: "details",
      activeDocumentSection: null,
      isEditingDocument: false,
      workspacePicker: workspacePickerFixture({
        target: { workspaceId: "alpha", workspaceName: "Alpha" },
        selected: only,
        choices: [only],
      }),
    };
    const rendered = render(
      createElement(TaskCreateModal, { open: true, onOpenChange: () => {}, tasks: [] }),
    );

    expect(await screen.findByText("Alpha")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Workspace: Alpha" })).toBeNull();

    await act(async () => {
      rendered.unmount();
    });
  });

  test("passes a linked issue's image context to the description form", async () => {
    controllerMock.isEditingDocument = false;
    controllerMock.editSection = "details";
    controllerMock.activeDocumentSection = null;
    const formSpy = spyOn(taskDetailsFormModule, "TaskDetailsForm").mockImplementation(() =>
      createElement("div", { "data-testid": "task-details-form" }),
    );
    testSpies.push(formSpy);
    const task = createTaskCardFixture({
      id: "TASK-123",
      sourceIssue: {
        providerId: "github",
        scope: "owner/repo",
        sourceId: "132",
        number: "132",
        url: "https://github.com/owner/repo/issues/132",
      },
    });

    try {
      const rendered = render(
        createElement(TaskCreateModal, {
          open: true,
          onOpenChange: () => {},
          tasks: [task],
          task,
        }),
      );
      try {
        expect(await screen.findByTestId("task-details-form")).toBeTruthy();
        expect(formSpy.mock.calls[0]?.[0].disabled).toBe(false);
        expect(formSpy.mock.calls[0]?.[0].issueImageContext).toEqual({
          workspaceId: "workspace-1",
          sourceId: "132",
          providerId: "github",
          taskId: "TASK-123",
        });
      } finally {
        await act(async () => rendered.unmount());
      }
    } finally {
      controllerMock.isEditingDocument = true;
      controllerMock.editSection = { artifactCode: "spec" };
      controllerMock.activeDocumentSection = "spec";
    }
  });

  test("keeps the description save lock clear during an image upload", async () => {
    controllerMock.isSavingDocument = null;
    controllerMock.isRecoveryBlocked = false;
    controllerMock.isSaveOrRecoveryLocked = false;
    controllerMock.isFormDisabled = true;
    controllerMock.isEditingDocument = false;
    controllerMock.editSection = "details";
    controllerMock.activeDocumentSection = null;
    controllerMock.descriptionAssetUploads = [
      { id: "upload-1", fileName: "draft.png", status: "uploading" },
    ];
    const formSpy = spyOn(taskDetailsFormModule, "TaskDetailsForm").mockImplementation(() =>
      createElement("div", { "data-testid": "task-details-form" }),
    );
    testSpies.push(formSpy);

    try {
      const rendered = render(
        createElement(TaskCreateModal, {
          open: true,
          onOpenChange: () => {},
          tasks: [],
          task: null,
        }),
      );
      try {
        const form = await screen.findByTestId("task-details-form");
        expect(form.closest("fieldset")?.disabled).toBe(true);
        expect(formSpy.mock.calls[0]?.[0].disabled).toBe(false);
      } finally {
        await act(async () => rendered.unmount());
      }
    } finally {
      controllerMock.isFormDisabled = false;
      controllerMock.isEditingDocument = true;
      controllerMock.editSection = { artifactCode: "spec" };
      controllerMock.activeDocumentSection = "spec";
      controllerMock.descriptionAssetUploads = [];
    }
  });

  test("locks mutation controls but keeps Close available after partial state", async () => {
    controllerMock.isRecoveryBlocked = true;
    controllerMock.isSaveOrRecoveryLocked = true;
    controllerMock.isFormDisabled = true;
    controllerMock.isEditingDocument = false;
    controllerMock.editSection = "details";
    controllerMock.activeDocumentSection = null;
    controllerMock.footerError =
      "Refresh before continuing. Task: created-task · Phase: compensate_create · Durable state: created_partial";
    const formSpy = spyOn(taskDetailsFormModule, "TaskDetailsForm").mockImplementation(() =>
      createElement("div", { "data-testid": "task-details-form" }),
    );
    testSpies.push(formSpy);
    const task = createTaskCardFixture({ id: "TASK-123" });

    try {
      const rendered = render(
        createElement(TaskCreateModal, {
          open: true,
          onOpenChange: () => {},
          tasks: [task],
          task,
        }),
      );

      expect(await screen.findByText(/created-task/)).toBeTruthy();
      const closeButton = screen
        .getAllByRole<HTMLButtonElement>("button", { name: "Close" })
        .find((button) => button.textContent === "Close");
      expect(closeButton?.disabled).toBe(false);
      expect(screen.getByRole<HTMLButtonElement>("button", { name: "Save changes" }).disabled).toBe(
        true,
      );
      expect(await screen.findByTestId("task-details-form")).toBeTruthy();
      expect(formSpy.mock.calls[0]?.[0].disabled).toBe(true);
      await act(async () => rendered.unmount());
    } finally {
      controllerMock.isRecoveryBlocked = false;
      controllerMock.isSaveOrRecoveryLocked = false;
      controllerMock.isFormDisabled = false;
      controllerMock.isEditingDocument = true;
      controllerMock.editSection = { artifactCode: "spec" };
      controllerMock.activeDocumentSection = "spec";
      controllerMock.footerError = null;
    }
  });
});
