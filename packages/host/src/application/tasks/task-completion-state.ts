import type { DirectMergeRecord, TaskCompletionObservation } from "@openducktor/contracts";
import { Effect } from "effect";
import type { HostError } from "../../effect/host-errors";
import type { BoundGitPublication, GitPublicationProgress } from "../../ports/git-port";

export type TaskCompletionState = {
  merge?: DirectMergeRecord;
  appliedTargetOid?: string;
  /** The commit of the local target branch before the merge. Only a target with a remote has it. */
  previousTargetOid?: string;
  mergeUncertain?: true;
  publication?: BoundGitPublication;
  progress?: GitPublicationProgress;
  /** The branches that the cleanup deleted. A failed close restores them. */
  deletedBranches?: { name: string; oid: string }[];
  /** The completed cleanup kept the worktree, so a retry that removes it cleans up again. */
  keptWorktree?: true;
  observation: TaskCompletionProgress;
};
/**
 * The completion observation of a task without its runner. The publisher adds the runner, because
 * the completion runs on the runner of the host that publishes it.
 */
export type TaskCompletionProgress = Omit<TaskCompletionObservation, "runnerId">;
type TaskCompletionScope = Pick<TaskCompletionObservation, "workspaceId" | "taskId">;
const scopeKey = ({ workspaceId, taskId }: TaskCompletionScope) =>
  JSON.stringify([workspaceId, taskId]);
export const createTaskCompletionState = (
  publish: ((observation: TaskCompletionProgress) => Effect.Effect<void, HostError>) | undefined,
) => {
  const states = new Map<string, TaskCompletionState>();
  return {
    discard: (scope: TaskCompletionScope) =>
      Effect.gen(function* () {
        const discarded = states.delete(scopeKey(scope));
        if (publish)
          yield* publish({
            workspaceId: scope.workspaceId,
            taskId: scope.taskId,
            phase: "settled",
            confirmedDestinations: [],
            uncertainDestinations: [],
          });
        return discarded;
      }),
    ensure: (scope: TaskCompletionScope) => {
      const key = scopeKey(scope);
      const current = states.get(key);
      if (current) return current;
      const state: TaskCompletionState = {
        observation: {
          workspaceId: scope.workspaceId,
          taskId: scope.taskId,
          phase: "settled",
          confirmedDestinations: [],
          uncertainDestinations: [],
        },
      };
      states.set(key, state);
      return state;
    },
    publish: (state: TaskCompletionState) => {
      state.observation.confirmedDestinations =
        state.progress?.destinations
          .filter((value) => value.outcome === "confirmed")
          .map((value) => value.identity) ?? [];
      state.observation.uncertainDestinations =
        state.progress?.destinations
          .filter((value) => value.outcome === "uncertain")
          .map((value) => value.identity) ?? [];
      return publish ? publish(structuredClone(state.observation)) : Effect.void;
    },
  };
};
