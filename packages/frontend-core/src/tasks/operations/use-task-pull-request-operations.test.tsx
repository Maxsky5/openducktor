import { TEST_RUNNER_ID } from "../../test-support/runner-fixture";
import { testWorkspaceRecordCheckouts } from "../../test-support/runner-fixture";
import { workspaceRefFixture } from "../../test-support/workspace-ref-fixture";
import { createTestClientConnection } from "../../test-support/test-client-connection";
import { HostChannelRequestError, hostChannelInvokeError } from "@openducktor/host-client/channel";
import "../../test-support/dom-environment";
import { describe, expect, mock, test } from "bun:test";
import type {
  PullRequest,
  TaskPullRequestDetectResult,
  WorkspaceRef,
} from "@openducktor/contracts";
import { QueryClientProvider } from "@tanstack/react-query";
import { createRef, type PropsWithChildren, type ReactElement } from "react";
import { createClientQueryClient } from "../../connection/client-query-client";
import { pullRequestReviewQueryKeys } from "../../queries/pull-request-review";
import { writeWorkspaceListToQuery } from "../../queries/workspace";
import { createHookHarness } from "../../test-support/react-hook-harness";
import {
  createTaskCardFixture,
  createWorkspaceRecordFixture,
} from "../../test-support/shared-test-fixtures";
import type { TaskMutationRunner } from "./task-mutation-runner";
import {
  type TaskPullRequestChatDraftCleanupPort,
  type TaskPullRequestHostPort,
  useTaskPullRequestOperations,
} from "./use-task-pull-request-operations";
import type { ClientFeedback, ClientFeedbackKind } from "../../platform/client-feedback";

const pullRequest: PullRequest = {
  providerId: "github",
  number: 17,
  url: "https://github.com/openai/openducktor/pull/17",
  state: "open",
  createdAt: "2026-07-10T08:00:00.000Z",
  updatedAt: "2026-07-10T08:00:00.000Z",
};

type NotificationEvent = {
  level: ClientFeedbackKind;
  title: string;
  description: string | undefined;
};

const createNotificationPort = () => {
  const events: NotificationEvent[] = [];
  const port: ClientFeedback = {
    show: (level, title, options) => {
      events.push({ level, title, description: options?.description });
    },
    dismiss: () => {},
  };
  return { events, port };
};

const createPullRequestHostPort = (
  overrides: Partial<TaskPullRequestHostPort> = {},
): TaskPullRequestHostPort => ({
  taskPullRequestDetect: async () => ({
    outcome: "not_found",
    sourceBranch: "feature/task-1",
    targetBranch: "main",
  }),
  taskPullRequestLinkMerged: async () => createTaskCardFixture({ id: "task-1", pullRequest }),
  taskPullRequestUnlink: async () => ({ ok: true }),
  ...overrides,
});

type OperationsHarnessOptions = {
  activeRepoPath?: string | null;
  pullRequestHostPort?: TaskPullRequestHostPort;
  runTaskMutation?: TaskMutationRunner["runTaskMutation"];
  taskChatDraftCleanup?: TaskPullRequestChatDraftCleanupPort;
};

const createOperationsHarness = (options: OperationsHarnessOptions = {}) => {
  const queryClient = createClientQueryClient();
  const { backgroundOperations } = createTestClientConnection({ queryClient });
  const queryKey = pullRequestReviewQueryKeys.context({
    workspaceId: "workspace-1",
    taskId: "task-1",
    pullRequest: { providerId: "github", number: 7 },
  });
  queryClient.setQueryData(queryKey, { stale: true });
  const refreshTaskData = mock(async () => {});
  const notification = createNotificationPort();
  const pullRequestHostPort = options.pullRequestHostPort ?? createPullRequestHostPort();
  const runTaskMutation: TaskMutationRunner["runTaskMutation"] =
    options.runTaskMutation ??
    ((mutationOptions) =>
      mutationOptions.background
        ? mutationOptions.run({ operationId: "operation-1" })
        : mutationOptions.run(workspaceRefFixture()));
  const cleanupEvents: string[] = [];
  const taskChatDraftCleanup: TaskPullRequestChatDraftCleanupPort =
    options.taskChatDraftCleanup ?? {
      runMutation: async ({ mutation }) => {
        cleanupEvents.push("injected cleanup started");
        const result = await mutation();
        cleanupEvents.push("injected cleanup completed");
        return result;
      },
    };
  const useOperations = ({ activeRepoPath }: { activeRepoPath: string | null }) =>
    useTaskPullRequestOperations({
      activeWorkspaceId:
        activeRepoPath === null ? null : activeRepoPath === "/repo" ? "workspace-1" : "workspace-2",
      tasks: [
        createTaskCardFixture({
          id: "task-1",
          title: activeRepoPath === "/repo" ? "Original task" : "Other task",
        }),
        createTaskCardFixture({ id: "task-2", title: "Second task" }),
      ],
      refreshTaskData,
      runTaskMutation,
      pullRequestHostPort,
      feedback: notification.port,
      taskChatDraftCleanup,
    });
  const wrapper = ({ children }: PropsWithChildren): ReactElement => (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  );
  const initialProps: Parameters<typeof useOperations>[0] = {
    activeRepoPath: options.activeRepoPath === undefined ? "/repo" : options.activeRepoPath,
  };
  const harness = createHookHarness(useOperations, initialProps, { wrapper });

  return {
    notification,
    backgroundOperations,
    pullRequestHostPort,
    queryClient,
    queryKey,
    cleanupEvents,
    refreshTaskData,
    harness,
    getLatest: harness.getLatest,
  };
};

