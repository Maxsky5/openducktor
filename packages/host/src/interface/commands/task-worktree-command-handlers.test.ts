import { invokeHostCommand } from "../../test-support/invoke-host-command";
import { Effect } from "effect";
import type { TaskWorktreeService } from "../../application/tasks/worktrees/task-worktree-service";
import { HostOperationError } from "../../effect/host-errors";
import {
  type CreateHostCommandRouterInput,
  createEffectHostCommandRouter,
  toPromiseHostCommandRouter,
} from "../router/host-command-router";
import { TEST_RUNNER_ID } from "../../test-support/runner-id";

import { createTaskWorktreeCommandHandlers } from "./task-worktree-command-handlers";

const createHostCommandRouter = (input: Omit<CreateHostCommandRouterInput, "runnerId">) =>
  toPromiseHostCommandRouter(createEffectHostCommandRouter({ runnerId: TEST_RUNNER_ID, ...input }));

describe("createTaskWorktreeCommandHandlers", () => {
  test("routes task_worktree_get to the service", async () => {
    const calls: unknown[] = [];
    const service: TaskWorktreeService = {
      getTaskWorktree(input) {
        return Effect.tryPromise({
          try: async () => {
            calls.push(input);
            return { workingDirectory: "/worktrees/task-1" };
          },
          catch: (cause) =>
            new HostOperationError({
              operation: "test.effect",
              message: cause instanceof Error ? cause.message : String(cause),
              cause: cause,
            }),
        });
      },
    };
    const router = createHostCommandRouter({
      handlers: createTaskWorktreeCommandHandlers(service),
    });
    await expect(
      invokeHostCommand(router, "task_worktree_get", {
        workspaceId: "repo",
        taskId: "task-1",
      }),
    ).resolves.toEqual({
      workingDirectory: "/worktrees/task-1",
    });
    expect(calls).toEqual([{ workspaceId: "repo", taskId: "task-1" }]);
  });
  test("rejects malformed command inputs before calling the service", async () => {
    const calls: unknown[] = [];
    const service: TaskWorktreeService = {
      getTaskWorktree(input) {
        return Effect.tryPromise({
          try: async () => {
            calls.push(input);
            throw new Error("unexpected call");
          },
          catch: (cause) =>
            new HostOperationError({
              operation: "test.effect",
              message: cause instanceof Error ? cause.message : String(cause),
              cause: cause,
            }),
        });
      },
    };
    const router = createHostCommandRouter({
      handlers: createTaskWorktreeCommandHandlers(service),
    });
    await expect(
      invokeHostCommand(router, "task_worktree_get", { workspaceId: "repo" }),
    ).rejects.toThrow("taskId is required.");
    await expect(invokeHostCommand(router, "task_worktree_get")).rejects.toThrow(
      "task_worktree_get input must be an object.",
    );
    expect(calls).toEqual([]);
  });
});
