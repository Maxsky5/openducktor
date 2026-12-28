import { expect, mock, spyOn, test } from "bun:test";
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
import { restoreAfterTestBody } from "@/test-utils/restore-after-test-body";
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
    selectWorkspace: async () => {},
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

/**
 * Renders the composer flow with its fakes, runs `body`, then removes them. The fakes stay until the
 * body ends, also when the body times out.
 */
const withComposerFlow = async (body: () => Promise<void>, state = tasksState): Promise<void> => {
  const form = spyOn(taskDetailsFormModule, "TaskDetailsForm").mockImplementation(() => (
    <div>Task details</div>
  ));
  // happy-dom does not load dialog.css, so Radix Presence would remove a closed dialog at once,
  // and `useDialogPresence` would read no exit time. The exit outlasts the test, so a slow machine
  // cannot remove the closing dialog before the test reads it.
  document.documentElement.style.setProperty("--modal-close-dur", "60s");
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
  const view = render(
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
  const restore = restoreAfterTestBody(() => {
    view.unmount();
    form.mockRestore();
    computedStyle.mockRestore();
    document.documentElement.style.removeProperty("--modal-close-dur");
  });
  try {
    await body();
  } finally {
    restore();
  }
};

const MODES = [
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
] as const;
type Mode = (typeof MODES)[number];

/** Opens the form of `mode` on its details step and returns the submit button. */
const openForm = ({ mode, title, submit }: Mode): HTMLElement => {
  fireEvent.click(screen.getByRole("button", { name: `Open ${mode}` }));
  if (mode === "create") fireEvent.click(screen.getByRole("button", { name: /^Task Standard/ }));
  return within(screen.getByRole("dialog", { name: title })).getByRole("button", { name: submit });
};
const closingDialog = (): HTMLElement =>
  document.querySelector<HTMLElement>('[data-slot="dialog-content"]')!;

test.each(MODES)(
  "keeps the $mode form unchanged and without an error while the saved dialog closes",
  (form) =>
    withComposerFlow(async () => {
      const submit = openForm(form);
      await act(async () => {
        fireEvent.click(submit);
      });

      // The dialog stays on screen for its exit animation after a successful save.
      const closing = closingDialog();
      expect(closing.getAttribute("data-state")).toBe("closed");
      expect({
        title: closing.querySelector('[data-slot="dialog-header"] h2')?.textContent,
        description: closing.querySelector('[data-slot="dialog-header"] p')?.textContent,
        footerError: closing.querySelector('[data-slot="dialog-footer"] p')?.textContent ?? null,
      }).toEqual({ title: form.title, description: form.description, footerError: null });
    }),
);

test.each(MODES)("closes the $mode dialog before the host replies", async (form) => {
  const reply = Promise.withResolvers<void>();
  const save = mock(async () => reply.promise);
  await withComposerFlow(
    async () => {
      const submit = openForm(form);
      act(() => {
        fireEvent.click(submit);
      });

      expect(save).toHaveBeenCalledTimes(1);
      expect(closingDialog().getAttribute("data-state")).toBe("closed");
      expect(closingDialog().querySelector('[data-slot="dialog-footer"] p')).toBeNull();
      await act(async () => {
        reply.resolve();
        await reply.promise;
      });
    },
    { ...tasksState, createTask: save, updateTask: save },
  );
});

test("reopens a failed new task with its error from the Reopen action of the failure message", async () => {
  let reopen: (() => void) | undefined;
  const createTask = mock(
    async (...args: Parameters<typeof tasksState.createTask>): Promise<void> => {
      reopen = args[3]?.onClick;
      throw new Error("Save failed");
    },
  );
  await withComposerFlow(
    async () => {
      const submit = openForm(MODES[0]);
      await act(async () => {
        fireEvent.click(submit);
      });
      expect(closingDialog().getAttribute("data-state")).toBe("closed");

      // The reopened form reads its workflows again.
      await act(async () => {
        reopen?.();
        await Promise.resolve();
      });

      const reopened = within(screen.getByRole("dialog", { name: "Create task" }));
      expect(reopened.getByText("Task details", { selector: "div" })).toBeTruthy();
      expect(reopened.getByText("Save failed")).toBeTruthy();
    },
    { ...tasksState, createTask },
  );
});
