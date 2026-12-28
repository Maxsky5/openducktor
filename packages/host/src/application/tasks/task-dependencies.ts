import type { TaskPlacementCoordinator } from "./worktrees/task-placement";
import type { TaskRunnerAccess } from "./sync/task-sync-targets";
import { type RunnerIdSource } from "../../ports/runner-registry-port";
import type { Effect } from "effect";
import type { HostError } from "../../effect/host-errors";
import type { GitPort } from "../../ports/git-port";
import type { TaskCleanupPort } from "../../ports/task-cleanup-port";
import type { TaskGitPort } from "../../ports/task-git-port";
import type { CheckoutReadPort } from "../../ports/checkout-read-port";
import type { WorktreeStartPort } from "../../ports/worktree-start-port";
import type { RuntimeRegistryCallsPort } from "../../ports/runtime-registry-port";
import type { FilesystemPort } from "../../ports/filesystem-port";
import type { SettingsConfigPort } from "../../ports/settings-config-port";
import type { TaskBranchClaimsPort } from "../../ports/task-branch-claims-port";
import type { TaskActivityGuardPort } from "../../ports/task-activity-guard-port";
import type { TaskStorePort } from "../../ports/task-repository-ports";
import type { TaskMergeGitPort } from "../../ports/task-merge-git-port";
import type { TaskWorkflowResolver, WorkspaceWorkflowPort } from "../../ports/task-workflow-port";
import type { TaskWorktreeOwnerReader } from "../../ports/task-worktree-owner-port";
import type { WorktreeFilePort } from "../../ports/worktree-file-port";
import type { BrowserOwnerCleanupPort } from "../browser/browser-owner-cleanup";
import type { GitProviderResolver } from "../git/git-provider-resolver";
import type { RuntimeDefinitionsService } from "../runtimes/runtime-definitions-service";
import type { TerminalService } from "../terminals/terminal-service";
import type { WorkspaceSettingsService } from "../workspaces/workspace-settings-service";
import type { createTaskCompletionState, TaskCompletionProgress } from "./task-completion-state";
import type { TaskSessionLifecycleCoordinator } from "./worktrees/task-session-lifecycle-coordinator";
import type { TaskWorktreeService } from "./worktrees/task-worktree-service";

/** The dependencies of the task service. Optional ports fail only the commands that need them. */
export type TaskTerminalCleanupPort = Pick<TerminalService, "acquireTaskCleanup">;
export type CreateTaskServiceInput = TaskRunnerAccess & {
  /** Publishes the completion progress of a task. The publisher adds the task runner. */
  publishCompletion?:
    | ((observation: TaskCompletionProgress) => Effect.Effect<void, HostError>)
    | undefined;
  terminalService?: TaskTerminalCleanupPort;
  browserTabs?: BrowserOwnerCleanupPort;
  gitPort?: GitPort;
  /** The coarse Git steps of approval, merge, and publication, which run on the runner. */
  taskGit: TaskGitPort;
  /** The coarse checkout reads of the runner, such as the ownership scope of a session. */
  checkoutReads: CheckoutReadPort;
  /** The coarse steps of a new task worktree, which run on the runner. */
  worktreeStart: WorktreeStartPort;
  /**
   * The Git and path steps of task cleanup, which run on the runner of the checkout. The server
   * passes the remote cleanup of its runner.
   */
  taskCleanup: TaskCleanupPort;
  gitProviderResolver?: GitProviderResolver;
  taskStore: TaskStorePort;
  /** The branch claims of the selected runner. Commands that create or delete task branches need it. */
  taskBranchClaims: TaskBranchClaimsPort;
  /** The selected runner. A task gets it with its first worktree or session. */
  runnerId: RunnerIdSource;
  reconcileForReset: TaskPlacementCoordinator["reconcileForReset"];
  taskWorkflows: TaskWorkflowResolver;
  /** The workflow choices of a workspace. Task creation needs it. */
  workspaceWorkflows?: WorkspaceWorkflowPort;
  taskActivityGuard?: TaskActivityGuardPort;
  /** The path checks of the server: they read the disk of the runner. */
  filesystem: Pick<FilesystemPort, "canonicalize" | "exists">;
  settingsConfig?: SettingsConfigPort;
  taskWorktreeService?: TaskWorktreeService;
  workspaceSettingsService?: WorkspaceSettingsService;
  runtimeDefinitionsService?: RuntimeDefinitionsService;
  runtimeRegistry?: RuntimeRegistryCallsPort;
  worktreeFiles?: WorktreeFilePort;
  worktreeOwners?: TaskWorktreeOwnerReader;
  /** The task worktree branches of a workspace. The pull request sync links tasks with them. */
  taskMergeGit?: Pick<TaskMergeGitPort, "readWorkspace">;
  /** The task lifecycle locks of the server, with the worktree gates of the runner. */
  taskSessionLifecycleCoordinator: TaskSessionLifecycleCoordinator;
};
export type TaskServiceUseCaseInput = CreateTaskServiceInput & {
  completionState: ReturnType<typeof createTaskCompletionState>;
};
