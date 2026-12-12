import type { TaskWorktreeSummary, WorkspaceRef } from "@openducktor/contracts";
import { Effect } from "effect";
import type { HostValidationErrorAggregate } from "../../../effect/host-errors";
import type { SettingsConfigError } from "../../../ports/settings-config-port";
import type { TaskWorktreeReadPort } from "../../../ports/task-cleanup-port";
import { workspaceNotConfigured } from "../../workspaces/shared-repo-settings-reads";

type TaskWorktreeServiceError = HostValidationErrorAggregate | SettingsConfigError;

export type TaskWorktreeService = {
  getTaskWorktree(
    input: TaskWorktreeInput,
  ): Effect.Effect<TaskWorktreeSummary | null, TaskWorktreeServiceError>;
};
export type TaskWorktreeInput = WorkspaceRef & {
  taskId: string;
};
export type CreateTaskWorktreeServiceInput = {
  /**
   * The saved settings of the server. The read gives null, or fails, for a workspace that the
   * server does not save. It reads no checkout.
   */
  savedRepoConfigs: {
    readRepoConfig(
      workspaceId: string,
    ): Effect.Effect<{ workspaceId: string } | null, TaskWorktreeServiceError>;
  };
  /** The runner of the checkout resolves and reads the task worktree. */
  worktreeReads: TaskWorktreeReadPort;
};

export const createTaskWorktreeService = ({
  savedRepoConfigs,
  worktreeReads,
}: CreateTaskWorktreeServiceInput): TaskWorktreeService => ({
  getTaskWorktree({ workspaceId, taskId }) {
    return Effect.gen(function* () {
      // The read of the saved workspace fails for an unknown workspace before the runner reads.
      if ((yield* savedRepoConfigs.readRepoConfig(workspaceId)) === null)
        return yield* workspaceNotConfigured(workspaceId);
      return yield* worktreeReads.readTaskWorktree({ workspaceId, taskId });
    });
  },
});
