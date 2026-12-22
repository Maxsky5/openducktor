import { Effect } from "effect";
import {
  errorMessage,
  HostDependencyError,
  type HostDependencyErrorAggregate,
} from "../../../effect/host-errors";
import type { GitPort } from "../../../ports/git-port";
import type { TaskGitPort } from "../../../ports/task-git-port";
import type { RuntimeRegistryCallsPort } from "../../../ports/runtime-registry-port";
import type { SettingsConfigPort } from "../../../ports/settings-config-port";
import type { TaskStorePort } from "../../../ports/task-repository-ports";
import type { WorktreeFilePort } from "../../../ports/worktree-file-port";
import type { GitProviderResolver } from "../../git/git-provider-resolver";
import type { RuntimeDefinitionsService } from "../../runtimes/runtime-definitions-service";
import type { WorkspaceSettingsService } from "../../workspaces/workspace-settings-service";
import type { TaskMergeGitPort } from "../../../ports/task-merge-git-port";
import type { TaskTerminalCleanupPort } from "../task-service";
import type { TaskWorktreeService } from "../worktrees/task-worktree-service";

const missingTaskDependency = (message: string): HostDependencyError =>
  new HostDependencyError({
    dependency: "task dependency",
    message,
  });
export const requireDependencies = <A>(
  resolve: () => A,
): Effect.Effect<A, HostDependencyErrorAggregate> =>
  Effect.try({
    try: resolve,
    catch: (cause) =>
      cause instanceof HostDependencyError
        ? cause
        : new HostDependencyError({
            dependency: "task dependency",
            message: errorMessage(cause),
            cause,
          }),
  });
