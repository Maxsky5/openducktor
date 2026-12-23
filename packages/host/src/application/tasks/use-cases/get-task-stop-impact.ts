import {
  type AgentSessionRecord,
  type RepoConfig,
  type TaskStopImpact,
  type TaskStopImpactRequest,
} from "@openducktor/contracts";
import type { TaskWorkflow } from "@openducktor/workflows";
import { Effect } from "effect";
import { HostDependencyError } from "../../../effect/host-errors";
import type { GitPort } from "../../../ports/git-port";
import type { SettingsConfigPort } from "../../../ports/settings-config-port";
import type { TaskActivityGuardPort } from "../../../ports/task-activity-guard-port";
import type { TaskCleanupPort } from "../../../ports/task-cleanup-port";
import type { TaskRecord } from "../../../ports/task-repository-ports";
import type { WorkspaceSettingsService } from "../../workspaces/workspace-settings-service";
import {
  implementationResetSessions,
  previewResetRoles,
  sessionsAt,
} from "../support/implementation-reset-targets";
import {
  requireDependencies,
  requireTaskStopImpactDependencies,
} from "../support/required-task-dependencies";
import {
  collectRemovedWorktrees,
  countExistingWorktrees,
  sumLeftoverFiles,
} from "../support/task-removed-worktrees";
import type { CreateTaskServiceInput, TaskService } from "../task-service";
import { canonicalCheckoutPath } from "../support/canonical-checkout-path";

type TaskStopImpactDependencies = {
  gitPort: GitPort;
  taskCleanup: TaskCleanupPort;
  settingsConfig: SettingsConfigPort;
  workspaceSettingsService: WorkspaceSettingsService;
};

type StopImpactTarget = {
  task: TaskRecord;
  taskId: string;
  sessions: AgentSessionRecord[];
  workflow: TaskWorkflow;
};

const countStoppableSessions = (
  dependencies: TaskStopImpactDependencies,
  taskActivityGuard: TaskActivityGuardPort | undefined,
  input: TaskStopImpactRequest,
  repoConfig: Pick<RepoConfig, "workspaceId" | "checkout">,
  targets: StopImpactTarget[],
) =>
  Effect.gen(function* () {
    const tasksWithSessions = targets.filter((target) => target.sessions.length > 0);
    const previewTasks: { taskId: string; sessions: AgentSessionRecord[] }[] = [];
    for (const { taskId, sessions, workflow } of tasksWithSessions) {
      // Each stop path stops every session of the task, also of a role that its version dropped.
      let candidates = sessions;
      if (input.operation === "reset_implementation") {
        const { stoppedSessions } = yield* dependencies.taskCleanup.readResetSessions(
          implementationResetSessions(
            repoConfig.workspaceId,
            taskId,
            yield* previewResetRoles(workflow, taskId, input.eventId),
            sessions,
          ),
        );
        candidates = sessionsAt(sessions, stoppedSessions);
      }
      if (candidates.length === 0) {
        continue;
      }
      previewTasks.push({ taskId, sessions: candidates });
    }
    // Like the stop paths, do not require a guard when no sessions match.
    if (previewTasks.length === 0) {
      return 0;
    }
    if (!taskActivityGuard) {
      return yield* Effect.fail(
        new HostDependencyError({
          dependency: "taskActivityGuard",
          operation: "task_stop_impact_get",
          message:
            "task_stop_impact_get requires runtime session activity checks for tasks with agent sessions.",
          details: { workspaceId: input.workspaceId, taskId: tasksWithSessions[0]?.taskId },
        }),
      );
    }
    const { liveSessionCount } = yield* taskActivityGuard.countLiveSessions({
      workspaceId: input.workspaceId,
      taskSessions: previewTasks,
    });
    return liveSessionCount;
  });

export const createTaskStopImpactUseCase = ({
  gitPort,
  taskStore,
  taskWorkflows,
  taskActivityGuard,
  taskCleanup,
  settingsConfig,
  taskWorktreeService,
  workspaceSettingsService,
}: CreateTaskServiceInput): Pick<TaskService, "getTaskStopImpact"> => ({
  getTaskStopImpact(input: TaskStopImpactRequest) {
    return Effect.gen(function* () {
      const dependencies = {
        ...(yield* requireDependencies(() =>
          requireTaskStopImpactDependencies(gitPort, settingsConfig, workspaceSettingsService),
        )),
        taskCleanup,
      };
      // The preview counts sessions and worktree folders, so it reads no shared setting.
      const repoConfig = yield* dependencies.workspaceSettingsService.getLocalRepoConfig(input);
      const effectiveRepoPath = yield* canonicalCheckoutPath(dependencies.gitPort, repoConfig);
      const targets: StopImpactTarget[] = [];
      for (const taskId of new Set(input.taskIds)) {
        const task = yield* taskStore.getTask({ workspaceId: input.workspaceId, taskId });
        const metadata = yield* taskStore.getTaskMetadata({
          workspaceId: input.workspaceId,
          taskId,
        });
        const workflow = taskWorkflows.forTask(task);
        targets.push({ task, taskId, sessions: metadata.agentSessions, workflow });
      }
      const stoppableSessionCount = yield* countStoppableSessions(
        dependencies,
        taskActivityGuard,
        input,
        repoConfig,
        targets,
      );
      // A close can keep the task folder, so a folder that it cannot remove must not fail this read.
      if (input.operation === "reset_implementation" || input.operation === "close") {
        return { stoppableSessionCount } satisfies TaskStopImpact;
      }
      const removed = yield* collectRemovedWorktrees(
        { ...dependencies, taskWorktreeService },
        input.operation,
        repoConfig,
        effectiveRepoPath,
        targets,
      );
      return {
        stoppableSessionCount,
        removedWorktreeCount: countExistingWorktrees(removed),
        leftoverFileCount: sumLeftoverFiles(removed),
      } satisfies TaskStopImpact;
    });
  },
});
