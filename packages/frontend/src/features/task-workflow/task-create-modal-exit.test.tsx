import { afterEach, beforeEach, expect, mock, spyOn, test } from "bun:test";
import {
  ActiveWorkspaceContext,
  DocumentStateContext,
  TasksStateContext,
  WorkspaceScopeContext,
} from "@openducktor/frontend-core/app-state/app-state-contexts";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import type { ReactElement } from "react";
import * as taskDetailsFormModule from "@/components/features/task-composer/task-details-form";
import { TaskCreateModal } from "@/components/features/task-create/task-create-modal";
import {
  createTaskCardFixture,
  createTasksStateFixture,
  createWorkspaceRecordFixture,
} from "@/test-utils/shared-test-fixtures";
import { WorkflowTestProvider } from "@/test-utils/workflow-provider";
import { useTaskWorkflowComposer } from "./use-task-workflow-composer";

const workspace = createWorkspaceRecordFixture({
  workspaceId: "workspace-1",
  workspaceName: "Workspace",
});
const task = createTaskCardFixture({ id: "task-1", title: "Saved task" });
const tasks = [task];
const tasksState = createTasksStateFixture({
  tasks,
  tasksAreCurrent: true,
  createTask: async () => {},
  updateTask: async () => {},
});
const documentState = {
  loadDocument: async () => ({ markdown: "", updatedAt: null }),
  saveDocument: async () => ({ updatedAt: "2026-07-25T10:00:00.000Z" }),
};

function ComposerFlow(): ReactElement {
  const { onCreateTask, onEdit, composer } = useTaskWorkflowComposer({
    activeWorkspace: workspace,
    tasks,
  });
  const { present, ...modal } = composer;
  return (
    <>
      <button type="button" onClick={() => onCreateTask({ initialTitle: "Draft" })}>
        Open create
      </button>
      <button type="button" onClick={() => onEdit(task.id)}>
        Open edit
      </button>
      {present ? <TaskCreateModal {...modal} /> : null}
    </>
  );
}

const renderComposerFlow = (state = tasksState) =>
  render(
    <WorkflowTestProvider>
      <WorkspaceScopeContext value={{ workspaces: [workspace], activeWorkspace: workspace }}>
        <ActiveWorkspaceContext
          value={{ activeWorkspace: workspace, setActiveWorkspace: () => {} }}
        >
          <TasksStateContext value={state}>
            <DocumentStateContext value={documentState}>
              <ComposerFlow />
            </DocumentStateContext>
          </TasksStateContext>
        </ActiveWorkspaceContext>
      </WorkspaceScopeContext>
    </WorkflowTestProvider>,
  );

let restoreSpies: (() => void) | null = null;

beforeEach(() => {
  const form = spyOn(taskDetailsFormModule, "TaskDetailsForm").mockImplementation(() => (
    <div>Task details</div>
  ));
  // happy-dom does not load dialog.css, so Radix Presence would remove a closed dialog at once,
  // and `useDialogPresence` would read no exit time.
  document.documentElement.style.setProperty("--modal-close-dur", "150ms");
  const nativeGetComputedStyle = globalThis.getComputedStyle;
  const computedStyle = spyOn(globalThis, "getComputedStyle").mockImplementation((element) => {
    const style = nativeGetComputedStyle(element);
    const slot = element.getAttribute("data-slot");
    if (slot !== "dialog-content" && slot !== "dialog-positioner") return style;
    return Object.create(style, {
      animationName: {
        get: () => `${slot}-${element.getAttribute("data-state") === "open" ? "in" : "out"}`,
      },
      getPropertyValue: { value: style.getPropertyValue.bind(style) },
    });
  });
  restoreSpies = () => {
    form.mockRestore();
    computedStyle.mockRestore();
    document.documentElement.style.removeProperty("--modal-close-dur");
  };
});

afterEach(() => {
  restoreSpies?.();
  restoreSpies = null;
});

test.each([
  {
    mode: "create",
    title: "Create task",
    description: "Create a task in Workspace.",
    submit: "Create task",
  },
  {
    mode: "edit",
    title: "Edit task",
    description: "Edit the details and documents of task-1.",
    submit: "Save changes",
  },
])(
  "keeps the $mode form unchanged and without an error while the saved dialog closes",
  async ({ mode, title, description, submit }) => {
    renderComposerFlow();
    fireEvent.click(screen.getByRole("button", { name: `Open ${mode}` }));
    if (mode === "create") fireEvent.click(screen.getByRole("button", { name: /^Task Standard/ }));

    const dialog = within(screen.getByRole("dialog", { name: title }));
    await act(async () => {
      fireEvent.click(dialog.getByRole("button", { name: submit }));
    });

    // The dialog stays on screen for its exit animation after a successful save.
    const closing = document.querySelector<HTMLElement>('[data-slot="dialog-content"]')!;
    expect(closing.getAttribute("data-state")).toBe("closed");
    expect({
      title: closing.querySelector('[data-slot="dialog-header"] h2')?.textContent,
      description: closing.querySelector('[data-slot="dialog-header"] p')?.textContent,
      footerError: closing.querySelector('[data-slot="dialog-footer"] p')?.textContent ?? null,
    }).toEqual({ title, description, footerError: null });
  },
);

test.each([
  { mode: "create", title: "Create task", submit: "Create task" },
  { mode: "edit", title: "Edit task", submit: "Save changes" },
])("closes the $mode dialog before the host replies", async ({ mode, title, submit }) => {
  const reply = Promise.withResolvers<void>();
  const save = mock(async () => reply.promise);
  renderComposerFlow({ ...tasksState, createTask: save, updateTask: save });
  fireEvent.click(screen.getByRole("button", { name: `Open ${mode}` }));
  if (mode === "create") fireEvent.click(screen.getByRole("button", { name: /^Task Standard/ }));

  const dialog = within(screen.getByRole("dialog", { name: title }));
  act(() => {
    fireEvent.click(dialog.getByRole("button", { name: submit }));
  });

  expect(save).toHaveBeenCalledTimes(1);
  const closing = document.querySelector<HTMLElement>('[data-slot="dialog-content"]')!;
  expect(closing.getAttribute("data-state")).toBe("closed");
  expect(closing.querySelector('[data-slot="dialog-footer"] p')).toBeNull();
  await act(async () => {
    reply.resolve();
    await reply.promise;
  });
});

test("reopens a failed new task with its error from the Reopen action of the failure message", async () => {
  let reopen: (() => void) | undefined;
  const createTask = mock(
    async (...args: Parameters<typeof tasksState.createTask>): Promise<void> => {
      reopen = args[3]?.onClick;
      throw new Error("Save failed");
    },
  );
  renderComposerFlow({ ...tasksState, createTask });
  fireEvent.click(screen.getByRole("button", { name: "Open create" }));
  fireEvent.click(screen.getByRole("button", { name: /^Task Standard/ }));
  await act(async () => {
    fireEvent.click(
      within(screen.getByRole("dialog", { name: "Create task" })).getByRole("button", {
        name: "Create task",
      }),
    );
  });
  expect(document.querySelector('[data-slot="dialog-content"]')?.getAttribute("data-state")).toBe(
    "closed",
  );

  // The reopened form reads its workflows again.
  await act(async () => {
    reopen?.();
    await Promise.resolve();
  });

  const reopened = within(screen.getByRole("dialog", { name: "Create task" }));
  expect(reopened.getByText("Task details", { selector: "div" })).toBeTruthy();
  expect(reopened.getByText("Save failed")).toBeTruthy();
});
