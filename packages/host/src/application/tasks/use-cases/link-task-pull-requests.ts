import { Effect } from "effect";
import { normalizePathForComparison } from "../../../domain/path-comparison";
import { localBranchName } from "../../../domain/task/task-branch-policy";
import {
  findBranchPullRequest,
  type WorkspacePullRequestPass,
} from "../../pull-requests/workspace-pull-request-pass";
import { requireDependencies, requireTaskMergeGit } from "../support/required-task-dependencies";
import type { TaskServiceUseCaseInput } from "../task-service";

/**
 * Links each candidate task to the one open pull request of its worktree branch. The link keeps
 * the task status. A merged pull request closes the task in a later refresh.
 */
export const createTaskPullRequestLinks =
  ({
    taskStore,
    taskMergeGit,
  }: {
    taskStore: TaskServiceUseCaseInput["taskStore"];
    taskMergeGit: TaskServiceUseCaseInput["taskMergeGit"] | undefined;
  }) =>
  (pass: WorkspacePullRequestPass, onLinked: (taskId: string) => void) =>
    Effect.gen(function* () {
      const candidates = yield* taskStore.listPullRequestLinkCandidates({
        workspaceId: pass.workspaceId,
      });
      if (candidates.length === 0) return;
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
          branchByWorktree.set(normalizePathForComparison(worktreePath), localBranchName(ref));
      for (const { taskId, worktreePath } of taskWorktrees) {
        const task = candidatesById.get(taskId);
        const branch = branchByWorktree.get(normalizePathForComparison(worktreePath));
        if (!task || branch === undefined) continue;
        const match = yield* findBranchPullRequest(pass, branch, task.targetBranch);
        if (!match) continue;
        yield* taskStore.setPullRequest({
          workspaceId: pass.workspaceId,
          taskId,
          pullRequest: match.record,
        });
        onLinked(taskId);
      }
    });
