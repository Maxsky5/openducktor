import {
  createTestHostCommandRouter,
  invokeHostCommand,
} from "../../test-support/invoke-host-command";
import { Effect } from "effect";
import type { TaskWorktreeService } from "../../application/tasks/worktrees/task-worktree-service";

import { createTaskWorktreeCommandHandlers } from "./task-worktree-command-handlers";

describe("createTaskWorktreeCommandHandlers", () => {
  test("routes task_worktree_get to the service", async () => {
    const calls: unknown[] = [];
    const service: TaskWorktreeService = {
      getTaskWorktree(input) {
        calls.push(input);
        return Effect.succeed({ workingDirectory: "/worktrees/task-1" });
      },
    };
    const router = createTestHostCommandRouter({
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
    const service: TaskWorktreeService = {
      getTaskWorktree: () => Effect.die("unexpected call"),
    };
    const router = createTestHostCommandRouter({
      handlers: createTaskWorktreeCommandHandlers(service),
    });
    await expect(
      invokeHostCommand(router, "task_worktree_get", { workspaceId: "repo" }),
    ).rejects.toThrow("taskId is required.");
    await expect(invokeHostCommand(router, "task_worktree_get")).rejects.toThrow(
      "task_worktree_get input must be an object.",
    );
  });
});
