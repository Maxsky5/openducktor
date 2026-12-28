import { Effect } from "effect";
import { normalizePathForComparison } from "../../../domain/path-comparison";
import { localBranchName } from "../../../domain/task/task-branch-policy";
import type { PullRequestSync } from "../sync/pull-request-sync-target";
import { groupSyncCandidates } from "../sync/task-sync-targets";
import { requireDependencies, requireTaskMergeGit } from "../support/required-task-dependencies";
import type { TaskServiceError, TaskServiceUseCaseInput } from "../task-service";

/**
 * Links each candidate task to the one open pull request of its worktree branch. The link keeps
 * the task status. A merged pull request closes the task in a later refresh. It returns the
 * failure of each runner that could not finish, after it tried every runner.
 */
export const createTaskPullRequestLinks =
  ({
    taskStore,
    taskMergeGit,
  }: {
    taskStore: TaskServiceUseCaseInput["taskStore"];
    taskMergeGit: TaskServiceUseCaseInput["taskMergeGit"] | undefined;
  }) =>
  (sync: PullRequestSync, onLinked: (taskId: string) => void) =>
    Effect.gen(function* () {
      const rows = yield* taskStore.listPullRequestLinkCandidates({
        workspaceId: sync.workspaceId,
      });
      const { groups } = groupSyncCandidates(sync.checkouts, rows);
      const failures: TaskServiceError[] = [];
      for (const { target, tasks: candidates } of groups.values()) {
        const work = target.run(
          Effect.gen(function* () {
            const pass = yield* target.read;
            const mergeGit = yield* requireDependencies(() => requireTaskMergeGit(taskMergeGit));
            const { taskWorktrees, branchTips } = yield* mergeGit.readWorkspace({
              workspaceId: pass.workspaceId,
              checkoutPath: pass.repoConfig.repoPath,
              taskIds: candidates.map((task) => task.id),
            });
            const candidatesById = new Map(candidates.map((task) => [task.id, task]));
            // Git prints a worktree path with `/` on Windows, so both sides need the same form. A
            // detached worktree has no branch tip.
            const branchByWorktree = new Map<string, string>();
            for (const { ref, worktreePath } of branchTips)
              if (worktreePath !== null)
                branchByWorktree.set(
                  normalizePathForComparison(worktreePath),
                  localBranchName(ref),
                );
            for (const { taskId, worktreePath } of taskWorktrees) {
              const task = candidatesById.get(taskId);
              const branch = branchByWorktree.get(normalizePathForComparison(worktreePath));
              if (!task || branch === undefined) continue;
              const match = yield* pass.findOpenForBranch(branch, task.targetBranch);
              if (!match) continue;
              yield* taskStore.setPullRequest({
                workspaceId: pass.workspaceId,
                taskId,
                pullRequest: match.record,
              });
              onLinked(taskId);
            }
          }),
        );
        const outcome = yield* Effect.result(work);
        if (outcome._tag === "Failure") failures.push(outcome.failure);
      }
      return failures;
    });