export const requireAgentSessionDependencies = (
  taskStore: TaskStorePort,
  settingsConfig: SettingsConfigPort | undefined,
  workspaceSettingsService: WorkspaceSettingsService | undefined,
) => {
  if (!settingsConfig) {
    throw missingTaskDependency("Settings config port is required for agent_session_upsert.");
  }
  if (!workspaceSettingsService) {
    throw missingTaskDependency("Workspace settings service is required for agent_session_upsert.");
  }
  return {
    upsertAgentSession: taskStore.upsertAgentSession.bind(taskStore),
    settingsConfig,
    workspaceSettingsService,
  } satisfies {
    upsertAgentSession: TaskStorePort["upsertAgentSession"];
    settingsConfig: SettingsConfigPort;
    workspaceSettingsService: WorkspaceSettingsService;
  };
};
export const requireBuildStartDependencies = (
  gitPort: GitPort | undefined,
  runtimeDefinitionsService: RuntimeDefinitionsService | undefined,
  runtimeRegistry: RuntimeRegistryCallsPort | undefined,
  settingsConfig: SettingsConfigPort | undefined,
  workspaceSettingsService: WorkspaceSettingsService | undefined,
) => {
  if (!gitPort) {
    throw missingTaskDependency("Git port is required for build_start.");
  }
  if (!runtimeDefinitionsService) {
    throw missingTaskDependency("Runtime definitions service is required for build_start.");
  }
  if (!runtimeRegistry) {
    throw missingTaskDependency("Runtime registry port is required for build_start.");
  }
  if (!settingsConfig) {
    throw missingTaskDependency("Settings config port is required for build_start.");
  }
  if (!workspaceSettingsService) {
    throw missingTaskDependency("Workspace settings service is required for build_start.");
  }
  return {
    gitPort,
    runtimeDefinitionsService,
    runtimeRegistry,
    settingsConfig,
    workspaceSettingsService,
  } satisfies {
    gitPort: GitPort;
    runtimeDefinitionsService: RuntimeDefinitionsService;
    runtimeRegistry: RuntimeRegistryCallsPort;
    settingsConfig: SettingsConfigPort;
    workspaceSettingsService: WorkspaceSettingsService;
  };
};
type MergedTaskCleanupDependencies = {
  gitPort: GitPort;
  settingsConfig: SettingsConfigPort;
  taskWorktreeService: TaskWorktreeService;
  terminalService: TaskTerminalCleanupPort;
  workspaceSettingsService: WorkspaceSettingsService;
  worktreeFiles?: WorktreeFilePort;
};
type MergedTaskCleanupDependencyInput = {
  [Key in keyof MergedTaskCleanupDependencies]: MergedTaskCleanupDependencies[Key] | undefined;
};
export const requireMergedTaskCleanupDependencies = (
  {
    gitPort,
    settingsConfig,
    taskWorktreeService,
    terminalService,
    workspaceSettingsService,
    worktreeFiles,
  }: MergedTaskCleanupDependencyInput,
  operation: "repo_pull_request_sync" | "task_direct_merge_complete",
): MergedTaskCleanupDependencies => {
  if (!gitPort) {
    throw missingTaskDependency(`Git port is required for ${operation}.`);
  }
  if (!settingsConfig) {
    throw missingTaskDependency(`Settings config port is required for ${operation}.`);
  }
  if (!taskWorktreeService) {
    throw missingTaskDependency(`Task worktree service is required for ${operation}.`);
  }
  if (!terminalService) {
    throw missingTaskDependency(`Terminal service is required for ${operation}.`);
  }
  if (!workspaceSettingsService) {
    throw missingTaskDependency(`Workspace settings service is required for ${operation}.`);
  }
  const dependencies: MergedTaskCleanupDependencies = {
    gitPort,
    settingsConfig,
    taskWorktreeService,
    terminalService,
    workspaceSettingsService,
  };
  if (worktreeFiles) {
    dependencies.worktreeFiles = worktreeFiles;
  }
  return dependencies;
};
export const requireDirectMergeDependencies = ({
  gitPort,
  settingsConfig,
  taskWorktreeService,
  terminalService,
  worktreeFiles,
  workspaceSettingsService,
}: {
  gitPort: GitPort | undefined;
  settingsConfig: SettingsConfigPort | undefined;
  taskWorktreeService: TaskWorktreeService | undefined;
  terminalService: TaskTerminalCleanupPort | undefined;
  worktreeFiles: WorktreeFilePort | undefined;
  workspaceSettingsService: WorkspaceSettingsService | undefined;
}): MergedTaskCleanupDependencies & { workspaceSettingsService: WorkspaceSettingsService } => {
  if (!settingsConfig) {
    throw missingTaskDependency("Settings config port is required for task_direct_merge.");
  }
  if (!gitPort) {
    throw missingTaskDependency("Git port is required for task_direct_merge.");
  }
  if (!taskWorktreeService) {
    throw missingTaskDependency("Task worktree service is required for task_direct_merge.");
  }
  if (!terminalService) {
    throw missingTaskDependency("Terminal service is required for task_direct_merge.");
  }
  if (!worktreeFiles) {
    throw missingTaskDependency("Worktree file port is required for task_direct_merge.");
  }
  if (!workspaceSettingsService) {
    throw missingTaskDependency("Workspace settings service is required for task_direct_merge.");
  }
  return {
    gitPort,
    settingsConfig,
    taskWorktreeService,
    terminalService,
    worktreeFiles,
    workspaceSettingsService,
  };
};
export const requireLinkMergedPullRequestDependencies = ({
  gitPort,
  settingsConfig,
  taskWorktreeService,
  terminalService,
  worktreeFiles,
  workspaceSettingsService,
}: {
  gitPort: GitPort | undefined;
  settingsConfig: SettingsConfigPort | undefined;
  taskWorktreeService: TaskWorktreeService | undefined;
  terminalService: TaskTerminalCleanupPort | undefined;
  worktreeFiles: WorktreeFilePort | undefined;
  workspaceSettingsService: WorkspaceSettingsService | undefined;
}): MergedTaskCleanupDependencies & { workspaceSettingsService: WorkspaceSettingsService } => {
  if (!gitPort) {
    throw missingTaskDependency("Git port is required for task_pull_request_link_merged.");
  }
  if (!settingsConfig) {
    throw missingTaskDependency(
      "Settings config port is required for task_pull_request_link_merged.",
    );
  }
  if (!taskWorktreeService) {
    throw missingTaskDependency(
      "Task worktree service is required for task_pull_request_link_merged.",
    );
  }
  if (!terminalService) {
    throw missingTaskDependency("Terminal service is required for task_pull_request_link_merged.");
  }
  if (!workspaceSettingsService) {
    throw missingTaskDependency(
      "Workspace settings service is required for task_pull_request_link_merged.",
    );
  }
  const dependencies: MergedTaskCleanupDependencies & {
    workspaceSettingsService: WorkspaceSettingsService;
  } = {
    gitPort,
    settingsConfig,
    taskWorktreeService,
    terminalService,
    workspaceSettingsService,
  };
  if (worktreeFiles) {
    dependencies.worktreeFiles = worktreeFiles;
  }
  return dependencies;
};
export const requirePullRequestDetectionDependencies = ({
  gitPort,
  gitProviderResolver,
  taskWorktreeService,
  workspaceSettingsService,
}: {
  gitPort: GitPort | undefined;
  gitProviderResolver: GitProviderResolver | undefined;
  taskWorktreeService: TaskWorktreeService | undefined;
  workspaceSettingsService: WorkspaceSettingsService | undefined;
}) => {
  if (!gitProviderResolver) {
    throw missingTaskDependency("Git provider resolver is required for task_pull_request_detect.");
  }
  if (!gitPort) {
    throw missingTaskDependency("Git port is required for task_pull_request_detect.");
  }
  if (!taskWorktreeService) {
    throw missingTaskDependency("Task worktree service is required for task_pull_request_detect.");
  }
  if (!workspaceSettingsService) {
    throw missingTaskDependency(
      "Workspace settings service is required for task_pull_request_detect.",
    );
  }
  return {
    gitPort,
    gitProviderResolver,
    taskWorktreeService,
    workspaceSettingsService,
  };
};
export const requirePullRequestLinkDependencies = ({
  gitProviderResolver,
  workspaceSettingsService,
}: {
  gitProviderResolver: GitProviderResolver | undefined;
  workspaceSettingsService: WorkspaceSettingsService | undefined;
}) => {
  if (!gitProviderResolver) {
    throw missingTaskDependency("Git provider resolver is required for task_pull_request_link.");
  }
  if (!workspaceSettingsService) {
    throw missingTaskDependency(
      "Workspace settings service is required for task_pull_request_link.",
    );
  }
  return {
    gitProviderResolver,
    workspaceSettingsService,
  };
};
export const requirePullRequestUpsertDependencies = ({
  gitPort,
  taskGit,
  gitProviderResolver,
  settingsConfig,
  taskWorktreeService,
  workspaceSettingsService,
}: {
  gitPort: GitPort | undefined;
  taskGit: TaskGitPort;
  gitProviderResolver: GitProviderResolver | undefined;
  settingsConfig: SettingsConfigPort | undefined;
  taskWorktreeService: TaskWorktreeService | undefined;
  workspaceSettingsService: WorkspaceSettingsService | undefined;
}) => {
  if (!settingsConfig) {
    throw missingTaskDependency("Settings config port is required for task_pull_request_upsert.");
  }
  if (!gitProviderResolver) {
    throw missingTaskDependency("Git provider resolver is required for task_pull_request_upsert.");
  }
  if (!gitPort) {
    throw missingTaskDependency("Git port is required for task_pull_request_upsert.");
  }
  if (!taskWorktreeService) {
    throw missingTaskDependency("Task worktree service is required for task_pull_request_upsert.");
  }
  if (!workspaceSettingsService) {
    throw missingTaskDependency(
      "Workspace settings service is required for task_pull_request_upsert.",
    );
  }
  return {
    gitPort,
    taskGit,
    gitProviderResolver,
    settingsConfig,
    taskWorktreeService,
    workspaceSettingsService,
  };
};

