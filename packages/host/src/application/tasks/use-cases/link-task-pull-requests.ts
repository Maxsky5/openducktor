import type { PullRequest } from "@openducktor/contracts";
import { Effect } from "effect";
import { normalizePathForComparison } from "../../../domain/path-comparison";
import { localBranchName } from "../../../domain/task/task-branch-policy";
import type {
  PullRequestLinkCandidate,
  TaskStoreError,
} from "../../../ports/task-repository-ports";
import type { WorkspacePullRequestPass } from "../../pull-requests/workspace-pull-request-pass";
import { requireDependencies, requireTaskMergeGit } from "../support/required-task-dependencies";
import type { TaskServiceUseCaseInput } from "../task-service";

/** Finds the one open pull request of the worktree branch of each candidate task. */
export const createTaskPullRequestMatcher =
  (taskMergeGit: TaskServiceUseCaseInput["taskMergeGit"] | undefined) =>
  (
    pass: WorkspacePullRequestPass,
    candidates: readonly PullRequestLinkCandidate[],
    onMatch: (taskId: string, pullRequest: PullRequest) => Effect.Effect<void, TaskStoreError>,
  ) =>
    Effect.gen(function* () {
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
        const match = yield* pass.findOpenForBranch(branch, task.targetBranch);
        if (!match) continue;
        yield* onMatch(taskId, match.record);
      }
    });
