import type { TaskApprovalContext } from "@openducktor/contracts";
import { Effect } from "effect";
import { normalizeApprovalTargetBranch, publishTargetFromTargetBranch } from "../../../domain/task";
import { requireApprovalContextDependencies } from "../support/approval-context-dependencies";
import { requireDependencies } from "../support/required-task-dependencies";
import { loadDefaultMergeMethod } from "../support/task-workflow-helpers";
import { requireApprovalAvailable } from "../support/task-workflow-events";
import { findMergedCloseTarget } from "../support/task-worktree-cleanup";
import { loadLiveApprovalPreparation } from "../support/approval-readiness";
import { requireShared } from "../../workspaces/shared-repo-settings-reads";
import { targetBranchSettings } from "../../workspaces/shared-setting-needs";
import type { CreateTaskServiceInput, TaskService } from "../task-service";
import { requireCheckout } from "../../../domain/workspace-checkout";

export const createTaskApprovalContextUseCase = ({
  taskWorkflows,
  gitPort,
  taskGit,
  taskCleanup,
  taskStore,
  filesystem,
  settingsConfig,
  taskWorktreeService,
  workspaceSettingsService,
}: CreateTaskServiceInput): Pick<TaskService, "getApprovalContext"> => ({
  getApprovalContext(input) {
    return Effect.gen(function* () {
      const { taskId } = input;
      const dependencies = {
        ...(yield* requireDependencies(() =>
          requireApprovalContextDependencies({
            gitPort,
            settingsConfig,
            taskWorktreeService,
            workspaceSettingsService,
          }),
        )),
        taskGit,
        taskCleanup,
        filesystem,
      };

      const current = yield* taskStore.getTask(input);
      const workflow = taskWorkflows.forTask(current);
      yield* requireApprovalAvailable(workflow, current);
      const repoSettings = yield* dependencies.workspaceSettingsService.readRepoSettings(input);
      const effectiveRepoPath = (yield* requireCheckout(repoSettings.local)).repoPath;
      const metadata = yield* taskStore.getTaskMetadata(input);
      const defaultMergeMethod = yield* loadDefaultMergeMethod(dependencies.settingsConfig);
      if (metadata.directMerge !== undefined) {
        const directMerge = metadata.directMerge;
        const targetBranch = normalizeApprovalTargetBranch(directMerge.targetBranch);
        const { cleanupTarget } = yield* findMergedCloseTarget(
          dependencies,
          taskStore,
          {
            workspaceId: input.workspaceId,
            repoPath: effectiveRepoPath,
            taskId,
            sourceBranch: directMerge.sourceBranch,
          },
          repoSettings.local,
        );
        const workingDirectory =
          cleanupTarget && (yield* filesystem.exists(cleanupTarget)) ? cleanupTarget : undefined;

        const approvalContext: TaskApprovalContext = {
          taskId,
          taskStatus: current.status,
          sourceBranch: directMerge.sourceBranch,
          targetBranch,
          publishTarget: publishTargetFromTargetBranch(targetBranch),
          defaultMergeMethod,
          hasUncommittedChanges: false,
          uncommittedFileCount: 0,
          directMerge,
        };
        if (directMerge.targetBranch.remote) {
          const branch = directMerge.targetBranch.branch.replace(/^refs\/heads\//, "");
          const target = yield* dependencies.gitPort.readPublicationTarget({
            repoPath: effectiveRepoPath,
            sourceRef: `refs/heads/${branch}`,
            remote: directMerge.targetBranch.remote,
            targetRef: `refs/heads/${branch}`,
          });
          approvalContext.publicationPreview = {
            sourceOid: target.sourceOid,
            remote: target.remote,
            targetRef: target.targetRef,
            destinations: target.endpoints.map(({ identity, label }) => ({ identity, label })),
          };
        }
        if (workingDirectory !== undefined) {
          approvalContext.workingDirectory = workingDirectory;
        }
        if (metadata.pullRequest !== undefined) {
          approvalContext.pullRequest = metadata.pullRequest;
        }
        return { outcome: "ready", approvalContext };
      }

      const taskWorktree = yield* dependencies.taskWorktreeService.getTaskWorktree({
        workspaceId: input.workspaceId,
        taskId,
      });
      if (!taskWorktree) {
        return {
          outcome: "missing_worktree",
          taskId,
          taskStatus: current.status,
        };
      }

      const {
        sourceBranch,
        targetBranch,
        publishTarget,
        hasUncommittedChanges,
        uncommittedFileCount,
        suggestedSquashCommitMessage,
      } = yield* loadLiveApprovalPreparation(
        dependencies,
        current,
        taskWorktree.workingDirectory,
        // A saved task target needs no repository default.
        yield* requireShared(repoSettings, targetBranchSettings([current])),
      );

      const approvalContext: TaskApprovalContext = {
        taskId,
        taskStatus: current.status,
        workingDirectory: taskWorktree.workingDirectory,
        sourceBranch,
        targetBranch,
        publishTarget,
        defaultMergeMethod,
        hasUncommittedChanges,
        uncommittedFileCount,
      };
      if (metadata.pullRequest !== undefined) {
        approvalContext.pullRequest = metadata.pullRequest;
      }
      if (suggestedSquashCommitMessage !== undefined) {
        approvalContext.suggestedSquashCommitMessage = suggestedSquashCommitMessage;
      }
      return { outcome: "ready", approvalContext };
    });
  },
});
