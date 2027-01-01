import { TASK_CLOSED_STATE, type TaskWorktreeRecoveryInput } from "@openducktor/contracts";
import { Effect } from "effect";
import { normalizePathForComparison } from "../../../domain/path-comparison";
import { selectedRunnerId } from "../../../ports/runner-registry-port";
import type { TaskStorePort } from "../../../ports/task-repository-ports";
import type { WorktreeStartPort } from "../../../ports/worktree-start-port";
import { loadTaskSessions } from "../support/task-sessions";
import type { TaskIdInput } from "../task-inputs";
import { checkTaskPlacement } from "./task-placement";

// A new role can use a previous role's worktree. A reattach uses its own directory.
export const hasSessionInWorktree = (
  taskStore: TaskStorePort,
  input: TaskIdInput,
  worktreePath: string,
  sessions?: readonly { workingDirectory: string }[],
) =>
  Effect.gen(function* () {
    const saved = sessions ?? (yield* loadTaskSessions(taskStore, { ...input, rootsOnly: true }));
    const path = normalizePathForComparison(worktreePath);
    return saved.some((session) => normalizePathForComparison(session.workingDirectory) === path);
  });

export const taskWorktreeRecoveryRequired = (
  taskStore: TaskStorePort,
  worktreeStart: WorktreeStartPort,
  { workspaceId, taskId, sessionDirectory }: TaskWorktreeRecoveryInput,
) =>
  Effect.gen(function* () {
    const input = { workspaceId, taskId };
    const task = yield* taskStore.getTask(input);
    if (!task.runnerId || task.status === TASK_CLOSED_STATE) return false;
    yield* checkTaskPlacement(task, yield* selectedRunnerId);
    const target = yield* worktreeStart.resolveTaskTarget({
      ...input,
      role: "restore",
      targetWorkingDirectory: null,
    });
    if (target.worktreeExists) return false;
    const sessions = sessionDirectory ? [{ workingDirectory: sessionDirectory }] : undefined;
    return yield* hasSessionInWorktree(taskStore, input, target.worktreePath, sessions);
  });
