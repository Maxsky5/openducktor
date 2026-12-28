import { describe, expect, mock, test } from "bun:test";
import type { TaskStoreCheck } from "@openducktor/contracts";
import { CancelledError } from "@tanstack/react-query";
import { createTaskStoreCheckFixture } from "@/test-utils/shared-test-fixtures";
import type { ScheduleTask } from "@openducktor/frontend-core/lib/scheduling";
import { type LifecycleNotificationPort, startRepositoryLoad } from "./app-lifecycle-coordinator";

const flush = async (): Promise<void> => {
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
};

const createTimers = () => {
  const callbacks = new Set<() => void>();
  const scheduleTask: ScheduleTask = (callback) => {
    callbacks.add(callback);
    return () => callbacks.delete(callback);
  };
  return {
    scheduleTask,
    runAll: () => {
      for (const callback of callbacks) {
        callbacks.delete(callback);
        callback();
      }
    },
    pending: () => callbacks.size,
  };
};

const createNotifications = (): LifecycleNotificationPort => ({
  error: mock(() => {}),
  loading: mock(() => "preparing"),
  success: mock(() => {}),
  dismiss: mock(() => {}),
});

const readyCheck = (): TaskStoreCheck => createTaskStoreCheckFixture();
const blockingCheck = (): TaskStoreCheck =>
  createTaskStoreCheckFixture(
    {},
    {
      taskStoreOk: false,
      taskStorePath: null,
      taskStoreError: "SQLite task store database is unavailable",
      repoStoreHealth: {
        category: "database_unavailable",
        status: "blocking",
        isReady: false,
        detail: "SQLite task store database is unavailable",
        databasePath: null,
      },
    },
  );

type StartOverrides = Partial<
  Omit<Parameters<typeof startRepositoryLoad>[0], "notifications" | "scheduleTask">
>;

const start = (overrides: StartOverrides = {}) => {
  const timers = createTimers();
  const notifications = createNotifications();
  const refreshBranches = mock(async () => {});
  const refreshTaskStoreCheckForRepo = mock(async () => readyCheck());
  const loadWorkspaceTasks = mock(async () => {});
  const input = {
    workspaceId: "workspace-1",
    isCurrent: () => true,
    refreshBranches,
    refreshTaskStoreCheckForRepo,
    loadWorkspaceTasks,
    notifications,
    scheduleTask: timers.scheduleTask,
    ...overrides,
  };
  const stop = startRepositoryLoad(input);
  return { ...input, timers, stop };
};

describe("useAppLifecycle repository-load coordination", () => {
  test("does not show tasks unavailable when startup task loading is cancelled", async () => {
    const lifecycle = start({
      loadWorkspaceTasks: async () => {
        throw new CancelledError();
      },
    });
    await flush();
    expect(lifecycle.notifications.error).not.toHaveBeenCalledWith(
      "Repository tasks unavailable",
      expect.any(String),
    );
  });

  test("does not gate diagnostics and task loading on branch refresh completion", async () => {
    const branches = Promise.withResolvers<void>();
    const lifecycle = start({ refreshBranches: async () => await branches.promise });
    await flush();
    expect(lifecycle.refreshTaskStoreCheckForRepo).toHaveBeenCalledWith(
      { workspaceId: "workspace-1" },
      false,
    );
    expect(lifecycle.loadWorkspaceTasks).toHaveBeenCalledWith({ workspaceId: "workspace-1" });
    branches.resolve();
  });

  test("reports a failed branch read of the current repository", async () => {
    const lifecycle = start({
      refreshBranches: async () => {
        throw new Error("branch failure");
      },
    });
    await flush();
    expect(lifecycle.notifications.error).toHaveBeenCalledWith(
      "Repository branches unavailable",
      "branch failure",
    );
  });

  test("suppresses late branch and task-load toasts after the repository is deselected", async () => {
    const branches = Promise.withResolvers<void>();
    const tasks = Promise.withResolvers<void>();
    let current = true;
    const lifecycle = start({
      isCurrent: () => current,
      refreshBranches: async () => await branches.promise,
      loadWorkspaceTasks: async () => await tasks.promise,
    });
    current = false;
    lifecycle.stop();
    branches.reject(new Error("branch failure"));
    tasks.reject(new Error("task failure"));
    await flush();
    expect(lifecycle.notifications.error).not.toHaveBeenCalled();
  });

  test("shows then dismisses preparation feedback, suppresses ready-first-check feedback, and clears it on failures", async () => {
    const check = Promise.withResolvers<TaskStoreCheck>();
    const tasks = Promise.withResolvers<void>();
    const slow = start({
      refreshTaskStoreCheckForRepo: async () => await check.promise,
      loadWorkspaceTasks: async () => await tasks.promise,
    });
    slow.timers.runAll();
    expect(slow.notifications.loading).toHaveBeenCalledWith(
      "Preparing task store",
      expect.any(String),
    );
    check.resolve(readyCheck());
    await flush();
    tasks.reject(new Error("task failure"));
    await flush();
    expect(slow.notifications.dismiss).toHaveBeenCalledWith("preparing");

    const readyFirst = start({
      loadWorkspaceTasks: async () => await Promise.withResolvers<void>().promise,
    });
    await flush();
    readyFirst.timers.runAll();
    expect(readyFirst.notifications.loading).not.toHaveBeenCalled();
    expect(readyFirst.timers.pending()).toBe(0);
    readyFirst.stop();

    const earlyFailure = start({
      refreshTaskStoreCheckForRepo: async () => {
        throw new Error("check failure");
      },
    });
    await flush();
    expect(earlyFailure.timers.pending()).toBe(0);
    earlyFailure.stop();
  });

  test("runs follow-up diagnostics after successful or cancelled initialization only for a blocking first check", async () => {
    const successful = start({ refreshTaskStoreCheckForRepo: mock(async () => blockingCheck()) });
    await flush();
    expect(successful.refreshTaskStoreCheckForRepo).toHaveBeenNthCalledWith(
      1,
      { workspaceId: "workspace-1" },
      false,
    );
    expect(successful.refreshTaskStoreCheckForRepo).toHaveBeenNthCalledWith(
      2,
      { workspaceId: "workspace-1" },
      true,
    );

    const cancelled = start({
      refreshTaskStoreCheckForRepo: mock(async () => blockingCheck()),
      loadWorkspaceTasks: async () => {
        throw new CancelledError();
      },
    });
    await flush();
    expect(cancelled.refreshTaskStoreCheckForRepo).toHaveBeenNthCalledWith(
      2,
      { workspaceId: "workspace-1" },
      true,
    );

    const ready = start();
    await flush();
    expect(ready.refreshTaskStoreCheckForRepo).toHaveBeenCalledTimes(1);
  });

  test("preserves the primary task-load error when follow-up diagnostics fail", async () => {
    const primaryError = new Error("primary task failure");
    const lifecycle = start({
      refreshTaskStoreCheckForRepo: mock(async (_scope, force) => {
        if (force) {
          throw new Error("follow-up diagnostics failure");
        }
        return blockingCheck();
      }),
      loadWorkspaceTasks: async () => {
        throw primaryError;
      },
    });
    await flush();
    expect(lifecycle.notifications.error).toHaveBeenCalledWith(
      "Repository tasks unavailable",
      "primary task failure",
    );
  });
});
