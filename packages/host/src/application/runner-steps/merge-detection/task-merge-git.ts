import { Effect, Semaphore } from "effect";
import { canonicalTargetBranch, targetBranchRef } from "../../../domain/task";
import type { MachineGitPort } from "../../../ports/git-port";
import type { TaskBranchClaimsPort } from "../../../ports/task-branch-claims-port";
import type { TaskMergeChecks, TaskMergeGitPort } from "../../../ports/task-merge-git-port";
import { listLocalBranchTips } from "../../tasks/support/task-branch-tips";
import type { WorktreeLocations } from "../worktrees/worktree-locations";
import { checkMovedTasks, type MovedTask } from "./task-merge-batch";
import {
  failedEntry,
  knownOwnCommit,
  withCheckedAt,
} from "../../tasks/merge-detection/task-merge-entries";

/** The task checks of all workspaces run at most this many Git commands at a time. */
const CHECK_CONCURRENCY = 4;

/**
 * The merge detection steps over the ports of the machine. The runner runs them for the server,
 * and unit tests build them over their test doubles.
 */
export const createLocalTaskMergeGit = ({
  gitPort,
  branchClaims,
  locations,
}: {
  gitPort: MachineGitPort;
  branchClaims: Pick<TaskBranchClaimsPort, "list">;
  /** Resolves the task worktrees of the workspaces of this runner. */
  locations: Pick<WorktreeLocations, "canonicalBase" | "bases">;
}): TaskMergeGitPort => {
  // Many workspaces can run passes together, so one limit holds for all of them.
  const checks = Semaphore.makeUnsafe(CHECK_CONCURRENCY);
  return {
    readWorkspace: ({ workspaceId, checkoutPath, taskIds }) =>
      Effect.gen(function* () {
        const gitRepoPath = yield* gitPort.canonicalizePath(checkoutPath);
        const canonicalBase = yield* locations.canonicalBase(workspaceId);
        const branchTips = yield* listLocalBranchTips(gitPort, gitRepoPath);
        const claims = yield* branchClaims.list({ workspaceId });
        return {
          gitRepoPath,
          taskWorktrees: taskIds.map((taskId) => ({
            taskId,
            worktreePath: locations.bases.taskWorktree(canonicalBase, taskId),
          })),
          branchTips,
          claims: claims.map(({ taskId, branchClaims: names }) => ({
            taskId,
            branchClaims: [...names],
          })),
        };
      }),
    checkTasks: ({ gitRepoPath, checkedAt, checks: pending }) =>
      Effect.gen(function* () {
        const result: TaskMergeChecks = { entries: [], failures: [] };
        if (pending.length === 0) return result;
        const targetTips = yield* gitPort.listRefTips(gitRepoPath, [
          ...new Set(pending.map((check) => targetBranchRef(check.status.targetBranch))),
        ]);
        const moved: MovedTask[] = [];
        for (const check of pending) {
          const { status, branchOid, lastTips } = check;
          const targetRef = targetBranchRef(status.targetBranch);
          const targetTip = targetTips.find((tip) => tip.ref === targetRef);
          if (!targetTip) {
            const message = `Target branch ${canonicalTargetBranch(status.targetBranch)} does not exist.`;
            result.entries.push(failedEntry(status, message, checkedAt));
          } else if (lastTips?.branchOid === branchOid && lastTips.targetOid === targetTip.oid) {
            // Neither tip moved, so the last result holds and the check needs no Git call.
            result.entries.push({
              status: { ...status, result: withCheckedAt(status.result, checkedAt) },
              checkedTips: lastTips,
              ownCommit: knownOwnCommit(check),
            });
          } else {
            moved.push({ check, targetTip });
          }
        }
        const checked = yield* checkMovedTasks({
          gitPort,
          gitRepoPath,
          moved,
          checkedAt,
          withPermit: (effect) => checks.withPermit(effect),
          logFailure: (taskIds, message) =>
            Effect.sync(() => {
              result.failures.push({ taskIds, message });
            }),
        });
        result.entries.push(...checked);
        return result;
      }),
  };
};
