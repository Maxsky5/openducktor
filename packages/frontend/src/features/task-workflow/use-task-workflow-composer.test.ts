import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import { QueryClientProvider } from "@tanstack/react-query";
import { waitFor } from "@testing-library/react";
import { taskQueryKeys } from "@openducktor/frontend-core/queries/tasks";
import { createElement, type PropsWithChildren } from "react";
import { createTestClientConnection } from "@openducktor/frontend-core/test-support/test-client-connection";
import { installReactActEnvironment } from "@openducktor/frontend-core/test-support/react-act-environment";
import { createHookHarness } from "@openducktor/frontend-core/test-support/react-hook-harness";
import { setupTestingLibraryFakeTimers } from "@openducktor/frontend-core/test-support/testing-library-fake-timers";
import {
  createTaskCardFixture,
  createWorkspaceRecordFixture,
  toWireTaskCard,
} from "@/test-utils/shared-test-fixtures";
import { useTaskWorkflowComposer } from "./use-task-workflow-composer";
import type { ResolvedTaskCard as TaskCard } from "@openducktor/workflows";

// A closed form keeps its content until a timer ends its exit. The fake clock holds that timer.
setupTestingLibraryFakeTimers();

type Props = Parameters<typeof useTaskWorkflowComposer>[0];

const task = createTaskCardFixture({ id: "odt-1" });
const workspaceA = createWorkspaceRecordFixture({ workspaceId: "w-a", workspaceName: "A" });
const workspaceB = createWorkspaceRecordFixture({ workspaceId: "w-b", workspaceName: "B" });
const selectWorkspace = mock(async (_workspaceId: string) => {});
const inA: Props = { activeWorkspace: workspaceA, tasks: [task], selectWorkspace };
const inB: Props = { activeWorkspace: workspaceB, tasks: [task], selectWorkspace };

let restoreReactActEnvironment: (() => void) | null = null;
let harness: ReturnType<
  typeof createHookHarness<Props, ReturnType<typeof useTaskWorkflowComposer>>
> | null = null;

let connection: ReturnType<typeof createTestClientConnection>;
const mount = async (props: Props, storedTasks: TaskCard[] = []) => {
  connection = createTestClientConnection({
    client: {
      tasksList: async () => [],
      tasksListAll: async () => storedTasks.map(toWireTaskCard),
    },
  });
  harness = createHookHarness(useTaskWorkflowComposer, props, {
    wrapper: ({ children }: PropsWithChildren) =>
      createElement(QueryClientProvider, { client: connection.queryClient }, children),
  });
  await harness.mount();
  return harness;
};

beforeEach(() => {
  restoreReactActEnvironment = installReactActEnvironment();
});

afterEach(async () => {
  await harness?.unmount();
  harness = null;
  connection?.queryClient.clear();
  restoreReactActEnvironment?.();
  restoreReactActEnvironment = null;
});

describe("useTaskWorkflowComposer", () => {
  test("keeps an editor bound to its first workspace when another workspace has the same task ID", async () => {
    const hook = await mount(inA);
    await hook.run((state) => state.onEdit(task.id));
    expect(hook.getLatest().composer).toMatchObject({ open: true, task });

    // Workspace B also has a task with the same ID.
    await hook.update(inB);
    expect(hook.getLatest().composer).toMatchObject({
      open: true,
      task,
      destination: { workspaceId: workspaceA.workspaceId },
    });

    await hook.update(inA);
    expect(hook.getLatest().composer.open).toBe(true);
  });

  test("edits a closed task outside the board list", async () => {
    const closedTask = createTaskCardFixture({ ...task, status: "closed" });
    const hook = await mount({ ...inA, tasks: [] }, [closedTask]);
    await hook.run((state) => state.onEdit(task.id));
    await waitFor(() => expect(hook.getLatest().composer.open).toBe(true));
    expect(hook.getLatest().composer).toMatchObject({
      open: true,
      task: closedTask,
      tasks: [closedTask],
    });
  });

  test("keeps the last saved task available when its query entry is removed", async () => {
    const hook = await mount(inA);
    await hook.run((state) => state.onEdit(task.id));

    connection.queryClient.setQueryData(taskQueryKeys.unfilteredRepoData(workspaceA), {
      tasks: [],
    });
    await hook.update({ ...inA, tasks: [] });
    await hook.update(inA);

    expect(hook.getLatest().composer).toMatchObject({ open: true, task });
  });

  test("keeps a new task open with its first workspace after a workspace change", async () => {
    const hook = await mount(inA);
    await hook.run((state) => state.onCreateTask({ initialTitle: "Draft" }));

    await hook.update(inB);

    expect(hook.getLatest().composer).toMatchObject({
      open: true,
      task: null,
      initialTitle: "Draft",
      destination: { workspaceId: "w-a", workspaceName: "A" },
    });
  });

  test("closes an edit form whose task changed after its save started", async () => {
    const hook = await mount(inA);
    await hook.run((state) => state.onEdit(task.id));
    // A save keeps the close handler of the render where the user clicked Save.
    const closeAfterSave = hook.getLatest().composer.onOpenChange;
    const savedTask = createTaskCardFixture({ ...task, title: "Saved title" });

    await hook.update({ ...inA, tasks: [savedTask] });
    expect(hook.getLatest().composer).toMatchObject({ open: true, task: savedTask });

    await hook.run(() => closeAfterSave(false));
    expect(hook.getLatest().composer.open).toBe(false);
  });

  test("ignores the close handler of an earlier form", async () => {
    const hook = await mount(inA);
    await hook.run((state) => state.onEdit(task.id));
    const closeEarlierForm = hook.getLatest().composer.onOpenChange;
    await hook.run((state) => state.onCreateTask());

    await hook.run(() => closeEarlierForm(false));
    expect(hook.getLatest().composer.open).toBe(true);

    await hook.run((state) => state.composer.onOpenChange(false));
    expect(hook.getLatest().composer.open).toBe(false);
  });

  test("reopens an Edit task that opened on a document on its details after the form closed", async () => {
    const hook = await mount(inA);
    await hook.run((state) => state.onEdit(task.id, { artifactCode: "spec" }));
    const { onReopen, onOpenChange } = hook.getLatest().composer;
    await hook.run(() => onOpenChange(false));
    expect(hook.getLatest().composer.open).toBe(false);

    await hook.run(() => onReopen());
    expect(hook.getLatest().composer).toMatchObject({
      open: true,
      task,
      initialEditSection: "details",
    });
  });

  test("selects the workspace of a failed Edit task that Reopen opens from another workspace", async () => {
    selectWorkspace.mockClear();
    const hook = await mount(inA);
    await hook.run((state) => state.onEdit(task.id));
    const { onReopen, onOpenChange } = hook.getLatest().composer;
    await hook.run(() => onOpenChange(false));
    await hook.update(inB);

    await hook.run(() => onReopen());
    expect(selectWorkspace).toHaveBeenCalledWith(workspaceA.workspaceId);
    expect(hook.getLatest().composer.open).toBe(false);

    // The selection makes workspace A active, and the form opens.
    await hook.update(inA);
    expect(hook.getLatest().composer).toMatchObject({
      open: true,
      task,
      destination: { workspaceId: workspaceA.workspaceId },
    });
  });
});