const expectReviewQueryInvalidated = (
  queryClient: ReturnType<typeof createClientQueryClient>,
  queryKey: ReturnType<typeof pullRequestReviewQueryKeys.context>,
): void => {
  expect(queryClient.getQueryState(queryKey)?.isInvalidated).toBe(true);
};

describe("useTaskPullRequestOperations", () => {
  test.each(["merged", "linked", "not_found", "error", "refresh"] as const)(
    "ignores an old %s completion after closure without clearing a fresh request",
    async (outcome) => {
      const old = Promise.withResolvers<TaskPullRequestDetectResult>();
      const fresh = Promise.withResolvers<TaskPullRequestDetectResult>();
      const refresh = Promise.withResolvers<void>();
      const detect = mock(() => (detect.mock.calls.length === 1 ? old.promise : fresh.promise));
      const state = createOperationsHarness({
        pullRequestHostPort: createPullRequestHostPort({ taskPullRequestDetect: detect }),
      });
      const workspace = createWorkspaceRecordFixture();
      writeWorkspaceListToQuery(state.queryClient, [workspace]);
      await state.harness.mount();
      try {
        let oldRequest: Promise<void> | undefined;
        await state.harness.run(() => {
          oldRequest = state.getLatest().syncPullRequests("task-1");
        });
        if (outcome === "refresh") {
          state.refreshTaskData.mockImplementationOnce(() => refresh.promise);
          await state.harness.run(() => old.resolve({ outcome: "linked", pullRequest }));
        }
        await state.harness.run(() => {
          writeWorkspaceListToQuery(state.queryClient, []);
          writeWorkspaceListToQuery(state.queryClient, [workspace]);
        });
        let freshRequest: Promise<void> | undefined;
        await state.harness.run(() => {
          freshRequest = state.getLatest().syncPullRequests("task-1");
        });
        expect(detect).toHaveBeenCalledTimes(2);
        await state.harness.run(async () => {
          if (outcome === "refresh") refresh.resolve();
          else if (outcome === "error") old.reject(new Error("old detection failed"));
          else if (outcome === "not_found") {
            old.resolve({ outcome, sourceBranch: "old", targetBranch: "main" });
          } else old.resolve({ outcome, pullRequest });
          await oldRequest;
        });
        expect(state.getLatest().detectingPullRequestTaskIds).toEqual(new Set(["task-1"]));
        expect(state.getLatest().pendingMergedPullRequest).toBeNull();
        expect(state.notification.events).toEqual([]);
        expect(state.refreshTaskData).toHaveBeenCalledTimes(outcome === "refresh" ? 1 : 0);
        await state.harness.run(async () => {
          fresh.resolve({ outcome: "merged", pullRequest });
          await freshRequest;
        });
        expect(state.getLatest().pendingMergedPullRequest?.taskId).toBe("task-1");
      } finally {
        await state.harness.unmount();
      }
    },
  );

  test.each(["/repo", "/other-repo"])(
    "drops a removed workspace's confirmations while %s is active",
    async (activeRepoPath) => {
      const state = createOperationsHarness({
        pullRequestHostPort: createPullRequestHostPort({
          taskPullRequestDetect: async () => ({ outcome: "merged", pullRequest }),
        }),
      });
      const original = createWorkspaceRecordFixture();
      const other = createWorkspaceRecordFixture({
        workspaceId: "workspace-2",
        checkouts: testWorkspaceRecordCheckouts("/other-repo"),
      });
      writeWorkspaceListToQuery(state.queryClient, [original, other]);
      await state.harness.mount();
      try {
        await state.harness.run(() => state.getLatest().syncPullRequests("task-1"));
        await state.harness.update({ activeRepoPath: "/other-repo" });
        await state.harness.run(() => state.getLatest().syncPullRequests("task-2"));
        await state.harness.update({ activeRepoPath });
        await state.harness.run(() => writeWorkspaceListToQuery(state.queryClient, [other]));
        await state.harness.run(() =>
          writeWorkspaceListToQuery(state.queryClient, [
            { ...original, workspaceId: "replacement" },
            other,
          ]),
        );
        await state.harness.update({ activeRepoPath: "/repo" });
        expect(state.getLatest().pendingMergedPullRequest).toBeNull();
        await state.harness.update({ activeRepoPath: "/other-repo" });
        expect(state.getLatest().pendingMergedPullRequest?.taskId).toBe("task-2");
      } finally {
        await state.harness.unmount();
      }
    },
  );

  test.each(["link", "unlink"] as const)(
    "keeps an admitted %s guarded through closure and reopening",
    async (kind) => {
      const write = Promise.withResolvers<void>();
      const request = mock(() => write.promise);
      const state = createOperationsHarness({
        pullRequestHostPort: createPullRequestHostPort({
          taskPullRequestDetect: async () => ({ outcome: "merged", pullRequest }),
          taskPullRequestLinkMerged: () => request().then(() => createTaskCardFixture()),
          taskPullRequestUnlink: () => request().then(() => ({ ok: true })),
        }),
      });
      const workspace = createWorkspaceRecordFixture();
      writeWorkspaceListToQuery(state.queryClient, [workspace]);
      await state.harness.mount();
      try {
        const run = () =>
          kind === "unlink"
            ? state.getLatest().unlinkPullRequest("task-1")
            : state.getLatest().linkMergedPullRequest({ removeWorktree: true });
        if (kind !== "unlink")
          await state.harness.run(() => state.getLatest().syncPullRequests("task-1"));
        let pending: Promise<void> | undefined;
        await state.harness.run(() => {
          pending = run();
        });
        await state.harness.run(() => writeWorkspaceListToQuery(state.queryClient, []));
        await state.harness.run(() => writeWorkspaceListToQuery(state.queryClient, [workspace]));
        await state.harness.run(async () => {
          state.getLatest().cancelLinkMergedPullRequest();
          await run();
          await state.getLatest().syncPullRequests("task-1");
        });
        expect(request).toHaveBeenCalledTimes(1);
        if (kind === "unlink")
          expect(state.getLatest().unlinkingPullRequestTaskIds.has("task-1")).toBe(true);
        else expect(state.getLatest().linkingMergedPullRequestTaskId).toBe("task-1");
        await state.harness.run(async () => {
          if (kind === "link") write.reject(new Error("link failed"));
          else write.resolve();
          await pending;
        });
        expect(state.getLatest().pendingMergedPullRequest).toBeNull();
        expect(state.getLatest().linkingMergedPullRequestTaskId).toBeNull();
        expect(state.getLatest().unlinkingPullRequestTaskIds.size).toBe(0);
      } finally {
        await state.harness.unmount();
      }
    },
  );

  test.each(["detect", "unlink"] as const)(
    "keeps every concurrent %s operation busy in its own workspace until completion",
    async (kind) => {
      const first = Promise.withResolvers<void>();
      const second = Promise.withResolvers<void>();
      const request = mock(async (_scope: WorkspaceRef, taskId: string) => {
        await (taskId === "task-1" ? first.promise : second.promise);
      });
      const testHarness = createOperationsHarness({
        pullRequestHostPort: createPullRequestHostPort({
          taskPullRequestDetect: async (workspace, taskId) => {
            await request(workspace, taskId);
            return { outcome: "not_found", sourceBranch: taskId, targetBranch: "main" };
          },
          taskPullRequestUnlink: async (workspace, taskId) => {
            await request(workspace, taskId);
            return { ok: true };
          },
        }),
      });
      const busyTaskIds = () =>
        kind === "detect"
          ? testHarness.getLatest().detectingPullRequestTaskIds
          : testHarness.getLatest().unlinkingPullRequestTaskIds;
      const run = (taskId: string) =>
        kind === "detect"
          ? testHarness.getLatest().syncPullRequests(taskId)
          : testHarness.getLatest().unlinkPullRequest(taskId);
      await testHarness.harness.mount();
      try {
        let firstPromise: Promise<void> | undefined;
        let secondPromise: Promise<void> | undefined;
        await testHarness.harness.run(() => {
          firstPromise = run("task-1");
          secondPromise = run("task-2");
        });
        expect(busyTaskIds()).toEqual(new Set(["task-1", "task-2"]));
        await testHarness.harness.update({ activeRepoPath: "/other-repo" });
        expect(busyTaskIds()).toEqual(new Set());
        await testHarness.harness.update({ activeRepoPath: "/repo" });
        expect(busyTaskIds()).toEqual(new Set(["task-1", "task-2"]));
        await testHarness.harness.run(async () => {
          first.resolve();
          await firstPromise;
        });
        expect(busyTaskIds()).toEqual(new Set(["task-2"]));
        await testHarness.harness.run(async () => {
          second.resolve();
          await secondPromise;
        });
        expect(busyTaskIds()).toEqual(new Set());
        expect(request).toHaveBeenCalledTimes(2);
      } finally {
        await testHarness.harness.unmount();
      }
    },
  );

  test("refreshes the original task and review cache when linking finishes in an inactive repository", async () => {
    const detection = Promise.withResolvers<TaskPullRequestDetectResult>();
    const taskPullRequestDetect = mock(() => detection.promise);
    const testHarness = createOperationsHarness({
      pullRequestHostPort: createPullRequestHostPort({ taskPullRequestDetect }),
    });
    await testHarness.harness.mount();

    try {
      let detectionPromise: Promise<void> | undefined;
      await testHarness.harness.run(() => {
        detectionPromise = testHarness.getLatest().syncPullRequests("task-1");
      });
      await testHarness.harness.update({ activeRepoPath: "/other-repo" });
      await testHarness.harness.run(async () => {
        detection.resolve({ outcome: "linked", pullRequest });
        await detectionPromise;
      });

      expect(taskPullRequestDetect).toHaveBeenCalledWith({ workspaceId: "workspace-1" }, "task-1");
      expect(testHarness.refreshTaskData).toHaveBeenCalledWith(
        { workspaceId: "workspace-1" },
        "task-1",
      );
      expectReviewQueryInvalidated(testHarness.queryClient, testHarness.queryKey);
      expect(testHarness.notification.events).toEqual([
        {
          level: "success",
          title: "Pull request linked",
          description: "Pull request #17 is linked to task-1.",
        },
      ]);
    } finally {
      await testHarness.harness.unmount();
    }
  });

  test("links a detected merged pull request through the injected cleanup and invalidates CI review data", async () => {
    const operationEvents: string[] = [];
    const taskPullRequestLinkMerged = mock(async () => {
      operationEvents.push("host link");
      return createTaskCardFixture({ id: "task-1", pullRequest });
    });
    const taskChatDraftCleanup: TaskPullRequestChatDraftCleanupPort = {
      runMutation: async ({ mutation }) => {
        operationEvents.push("injected cleanup started");
        const result = await mutation();
        operationEvents.push("injected cleanup completed");
        return result;
      },
    };
    const testHarness = createOperationsHarness({
      pullRequestHostPort: createPullRequestHostPort({
        taskPullRequestDetect: async () => ({ outcome: "merged", pullRequest }),
        taskPullRequestLinkMerged,
      }),
      taskChatDraftCleanup,
    });
    await testHarness.harness.mount();

    try {
      await testHarness.harness.run(() => testHarness.getLatest().syncPullRequests("task-1"));
      await testHarness.harness.run(() =>
        testHarness.getLatest().linkMergedPullRequest({ removeWorktree: true }),
      );

      expect(taskPullRequestLinkMerged).toHaveBeenCalledWith(
        { workspaceId: "workspace-1" },
        "task-1",
        pullRequest,
        true,
        { operationId: expect.any(String) },
      );
      expect(operationEvents).toEqual([
        "injected cleanup started",
        "host link",
        "injected cleanup completed",
      ]);
      expectReviewQueryInvalidated(testHarness.queryClient, testHarness.queryKey);
    } finally {
      await testHarness.harness.unmount();
    }
  });

  test("restores unlink progress after a workspace round trip and invalidates CI review data", async () => {
    const unlinkResult = Promise.withResolvers<{ ok: boolean }>();
    const taskPullRequestUnlink = mock(() => unlinkResult.promise);
    const runTaskMutation: TaskMutationRunner["runTaskMutation"] = async (options) => {
      if (options.background) throw new Error("Unexpected background unlink");
      return options.run(workspaceRefFixture());
    };
    const testHarness = createOperationsHarness({
      pullRequestHostPort: createPullRequestHostPort({ taskPullRequestUnlink }),
      runTaskMutation,
    });
    await testHarness.harness.mount();

    try {
      let unlinkPromise: Promise<void> | undefined;
      await testHarness.harness.run(() => {
        unlinkPromise = testHarness.getLatest().unlinkPullRequest("task-1");
      });
      expect(testHarness.getLatest().unlinkingPullRequestTaskIds).toEqual(new Set(["task-1"]));
      await testHarness.harness.update({ activeRepoPath: "/other-repo" });
      expect(testHarness.getLatest().unlinkingPullRequestTaskIds).toEqual(new Set());
      await testHarness.harness.update({ activeRepoPath: "/repo" });
      expect(testHarness.getLatest().unlinkingPullRequestTaskIds).toEqual(new Set(["task-1"]));
      await testHarness.harness.run(async () => {
        unlinkResult.resolve({ ok: true });
        await unlinkPromise;
      });

      expect(taskPullRequestUnlink).toHaveBeenCalledWith({ workspaceId: "workspace-1" }, "task-1");
      expectReviewQueryInvalidated(testHarness.queryClient, testHarness.queryKey);
      expect(testHarness.getLatest().unlinkingPullRequestTaskIds).toEqual(new Set());
    } finally {
      await testHarness.harness.unmount();
    }
  });

  test("warns when detection finds no pull request after the repository becomes inactive", async () => {
    const detection = Promise.withResolvers<TaskPullRequestDetectResult>();
    const taskPullRequestLinkMerged = mock(async () =>
      createTaskCardFixture({ id: "task-1", pullRequest }),
    );
    const testHarness = createOperationsHarness({
      pullRequestHostPort: createPullRequestHostPort({
        taskPullRequestDetect: () => detection.promise,
        taskPullRequestLinkMerged,
      }),
    });
    await testHarness.harness.mount();

    try {
      let detectionPromise: Promise<void> | undefined;
      await testHarness.harness.run(() => {
        detectionPromise = testHarness.getLatest().syncPullRequests("task-1");
      });
      await testHarness.harness.update({ activeRepoPath: null });
      await testHarness.harness.run(async () => {
        detection.resolve({
          outcome: "not_found",
          sourceBranch: "feature/task-1",
          targetBranch: "main",
        });
        await detectionPromise;
      });

      expect(testHarness.getLatest().pendingMergedPullRequest).toBeNull();
      expect(taskPullRequestLinkMerged).not.toHaveBeenCalled();
      expect(testHarness.notification.events).toEqual([
        {
          level: "warning",
          title: "No pull request found",
          description: "Branch feature/task-1 of task-1 has no open pull request.",
        },
      ]);
    } finally {
      await testHarness.harness.unmount();
    }
  });

  test("reports pull request detection failures without rethrowing to the UI handler", async () => {
    const testHarness = createOperationsHarness({
      pullRequestHostPort: createPullRequestHostPort({
        taskPullRequestDetect: async () => {
          throw new Error("GitHub is unavailable");
        },
      }),
    });
    await testHarness.harness.mount();

    try {
      await testHarness.harness.run(() => testHarness.getLatest().syncPullRequests("task-1"));

      expect(testHarness.getLatest().detectingPullRequestTaskIds).toEqual(new Set());
      expect(testHarness.notification.events).toEqual([
        {
          level: "error",
          title: "Could not check pull requests",
          description: "task-1 (workspace-1): GitHub is unavailable",
        },
      ]);
    } finally {
      await testHarness.harness.unmount();
    }
  });

  test("defers a background merged confirmation until its repository is active", async () => {
    const detection = Promise.withResolvers<TaskPullRequestDetectResult>();
    const testHarness = createOperationsHarness({
      pullRequestHostPort: createPullRequestHostPort({
        taskPullRequestDetect: () => detection.promise,
      }),
    });
    await testHarness.harness.mount();

    try {
      let detectionPromise: Promise<void> | null = null;
      await testHarness.harness.run(() => {
        detectionPromise = testHarness.getLatest().syncPullRequests("task-1");
      });
      await testHarness.harness.update({ activeRepoPath: "/other-repo" });
      detection.resolve({ outcome: "merged", pullRequest });
      await testHarness.harness.run(async () => {
        await detectionPromise;
      });

      expect(testHarness.getLatest().pendingMergedPullRequest).toBeNull();
      expect(testHarness.getLatest().detectingPullRequestTaskIds).toEqual(new Set());
      expect(testHarness.notification.events).toEqual([
        {
          level: "warning",
          title: "Merged pull request found",
          description: "Pull request #17 for task-1 is merged. Switch to workspace-1 to link it.",
        },
      ]);
      await testHarness.harness.update({ activeRepoPath: "/repo" });
      expect(testHarness.getLatest().pendingMergedPullRequest).toEqual({
        taskId: "task-1",
        taskTitle: "Original task",
        taskRunnerId: TEST_RUNNER_ID,
        taskRemoveWorktreeOnClose: null,
        pullRequest,
      });
    } finally {
      await testHarness.harness.unmount();
    }
  });

  test("keeps merged confirmations separate for matching task IDs in different repositories", async () => {
    const testHarness = createOperationsHarness({
      pullRequestHostPort: createPullRequestHostPort({
        taskPullRequestDetect: async () => ({ outcome: "merged", pullRequest }),
      }),
    });
    await testHarness.harness.mount();

    try {
      await testHarness.harness.run(() => testHarness.getLatest().syncPullRequests("task-1"));
      expect(testHarness.getLatest().pendingMergedPullRequest).not.toBeNull();

      await testHarness.harness.update({ activeRepoPath: "/other-repo" });
      expect(testHarness.getLatest().pendingMergedPullRequest).toBeNull();
      await testHarness.harness.run(() => testHarness.getLatest().syncPullRequests("task-1"));
      await testHarness.harness.run(() => testHarness.getLatest().cancelLinkMergedPullRequest());
      await testHarness.harness.update({ activeRepoPath: "/repo" });
      expect(testHarness.getLatest().pendingMergedPullRequest).toEqual({
        taskId: "task-1",
        taskTitle: "Original task",
        taskRunnerId: TEST_RUNNER_ID,
        taskRemoveWorktreeOnClose: null,
        pullRequest,
      });
    } finally {
      await testHarness.harness.unmount();
    }
  });

  test("restores concurrent detection progress and does not clear another repository on completion", async () => {
    const firstDetection = Promise.withResolvers<TaskPullRequestDetectResult>();
    const secondDetection = Promise.withResolvers<TaskPullRequestDetectResult>();
    const taskPullRequestDetect = mock((scope: WorkspaceRef) =>
      scope.workspaceId === "workspace-1" ? firstDetection.promise : secondDetection.promise,
    );
    const testHarness = createOperationsHarness({
      pullRequestHostPort: createPullRequestHostPort({ taskPullRequestDetect }),
    });
    await testHarness.harness.mount();

    try {
      let firstPromise: Promise<void> | undefined;
      let secondPromise: Promise<void> | undefined;
      await testHarness.harness.run(() => {
        firstPromise = testHarness.getLatest().syncPullRequests("task-1");
      });
      await testHarness.harness.update({ activeRepoPath: "/other-repo" });
      expect(testHarness.getLatest().detectingPullRequestTaskIds).toEqual(new Set());
      await testHarness.harness.run(() => {
        secondPromise = testHarness.getLatest().syncPullRequests("task-1");
      });
      await testHarness.harness.update({ activeRepoPath: "/repo" });
      expect(testHarness.getLatest().detectingPullRequestTaskIds).toEqual(new Set(["task-1"]));
      await testHarness.harness.run(() => {
        void testHarness.getLatest().syncPullRequests("task-1");
      });
      expect(taskPullRequestDetect).toHaveBeenCalledTimes(2);
      await testHarness.harness.update({ activeRepoPath: "/other-repo" });
      await testHarness.harness.run(async () => {
        firstDetection.resolve({ outcome: "merged", pullRequest });
        await firstPromise;
      });
      expect(testHarness.getLatest().detectingPullRequestTaskIds).toEqual(new Set(["task-1"]));
      expect(testHarness.getLatest().pendingMergedPullRequest).toBeNull();
      await testHarness.harness.run(async () => {
        secondDetection.resolve({ outcome: "merged", pullRequest });
        await secondPromise;
      });
      expect(testHarness.getLatest().detectingPullRequestTaskIds).toEqual(new Set());
      expect(testHarness.getLatest().pendingMergedPullRequest?.taskId).toBe("task-1");
    } finally {
      await testHarness.harness.unmount();
    }
  });

  test("offers the next merged confirmation while the submitted link is running", async () => {
    const firstDetection = Promise.withResolvers<TaskPullRequestDetectResult>();
    const secondDetection = Promise.withResolvers<TaskPullRequestDetectResult>();
    const linkResult = Promise.withResolvers<ReturnType<typeof createTaskCardFixture>>();
    const testHarness = createOperationsHarness({
      pullRequestHostPort: createPullRequestHostPort({
        taskPullRequestDetect: (_workspace, taskId) =>
          taskId === "task-1" ? firstDetection.promise : secondDetection.promise,
        taskPullRequestLinkMerged: () => linkResult.promise,
      }),
    });
    await testHarness.harness.mount();

    try {
      let firstPromise: Promise<void> | undefined;
      let secondPromise: Promise<void> | undefined;
      let linkPromise: Promise<void> | undefined;
      await testHarness.harness.run(() => {
        firstPromise = testHarness.getLatest().syncPullRequests("task-1");
        secondPromise = testHarness.getLatest().syncPullRequests("task-2");
      });
      await testHarness.harness.run(async () => {
        secondDetection.resolve({ outcome: "merged", pullRequest });
        await secondPromise;
      });
      expect(testHarness.getLatest().pendingMergedPullRequest?.taskId).toBe("task-2");
      await testHarness.harness.run(() => {
        linkPromise = testHarness.getLatest().linkMergedPullRequest({ removeWorktree: true });
      });
      await testHarness.harness.run(async () => {
        firstDetection.resolve({ outcome: "merged", pullRequest });
        await firstPromise;
      });
      expect(testHarness.getLatest().pendingMergedPullRequest?.taskId).toBe("task-1");
      expect(testHarness.getLatest().linkingMergedPullRequestTaskId).toBe("task-2");
      await testHarness.harness.run(async () => {
        linkResult.resolve(createTaskCardFixture({ id: "task-2", pullRequest }));
        await linkPromise;
      });
      expect(testHarness.getLatest().pendingMergedPullRequest?.taskId).toBe("task-1");
      await testHarness.harness.run(() => testHarness.getLatest().cancelLinkMergedPullRequest());
      expect(testHarness.getLatest().pendingMergedPullRequest).toBeNull();
    } finally {
      await testHarness.harness.unmount();
    }
  });

  test("keeps the merged pull request confirmation when another action runs for its task", async () => {
    const link = mock(async () => createTaskCardFixture({ id: "task-1", pullRequest }));
    const state = createOperationsHarness({
      pullRequestHostPort: createPullRequestHostPort({
        taskPullRequestDetect: async () => ({ outcome: "merged", pullRequest }),
        taskPullRequestLinkMerged: link,
      }),
    });
    const pendingReset = Promise.withResolvers<void>();
    await state.harness.mount();

    try {
      await state.harness.run((model) => model.syncPullRequests("task-1"));
      const reset = state.backgroundOperations.run(
        {
          workspace: { workspaceId: "workspace-1" },
          target: { kind: "task", taskId: "task-1" },
          action: "Reset task",
        },
        () => pendingReset.promise,
      );

      await state.harness.run((model) => model.linkMergedPullRequest({ removeWorktree: false }));
      expect(state.getLatest().pendingMergedPullRequest).toMatchObject({
        taskId: "task-1",
        errorMessage: expect.stringContaining("Wait for it to finish."),
      });
      expect(link).not.toHaveBeenCalled();

      pendingReset.resolve();
      await reset;
      await state.harness.run((model) => model.linkMergedPullRequest({ removeWorktree: false }));
      expect(link).toHaveBeenCalledTimes(1);
      expect(state.getLatest().pendingMergedPullRequest).toBeNull();
    } finally {
      pendingReset.resolve();
      await state.harness.unmount();
    }
  });

  test("reports link failures and clears the linking state", async () => {
    const testHarness = createOperationsHarness({
      pullRequestHostPort: createPullRequestHostPort({
        taskPullRequestDetect: async () => ({ outcome: "merged", pullRequest }),
        taskPullRequestLinkMerged: async () => {
          throw hostChannelInvokeError(
            new HostChannelRequestError({
              kind: "host",
              response: { message: "Merge cleanup failed" },
            }),
          );
        },
      }),
    });
    await testHarness.harness.mount();

    try {
      await testHarness.harness.run(() => testHarness.getLatest().syncPullRequests("task-1"));
      await testHarness.harness.run(() =>
        testHarness.getLatest().linkMergedPullRequest({ removeWorktree: true }),
      );

      expect(testHarness.getLatest().linkingMergedPullRequestTaskId).toBeNull();
      expect(testHarness.backgroundOperations.getSnapshot()).toMatchObject([
        { phase: "failed", message: "Merge cleanup failed" },
      ]);
      expect(testHarness.getLatest().pendingMergedPullRequest).toBeNull();
    } finally {
      await testHarness.harness.unmount();
    }
  });

  test("delegates unlink failures to the mutation runner and clears unlinking state", async () => {
    const unlinkFailure = new Error("GitHub is unavailable");
    const mutationFailureTitle = createRef<string>();
    const runTaskMutation: TaskMutationRunner["runTaskMutation"] = async (options) => {
      if (options.background) throw new Error("Unexpected background unlink");
      mutationFailureTitle.current = options.failureTitle;
      await options.run(workspaceRefFixture());
      throw unlinkFailure;
    };
    const testHarness = createOperationsHarness({
      runTaskMutation,
      pullRequestHostPort: createPullRequestHostPort({
        taskPullRequestUnlink: async () => {
          throw unlinkFailure;
        },
      }),
    });
    await testHarness.harness.mount();

    try {
      await testHarness.harness.run(() => testHarness.getLatest().unlinkPullRequest("task-1"));

      expect(mutationFailureTitle.current).toBe("Could not unlink pull request");
      expect(testHarness.getLatest().unlinkingPullRequestTaskIds).toEqual(new Set());
    } finally {
      await testHarness.harness.unmount();
    }
  });

  test("consumes consent and prevents a duplicate across a workspace round trip during linking", async () => {
    const linkResult = Promise.withResolvers<ReturnType<typeof createTaskCardFixture>>();
    const otherLinkResult = Promise.withResolvers<ReturnType<typeof createTaskCardFixture>>();
    const taskPullRequestLinkMerged = mock((scope: WorkspaceRef) =>
      scope.workspaceId === "workspace-1" ? linkResult.promise : otherLinkResult.promise,
    );
    const cleanupInputs: { workspaceId: string | null }[] = [];
    const testHarness = createOperationsHarness({
      pullRequestHostPort: createPullRequestHostPort({
        taskPullRequestDetect: async () => ({ outcome: "merged", pullRequest }),
        taskPullRequestLinkMerged,
      }),
      taskChatDraftCleanup: {
        runMutation: async (input) => {
          cleanupInputs.push({ workspaceId: input.workspaceId });
          return input.mutation();
        },
      },
    });
    await testHarness.harness.mount();

    try {
      await testHarness.harness.run(() => testHarness.getLatest().syncPullRequests("task-1"));

      let linkPromise: Promise<void> | null = null;
      await testHarness.harness.run(() => {
        linkPromise = testHarness.getLatest().linkMergedPullRequest({ removeWorktree: true });
        testHarness.getLatest().cancelLinkMergedPullRequest();
      });

      expect(testHarness.getLatest().pendingMergedPullRequest).toBeNull();
      await testHarness.harness.update({ activeRepoPath: "/other-repo" });
      expect(testHarness.getLatest().linkingMergedPullRequestTaskId).toBeNull();
      expect(testHarness.getLatest().pendingMergedPullRequest).toBeNull();
      await testHarness.harness.run(() => testHarness.getLatest().syncPullRequests("task-1"));
      let otherLinkPromise: Promise<void> | undefined;
      await testHarness.harness.run(() => {
        otherLinkPromise = testHarness.getLatest().linkMergedPullRequest({ removeWorktree: true });
      });
      await testHarness.harness.update({ activeRepoPath: "/repo" });
      expect(testHarness.getLatest().linkingMergedPullRequestTaskId).toBe("task-1");
      await testHarness.harness.run(() => {
        testHarness.getLatest().cancelLinkMergedPullRequest();
        void testHarness.getLatest().linkMergedPullRequest({ removeWorktree: true });
      });
      expect(testHarness.getLatest().pendingMergedPullRequest).toBeNull();
      expect(taskPullRequestLinkMerged).toHaveBeenCalledTimes(2);
      expect(cleanupInputs).toEqual([
        { workspaceId: "workspace-1" },
        { workspaceId: "workspace-2" },
      ]);
      await testHarness.harness.update({ activeRepoPath: "/other-repo" });
      await testHarness.harness.run(async () => {
        linkResult.resolve(createTaskCardFixture({ id: "task-1", pullRequest }));
        await linkPromise;
      });
      expect(testHarness.refreshTaskData).toHaveBeenCalledWith(
        { workspaceId: "workspace-1" },
        "task-1",
      );
      expect(testHarness.getLatest().linkingMergedPullRequestTaskId).toBe("task-1");
      await testHarness.harness.run(() => testHarness.getLatest().cancelLinkMergedPullRequest());
      expect(testHarness.getLatest().pendingMergedPullRequest).toBeNull();
      await testHarness.harness.run(async () => {
        otherLinkResult.resolve(createTaskCardFixture({ id: "task-1", pullRequest }));
        await otherLinkPromise;
      });
      expect(testHarness.refreshTaskData).toHaveBeenCalledWith(
        { workspaceId: "workspace-2" },
        "task-1",
      );
      await testHarness.harness.update({ activeRepoPath: "/repo" });
      expect(testHarness.getLatest().pendingMergedPullRequest).toBeNull();
      expect(testHarness.getLatest().linkingMergedPullRequestTaskId).toBeNull();
    } finally {
      await testHarness.harness.unmount();
    }
  });
});
