import type { TaskWorktreeService } from "../../application/tasks/worktrees/task-worktree-service";
import type { HostCommandHandlerDefinitions } from "../router/host-command-router";
import { parseTaskIdInput } from "./task-command-inputs";

export const createTaskWorktreeCommandHandlers = (taskWorktreeService: TaskWorktreeService) =>
  ({
    task_worktree_get: (args) =>
      taskWorktreeService.getTaskWorktree(parseTaskIdInput(args, "task_worktree_get input")),
  }) satisfies HostCommandHandlerDefinitions;
