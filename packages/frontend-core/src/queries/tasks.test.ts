import { NO_PROJECT_WORKSPACE_ID } from "@openducktor/contracts";
import { isCancelledError, QueryObserver } from "@tanstack/react-query";
import { createHostClient } from "@openducktor/host-client";
import { builtinWorkspaceWorkflowFixture } from "../test-support/workflow-fixtures";
import { describe, expect, mock, test } from "bun:test";
import { createWireTaskCardFixture } from "../test-support/shared-test-fixtures";
import { createTestClientConnection } from "../test-support/test-client-connection";
import { workspaceRefFixture } from "../test-support/workspace-ref-fixture";
import {
  invalidateRepoTaskQueries,
  repoTaskDataQueryOptions,
  repoTaskIdsQueryOptions,
  unfilteredRepoTaskDataQueryOptions,
  taskQueryKeys,
} from "./tasks";

const scope = workspaceRefFixture();

describe("tasks query options", () => {
  test.each([
    { options: repoTaskDataQueryOptions, command: "tasksList" as const },
    { options: unfilteredRepoTaskDataQueryOptions, command: "tasksListAll" as const },
  ])(
    "loads task data through the production query and resolves its exact workflow",
    async ({ options, command }) => {
      const task = createWireTaskCardFixture({ id: "task-1", title: "Task" });
      const rows = Promise.withResolvers<(typeof task)[]>();
      const read = mock((_requestedScope: typeof scope) => rows.promise);
      const board = mock(async () => builtinWorkspaceWorkflowFixture);
      const connection = createTestClientConnection({
        client: { [command]: read, workspaceWorkflowGet: board },
      });
      try {
        const pending = connection.queryClient.fetchQuery(options(scope));
        expect(board).toHaveBeenCalledTimes(1);
        rows.resolve([task]);
        const result = await pending;
        expect(read.mock.calls.map(([requestedScope]) => requestedScope)).toEqual([scope]);
        expect(result.tasks).toHaveLength(1);
        expect(result.tasks[0]).toMatchObject({ id: task.id, workflow: task.workflow });
        expect(result.tasks[0]?.taskWorkflow.reference).toEqual(task.workflow);
        expect(result.tasks[0]?.sharedState.id).toBe(task.status);
      } finally {
        rows.resolve([]);
        await connection.dispose();
      }
    },
  );

  test("isolates replacement workspaces at the same repository path", async () => {
    const connection = createTestClientConnection();
    const queryClient = connection.queryClient;
    const replacement = workspaceRefFixture("replacement");
    try {
      queryClient.setQueryData(taskQueryKeys.repoData(scope), { tasks: [] });
      queryClient.setQueryData(taskQueryKeys.repoData(replacement), { tasks: [] });
      await invalidateRepoTaskQueries(queryClient, scope);
      expect(queryClient.getQueryState(taskQueryKeys.repoData(scope))?.isInvalidated).toBe(true);
      expect(queryClient.getQueryState(taskQueryKeys.repoData(replacement))?.isInvalidated).toBe(
        false,
      );
    } finally {
      await connection.dispose();
    }
  });

  test("rejects a task whose workflow revision is outside the host inventory", async () => {
    const task = createWireTaskCardFixture();
    task.workflow = { ...task.workflow, revision: task.workflow.revision + 1 };
    const connection = createTestClientConnection({ client: { tasksList: async () => [task] } });
    try {
      await expect(
        connection.queryClient.fetchQuery(repoTaskDataQueryOptions(scope)),
      ).rejects.toThrow("outside this workspace");
      expect(connection.queryClient.getQueryData(taskQueryKeys.repoData(scope))).toBeUndefined();
    } finally {
      await connection.dispose();
    }
  });

  test("aborts a cancelled board request and discards a late reply", async () => {
    const rows = Promise.withResolvers<ReturnType<typeof createWireTaskCardFixture>[]>();
    const onAbort = mock(() => {});
    const host = createHostClient(async (command, _args, schema, options) => {
      expect(command).toBe("tasks_list");
      options?.signal?.addEventListener("abort", onAbort, { once: true });
      return schema.parse(await rows.promise);
    });
    const connection = createTestClientConnection({ client: { tasksList: host.tasksList } });
    const queryClient = connection.queryClient;
    try {
      const pending = queryClient
        .fetchQuery(repoTaskDataQueryOptions(scope))
        .catch((cause: unknown) => cause);
      await queryClient.cancelQueries({ queryKey: taskQueryKeys.repoData(scope) });
      rows.resolve([createWireTaskCardFixture()]);
      expect(isCancelledError(await pending)).toBe(true);
      expect(onAbort).toHaveBeenCalledTimes(1);
      expect(queryClient.getQueryData(taskQueryKeys.repoData(scope))).toBeUndefined();
    } finally {
      rows.resolve([]);
      await connection.dispose();
    }
  });
});

test("No project has no tasks in its first render, and its task reads do not reach the host", async () => {
  const connection = createTestClientConnection();
  const { queryClient } = connection;
  const scope = { workspaceId: NO_PROJECT_WORKSPACE_ID };
  const observer = new QueryObserver(queryClient, repoTaskDataQueryOptions(scope));
  expect(observer.getCurrentResult()).toMatchObject({ status: "success", data: { tasks: [] } });
  // The test host fails each command without a handler.
  expect((await observer.refetch()).error).toBeNull();
  expect(await queryClient.fetchQuery(unfilteredRepoTaskDataQueryOptions(scope))).toEqual({
    tasks: [],
  });
  expect(await queryClient.fetchQuery(repoTaskIdsQueryOptions(scope))).toEqual([]);
  await connection.dispose();
});
