import { describe, expect, test } from "bun:test";
import { getTaskReadLoadingState } from "./task-read-loading-state";

const getLoadingState = (overrides: Partial<Parameters<typeof getTaskReadLoadingState>[0]> = {}) =>
  getTaskReadLoadingState({
    activeWorkspaceId: "workspace-1",
    isManualLoadingTasks: false,
    isSettingsLoadingForActiveRepo: false,
    isTaskQueryLoadingForActiveRepo: false,
    isTaskQueryFetchingForActiveRepo: false,
    isTaskQuerySuccessForActiveRepo: true,
    ...overrides,
  });

describe("task read loading state", () => {
  test("marks only an idle successful task query as current", () => {
    expect(getLoadingState()).toMatchObject({ tasksAreCurrent: true });
    expect(getLoadingState({ isTaskQueryFetchingForActiveRepo: true })).toMatchObject({
      tasksAreCurrent: false,
    });
    expect(getLoadingState({ isTaskQuerySuccessForActiveRepo: false })).toMatchObject({
      tasksAreCurrent: false,
    });
  });

  test("treats active query fetching without a foreground condition as background refreshing", () => {
    expect(getLoadingState({ isTaskQueryFetchingForActiveRepo: true })).toEqual({
      tasksAreCurrent: false,
      isForegroundLoadingTasks: false,
      isRefreshingTasksInBackground: true,
    });
  });

  test.each([
    { isManualLoadingTasks: true },
    { isSettingsLoadingForActiveRepo: true },
    { isTaskQueryLoadingForActiveRepo: true },
  ])("reports only foreground loading while %j", (foregroundCondition) => {
    for (const isTaskQueryFetchingForActiveRepo of [false, true]) {
      expect(getLoadingState({ ...foregroundCondition, isTaskQueryFetchingForActiveRepo })).toEqual(
        {
          tasksAreCurrent: false,
          isForegroundLoadingTasks: true,
          isRefreshingTasksInBackground: false,
        },
      );
    }
  });

  test("reports neither loading state while idle or disabled without an active repo", () => {
    expect(getLoadingState()).toEqual({
      tasksAreCurrent: true,
      isForegroundLoadingTasks: false,
      isRefreshingTasksInBackground: false,
    });
    expect(
      getLoadingState({
        activeWorkspaceId: null,
        isManualLoadingTasks: true,
        isSettingsLoadingForActiveRepo: true,
        isTaskQueryLoadingForActiveRepo: true,
        isTaskQueryFetchingForActiveRepo: true,
      }),
    ).toEqual({
      tasksAreCurrent: false,
      isForegroundLoadingTasks: false,
      isRefreshingTasksInBackground: false,
    });
  });
});
