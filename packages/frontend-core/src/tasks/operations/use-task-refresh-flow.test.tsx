import "../../test-support/dom-environment";
import { describe, expect, test } from "bun:test";
import { CancelledError } from "@tanstack/react-query";
import { act, createRef } from "react";
import { createFeedbackFake } from "../../test-support/feedback-fake";
import { IsolatedQueryWrapper } from "../../test-support/isolated-query-wrapper";
import { createHookHarness } from "../../test-support/react-hook-harness";
import { createTaskRefreshController } from "./task-refresh-controller";
import { useTaskRefreshFlow } from "./use-task-refresh-flow";

const createController = () => {
  const loadingStates: boolean[] = [];
  const feedback = createFeedbackFake();
  const lastTaskRefreshToastRef = createRef<{
    workspaceId: string;
    description: string;
  }>();
  const lastTaskLoadErrorToastRef: Parameters<
    typeof createTaskRefreshController
  >[0]["lastTaskLoadErrorToastRef"] = {
    current: null,
  };
  const controller = createTaskRefreshController({
    setIsManualLoading: (value) => loadingStates.push(value),
    feedback,
    lastTaskRefreshToastRef,
    lastTaskLoadErrorToastRef,
  });

  // Each error notice as its title and description.
  const errors = () =>
    feedback
      .shownOf("error")
      .map((entry) => ({ title: entry.message, description: entry.options?.description }));
  return { controller, errors, lastTaskLoadErrorToastRef, loadingStates };
};

describe("task refresh flow", () => {
  test("scheduled and manual refreshes join one in-flight repo task read", async () => {
    const { controller } = createController();
    const deferred = Promise.withResolvers<void>();
    let readCount = 0;
    const refreshTaskData = async () => {
      readCount += 1;
      await deferred.promise;
    };

    const scheduled = controller.refresh({
      workspaceId: "workspace-1",
      trigger: "scheduled",
      refreshTaskData,
    });
    const manual = controller.refresh({
      workspaceId: "workspace-1",
      trigger: "manual",
      refreshTaskData,
    });
    expect(readCount).toBe(1);

    deferred.resolve();
    await Promise.all([scheduled, manual]);
  });

  test("joined scheduled and manual failures emit one notification", async () => {
    const { controller, errors } = createController();
    const deferred = Promise.withResolvers<void>();
    const refreshTaskData = async () => deferred.promise;

    const scheduled = controller.refresh({
      workspaceId: "workspace-1",
      trigger: "scheduled",
      refreshTaskData,
    });
    const manual = controller.refresh({
      workspaceId: "workspace-1",
      trigger: "manual",
      refreshTaskData,
    });
    deferred.reject(new Error("task read failed"));
    await Promise.all([scheduled, manual]);

    expect(errors()).toEqual([
      { title: "Could not refresh tasks", description: "task read failed" },
    ]);
  });

  test("an earlier manual refresh does not clear a later refresh loading state", async () => {
    const { controller, loadingStates } = createController();
    const first = Promise.withResolvers<void>();
    const second = Promise.withResolvers<void>();
    const reads = [first, second];
    let readIndex = 0;
    const refreshTaskData = async () => reads[readIndex++]?.promise;

    const earlier = controller.refresh({
      workspaceId: "workspace-a",
      trigger: "manual",
      refreshTaskData,
    });
    const later = controller.refresh({
      workspaceId: "workspace-b",
      trigger: "manual",
      refreshTaskData,
    });
    first.resolve();
    await earlier;
    expect(loadingStates).toEqual([true, true]);

    second.resolve();
    await later;
    expect(loadingStates).toEqual([true, true, false]);
  });

  test("identical scheduled failures dedupe until a successful refresh resets the notification", async () => {
    const { controller, errors } = createController();
    const fail = async () => Promise.reject(new Error("task read failed"));

    await controller.refresh({
      workspaceId: "workspace-1",
      trigger: "scheduled",
      refreshTaskData: fail,
    });
    await controller.refresh({
      workspaceId: "workspace-1",
      trigger: "scheduled",
      refreshTaskData: fail,
    });
    await controller.refresh({
      workspaceId: "workspace-1",
      trigger: "scheduled",
      refreshTaskData: async () => {},
    });
    await controller.refresh({
      workspaceId: "workspace-1",
      trigger: "scheduled",
      refreshTaskData: fail,
    });

    expect(errors()).toEqual([
      { title: "Could not refresh tasks", description: "task read failed" },
      { title: "Could not refresh tasks", description: "task read failed" },
    ]);
  });

  test("a snapshot that replaces a manual refresh ends loading without a failure notice", async () => {
    const { controller, errors, loadingStates } = createController();
    await controller.refresh({
      workspaceId: "workspace-1",
      trigger: "manual",
      refreshTaskData: async () => {
        throw new CancelledError({ silent: true });
      },
    });
    expect(loadingStates).toEqual([true, false]);
    expect(errors()).toEqual([]);
  });

  test("manual refresh reports a task read failure", async () => {
    const { controller, errors, lastTaskLoadErrorToastRef } = createController();

    await controller.refresh({
      workspaceId: "workspace-1",
      trigger: "manual",
      refreshTaskData: async () => Promise.reject(new Error("task read failed")),
    });

    expect(lastTaskLoadErrorToastRef.current).toEqual({
      workspaceId: "workspace-1",
      description: "task read failed",
    });
    expect(errors()).toEqual([
      { title: "Could not refresh tasks", description: "task read failed" },
    ]);
  });

  test("does not invoke a refresh without an active repo", async () => {
    let refreshCount = 0;
    const harness = createHookHarness(
      useTaskRefreshFlow,
      {
        activeWorkspaceId: null,
        refreshTaskData: async () => {
          refreshCount += 1;
        },
        lastTaskRefreshToastRef: { current: null },
        lastTaskLoadErrorToastRef: { current: null },
      },
      { wrapper: IsolatedQueryWrapper },
    );
    await harness.mount();

    await act(async () => {
      await harness.getLatest().refreshTasks();
    });

    expect(refreshCount).toBe(0);
    await harness.unmount();
  });
});
