import { Effect } from "effect";
import { checkoutBranch } from "../../../domain/task/task-branch-policy";
import { HostDependencyError } from "../../../effect/host-errors";
import type { WorkspacePullRequestPass } from "../../pull-requests/workspace-pull-request-pass";
import { requireShared } from "../../workspaces/shared-repo-settings-reads";
import { DEFAULT_TARGET_SETTINGS } from "../../workspaces/shared-setting-needs";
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
      if (taskWorktrees.length === 0) return;
      // Only a task without its own target reads the default. A task whose target is unknown is
      // not checked, as in merge detection.
      const defaultTarget = yield* Effect.cached(
        requireShared(pass.repoSettings, DEFAULT_TARGET_SETTINGS).pipe(
          Effect.map(({ defaultTargetBranch }) => defaultTargetBranch),
          Effect.orElseSucceed(() => null),
        ),
      );
      const candidatesById = new Map(candidates.map((task) => [task.id, task]));
      for (const { taskId, worktreePath } of taskWorktrees) {
        const task = candidatesById.get(taskId);
        // A detached worktree has no branch tip.
        const branchRef = branchTips.find(
          (tip) => tip.worktreePath === worktreePath && tip.ref.startsWith("refs/heads/"),
        )?.ref;
        if (!task || !branchRef) continue;
        const branch = branchRef.slice("refs/heads/".length);
        const target = task.targetBranch ?? (yield* defaultTarget);
        if (!target || checkoutBranch(target) === branch) continue;
        const match = (yield* pass.openPullRequests).forBranch(branch);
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
