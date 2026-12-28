import { Effect } from "effect";
import type { TaskPlacementCoordinator } from "../application/tasks/worktrees/task-placement";

/** Runs the preparation of a task whose runner is already assigned. */
export const assignedTaskPlacement: Pick<TaskPlacementCoordinator, "prepare"> = {
  prepare: (_target, work) => work.pipe(Effect.map((value) => ({ value, release: Effect.void }))),
};