export const requirePullRequestSyncDependencies = ({
  gitProviderResolver,
  workspaceSettingsService,
}: {
  gitProviderResolver: GitProviderResolver | undefined;
  workspaceSettingsService: WorkspaceSettingsService | undefined;
}) => {
  if (!gitProviderResolver) {
    throw missingTaskDependency("Git provider resolver is required for repo_pull_request_sync.");
  }
  if (!workspaceSettingsService) {
    throw missingTaskDependency(
      "Workspace settings service is required for repo_pull_request_sync.",
    );
  }
  return { gitProviderResolver, workspaceSettingsService };
};

export const requireTaskMergeGit = (
  taskMergeGit: Pick<TaskMergeGitPort, "readWorkspace"> | undefined,
) => {
  if (!taskMergeGit) {
    throw missingTaskDependency("Task merge Git reads are required for repo_pull_request_sync.");
  }
  return taskMergeGit;
};

export const requireTaskStopImpactDependencies = (
  gitPort: GitPort | undefined,
  settingsConfig: SettingsConfigPort | undefined,
  workspaceSettingsService: WorkspaceSettingsService | undefined,
) => {
  if (!gitPort) {
    throw new HostDependencyError({
      dependency: "gitPort",
      operation: "task_stop_impact_get",
      message: "Git port is required for task stop impact previews.",
    });
  }
  if (!settingsConfig) {
    throw new HostDependencyError({
      dependency: "settingsConfig",
      operation: "task_stop_impact_get",
      message: "Settings config port is required for task stop impact previews.",
    });
  }
  if (!workspaceSettingsService) {
    throw new HostDependencyError({
      dependency: "workspaceSettingsService",
      operation: "task_stop_impact_get",
      message: "Workspace settings service is required for task stop impact previews.",
    });
  }
  return { gitPort, settingsConfig, workspaceSettingsService };
};
