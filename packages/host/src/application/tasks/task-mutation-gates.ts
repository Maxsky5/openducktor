import type { WorkspaceRef } from "@openducktor/contracts";
import { Context, Effect } from "effect";
import { createSerialGate, type PauseTurn, type SerialGate } from "../../effect/serial-gate";
import { backgroundGate } from "../operation-progress/background-operation-progress";

/** The workspace of a mutation, and its task when the mutation changes one existing task. */
export type TaskMutationScope = WorkspaceRef & { taskId?: string };

export type TaskMutationGates = {
  runMutation<A, E, R>(
    scope: TaskMutationScope,
    mutation: Effect.Effect<A, E, R>,
  ): Effect.Effect<A, E, R>;
  /**
   * Runs a close, a reset, or another cleanup that can remove worktrees. These cleanups run one at a
   * time in a workspace. A cleanup of one task leaves the mutation gate during the removal. See
   * `outsideMutationGate`.
   */
  runCleanup<A, E, R>(
    scope: TaskMutationScope,
    cleanup: Effect.Effect<A, E, R>,
  ): Effect.Effect<A, E, R>;
};

/** The turn in the mutation gate that a cleanup of one task can leave. */
const CurrentCleanupPause = Context.Reference<PauseTurn | null>(
  "@openducktor/host/CurrentTaskCleanupPause",
  { defaultValue: () => null },
);

/**
 * Lets the other tasks of the workspace change while a cleanup removes worktrees, which can take
 * minutes. The cleanup keeps its task gate, the cleanup gate, and its lifecycle locks, so nothing
 * else changes its task, and no other operation of `runCleanup` runs. Reset Implementation of
 * another task takes no cleanup gate, so it can remove worktrees at the same time. An operation that
 * is no cleanup of one task runs `work` in its turn.
 */
export const outsideMutationGate = <A, E, R>(
  work: Effect.Effect<A, E, R>,
): Effect.Effect<A, E, R> =>
  Effect.flatMap(CurrentCleanupPause, (pause) => (pause ? pause(work) : work));

/**
 * The gates of the task mutations. The mutations of one workspace run in arrival order in the
 * mutation gate. A cleanup can leave that gate, so two more gates keep the rest of the order: the
 * other mutations of its task wait in the task gate, and the other operations of `runCleanup` wait
 * in the cleanup gate. A mutation takes them in the order task, cleanup, mutation. A holder of the
 * mutation gate never waits for the first two, so the gates cannot block each other.
 */
export const createTaskMutationGates = (): TaskMutationGates => {
  type Gate = Pick<SerialGate, "run" | "isActive">;
  const taskGate = createSerialGate();
  const cleanupGate = createSerialGate();
  const mutationGate = createSerialGate();
  const pausableMutationGate: Gate = {
    isActive: mutationGate.isActive,
    run: (key, work) =>
      mutationGate.runPausable(key, (pause) =>
        Effect.provideService(work, CurrentCleanupPause, pause),
      ),
  };
  const inGate = <A, E, R>(gate: Gate, key: string, work: Effect.Effect<A, E, R>) =>
    backgroundGate(gate, key, work, "Wait for other task changes");
  const inTaskGate = <A, E, R>(
    { workspaceId, taskId }: TaskMutationScope,
    work: Effect.Effect<A, E, R>,
  ) => (taskId === undefined ? work : inGate(taskGate, `${workspaceId}\0${taskId}`, work));

  return {
    runMutation: (scope, mutation) =>
      inTaskGate(scope, inGate(mutationGate, scope.workspaceId, mutation)),
    runCleanup: (scope, cleanup) => {
      // A cleanup of many tasks holds no task gate, so it keeps its turn.
      const gate = scope.taskId === undefined ? mutationGate : pausableMutationGate;
      const { workspaceId } = scope;
      return inTaskGate(
        scope,
        inGate(cleanupGate, workspaceId, inGate(gate, workspaceId, cleanup)),
      );
    },
  };
};
