import "../../test-support/dom-environment";
import { expect, mock, onTestFinished, test } from "bun:test";
import type { TaskWorktreeRestoreInput, TaskWorktreeRestoreOption } from "@openducktor/contracts";
import { act, renderHook, waitFor } from "@testing-library/react";
import type { PropsWithChildren } from "react";
import { ClientConnectionProvider } from "../../connection/client-connection-react";
import { TEST_RUNNER_ID } from "../../test-support/runner-fixture";
import {
  createTestClientConnection,
  type TestClientConnectionOptions,
} from "../../test-support/test-client-connection";
import { setupTestingLibraryFakeTimers } from "../../test-support/testing-library-fake-timers";
import {
  type TaskWorktreeIssue,
  useTaskSessionWorktree,
  useWorktreeNotice,
  useWorktreeRestorer,
} from "./use-task-worktree-recovery";

setupTestingLibraryFakeTimers();

const task = { id: "task", status: "in_progress", runnerId: TEST_RUNNER_ID };
const origin = { kind: "remote", remote: "origin", branch: "topic" } as const;
const backup = { kind: "remote", remote: "backup", branch: "topic" } as const;
const target = { kind: "target", remote: "origin", branch: "main" } as const;
const noAccess = { kind: "unavailable", remote: "backup", message: "Sign in." } as const;
const missing: TaskWorktreeIssue = { workspaceId: "workspace", taskId: "task", issue: "missing" };

function renderWithHost<T>(hook: () => T, options: TestClientConnectionOptions) {
  const connection = createTestClientConnection(options);
  const { result, unmount } = renderHook(hook, {
    wrapper: ({ children }: PropsWithChildren) => (
      <ClientConnectionProvider connection={connection}>{children}</ClientConnectionProvider>
    ),
  });
  onTestFinished(() => {
    unmount();
    connection.queryClient.clear();
  });
  return result;
}

test("keeps a failed check visible until the next check settles", async () => {
  const error = new Error("Runner unavailable.");
  const retry = Promise.withResolvers<boolean>();
  const result = renderWithHost(
    () => ({
      issue: useTaskSessionWorktree("workspace", task, true),
      notice: useWorktreeNotice({ ...missing, issue: error }),
    }),
    {
      client: {
        taskWorktreeRecoveryRequired: mock(() => retry.promise).mockRejectedValueOnce(error),
      },
    },
  );
  await waitFor(() => expect(result.current.issue).toBe(error));
  expect(result.current.notice).toMatchObject({ kind: "check", detail: "Runner unavailable." });
  act(result.current.notice.onAction);
  await waitFor(() => expect(result.current.notice.isPending).toBe(true));
  expect(result.current.issue).toBe(error);
  retry.resolve(true);
  await waitFor(() => expect(result.current.issue).toBe("missing"));
});

const renderRestore = (
  options: TaskWorktreeRestoreOption[],
  restore = mock(async (_input: TaskWorktreeRestoreInput) => {}),
) => ({
  restore,
  result: renderWithHost(() => useWorktreeNotice(missing), {
    client: { taskWorktreeRestoreOptions: async () => options, taskWorktreeRestore: restore },
  }),
});

test("restores the only task branch without a question", async () => {
  const { result, restore } = renderRestore([origin, noAccess]);
  act(result.current.onAction);
  await waitFor(() => expect(restore).toHaveBeenCalledTimes(1));
  expect(restore.mock.calls[0]![0].source).toEqual(origin);
  expect(result.current.choice).toBeNull();
});

test.each([
  ["several task branches", [origin, backup], backup],
  ["no task branch", [target], target],
] as const)("asks before it restores with %s", async (_, sources, picked) => {
  const { result, restore } = renderRestore([...sources]);
  act(result.current.onAction);
  await waitFor(() => expect(result.current.choice?.sources).toEqual([...sources]));
  act(() => result.current.choice!.answer(null));
  await waitFor(() => expect(result.current.isPending).toBe(false));
  expect(restore).not.toHaveBeenCalled();
  expect(result.current.error).toBeNull();

  act(result.current.onAction);
  await waitFor(() => expect(result.current.choice).not.toBeNull());
  act(() => result.current.choice!.answer(picked));
  await waitFor(() => expect(restore).toHaveBeenCalledTimes(1));
  expect(restore.mock.calls[0]![0].source).toEqual(picked);
});

test("names the remote that hides the task branches", async () => {
  const { result, restore } = renderRestore([noAccess]);
  act(result.current.onAction);
  await waitFor(() => expect(result.current.error).toBe("Cannot check backup. Sign in."));
  expect(restore).not.toHaveBeenCalled();
});

test("a chat that opens again shows the running restore and its failure", async () => {
  const restoring = Promise.withResolvers<void>();
  const result = renderWithHost(
    () => ({ left: useWorktreeNotice(missing), opened: useWorktreeNotice(missing) }),
    {
      client: {
        taskWorktreeRecoveryRequired: async () => true,
        taskWorktreeRestoreOptions: async () => [origin],
        taskWorktreeRestore: () => restoring.promise,
      },
    },
  );
  act(result.current.left.onAction);
  await waitFor(() => expect(result.current.opened.isPending).toBe(true));
  restoring.reject(new Error("Cannot write the folder."));
  await waitFor(() => expect(result.current.opened.error).toBe("Cannot write the folder."));
  expect(result.current.opened.isPending).toBe(false);
});

test("a question that nobody can answer does not keep the restore running", async () => {
  const options = Promise.withResolvers<TaskWorktreeRestoreOption[]>();
  const connection = createTestClientConnection({
    client: { taskWorktreeRestoreOptions: () => options.promise },
  });
  const wrapper = ({ children }: PropsWithChildren) => (
    <ClientConnectionProvider connection={connection}>{children}</ClientConnectionProvider>
  );
  const left = renderHook(() => useWorktreeNotice(missing), { wrapper });
  act(left.result.current.onAction);
  await waitFor(() => expect(left.result.current.isPending).toBe(true));
  left.unmount();
  options.resolve([target]);
  const opened = renderHook(() => useWorktreeNotice(missing), { wrapper });
  try {
    await waitFor(() => expect(opened.result.current.isPending).toBe(false));
    expect(opened.result.current.choice).toBeNull();
  } finally {
    opened.unmount();
    connection.queryClient.clear();
  }
});

test("a chat that was not on screen during the restore does not show the notice again", async () => {
  let folderExists = false;
  const connection = createTestClientConnection({
    client: {
      taskWorktreeRecoveryRequired: async () => !folderExists,
      taskWorktreeRestoreOptions: async () => [origin],
      taskWorktreeRestore: async () => {
        folderExists = true;
      },
    },
  });
  const wrapper = ({ children }: PropsWithChildren) => (
    <ClientConnectionProvider connection={connection}>{children}</ClientConnectionProvider>
  );
  const issues: unknown[] = [];
  const chat = renderHook(
    ({ onScreen }) => {
      const issue = useTaskSessionWorktree("workspace", task, onScreen);
      issues.push(issue);
      return issue;
    },
    { wrapper, initialProps: { onScreen: true } },
  );
  const board = renderHook(() => useWorktreeRestorer(), { wrapper });
  try {
    await waitFor(() => expect(chat.result.current).toBe("missing"));
    chat.rerender({ onScreen: false });
    await act(() => board.result.current.restore("workspace", task.id));
    issues.length = 0;
    chat.rerender({ onScreen: true });
    await waitFor(() => expect(connection.queryClient.isFetching()).toBe(0));
    expect(issues).not.toContain("missing");
  } finally {
    chat.unmount();
    board.unmount();
    connection.queryClient.clear();
  }
});
