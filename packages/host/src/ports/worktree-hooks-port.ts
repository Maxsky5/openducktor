import type { Effect } from "effect";
import type {
  HostOperationErrorAggregate,
  HostValidationErrorAggregate,
} from "../effect/host-errors";

/** The repository hooks that run in a worktree. Only the runner of the worktree runs them. */
export type WorktreeHooksPort = {
  /**
   * Runs the before worktree removal commands in order in the worktree. A failed command stops the
   * run and fails with a validation error that names the command and its output.
   */
  runBeforeRemovalHooks(input: {
    worktreePath: string;
    commands: readonly string[];
    environment?: Readonly<Record<string, string>> | undefined;
  }): Effect.Effect<void, HostValidationErrorAggregate | HostOperationErrorAggregate>;
};
