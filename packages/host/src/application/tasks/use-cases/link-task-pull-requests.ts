import { Effect } from "effect";
import { LOCAL_BRANCH_REF_PREFIX, localBranchName } from "../../../domain/task/task-branch-policy";
import { HostDependencyError } from "../../../effect/host-errors";
import {
  findBranchPullRequest,
  type WorkspacePullRequestPass,
} from "../../pull-requests/workspace-pull-request-pass";
import { requireDependencies } from "../support/required-task-dependencies";
import type { TaskServiceUseCaseInput } from "../task-service";

/**
 * Links each candidate task to the one open pull request of its worktree branch. The link keeps
 * the task status. A merged pull request closes the task in a later refresh.
 */
export const createTaskPullRequestLinks = ({
  taskStore,
  taskMergeGit,
}: {
  taskStore: TaskServiceUseCaseInput["taskStore"];
  taskMergeGit: TaskServiceUseCaseInput["taskMergeGit"] | undefined;
}) => {
  return (pass: WorkspacePullRequestPass, onLinked: (taskId: string) => void) =>
    Effect.gen(function* () {
      const candidates = yield* taskStore.listPullRequestLinkCandidates({
        workspaceId: pass.workspaceId,
      });
      if (candidates.length === 0) return;
      const mergeGit = yield* requireDependencies(() => {
        if (!taskMergeGit)
          throw new HostDependencyError({
            dependency: "task dependency",
            message: "Task merge Git reads are required for repo_pull_request_sync.",
          });
        return taskMergeGit;
      });
      const { taskWorktrees, branchTips } = yield* mergeGit.readWorkspace({
        workspaceId: pass.workspaceId,
        checkoutPath: pass.repoConfig.repoPath,
        taskIds: candidates.map((task) => task.id),
      });
      const candidatesById = new Map(candidates.map((task) => [task.id, task]));
      for (const { taskId, worktreePath } of taskWorktrees) {
        const task = candidatesById.get(taskId);
        // A detached worktree has no branch tip.
        const tip = branchTips.find(
          ({ ref, worktreePath: checkout }) =>
            checkout === worktreePath && ref.startsWith(LOCAL_BRANCH_REF_PREFIX),
        );
        if (!task || !tip) continue;
        const match = yield* findBranchPullRequest(
          pass,
          localBranchName(tip.ref),
          task.targetBranch,
        );
        if (!match) continue;
        yield* taskStore.setPullRequest({
          workspaceId: pass.workspaceId,
          taskId,
          pullRequest: match.record,
        });
        onLinked(taskId);
      }
    });
};
