import type { createWorkflowReadCommandHandlers } from "../commands/workflow-read-command-handlers";
import type { createSharedRepoFilesCommandHandlers } from "../commands/shared-repo-files-command-handlers";
import type { createWorkflowLibraryCommandHandlers } from "../commands/workflow-library-command-handlers";
import type { createWorkspaceSessionLaunchCommandHandlers } from "../commands/workspace-session-launch-command-handlers";
import type { createNotificationCommandHandlers } from "../commands/notification-command-handlers";
import type { createAutopilotCommandHandlers } from "../commands/autopilot-command-handlers";
import type { createRoutineCommandHandlers } from "../commands/routine-command-handlers";
import type { createKeyboardShortcutCommandHandlers } from "../commands/keyboard-shortcut-command-handlers";
import type { createBrowserCommandHandlers } from "../commands/browser-command-handlers";
import type { createWorkspaceSessionImportCommandHandlers } from "../commands/workspace-session-import-command-handlers";
import type { createCloneRepositoryCommandHandlers } from "../commands/clone-repository-command-handlers";
import type { createWorkspaceProviderSetupCommandHandlers } from "../commands/workspace-provider-setup-command-handlers";
import type { createGeneratedImageCommandHandlers } from "../commands/generated-image-command-handlers";
import type { Effect } from "effect";
import type {
  createWorkflowLaunchCommandHandlers,
  createAgentSessionLiveCommandHandlers,
  createAgentSessionLiveReadCommandHandlers,
  createSessionAutomationCommandHandlers,
  createSessionSnoozeCommandHandlers,
} from "../commands/agent-session-live-command-handlers";
import type {
  createAgentRuntimePreviewModelsCommandHandlers,
  createAgentRuntimeQueryCommandHandlers,
  createAgentRuntimeToolCommandHandlers,
} from "../commands/agent-runtime-query-command-handlers";
import type { createAgentAssetCommandHandlers } from "../commands/agent-asset-command-handlers";
import type { createFilesystemCommandHandlers } from "../commands/filesystem-command-handlers";
import type {
  createGitCommandHandlers,
  createGitWorktreeCreationCommandHandlers,
} from "../commands/git-command-handlers";
import type { createGitProviderCommandHandlers } from "../commands/git-provider-command-handlers";
import type { createIssueImportCommandHandlers } from "../commands/issue-import-command-handlers";
import type { createAzureDevOpsConnectionCommandHandlers } from "../commands/azure-devops-connection-command-handlers";
import type { createAzureAreaPathsCommandHandlers } from "../commands/azure-area-paths-command-handlers";
import type { createGitlabConnectionCommandHandlers } from "../commands/gitlab-connection-command-handlers";
import type { createLocalAttachmentCommandHandlers } from "../commands/local-attachment-command-handlers";
import type { createOpenInToolsCommandHandlers } from "../commands/open-in-tools-command-handlers";
import type { createPullRequestReviewCommandHandlers } from "../commands/pull-request-review-command-handlers";
import type { createPullRequestSearchCommandHandlers } from "../commands/pull-request-search-command-handlers";
import type { createRuntimeDefinitionsCommandHandlers } from "../commands/runtime-definitions-command-handlers";
import type { createRuntimeExecutableCommandHandlers } from "../commands/runtime-executable-command-handlers";
import type {
  createRuntimeCommandHandlers,
  createRuntimeLifecycleCommandHandlers,
} from "../commands/runtime-command-handlers";
import type { createSessionHtmlPreviewCommandHandlers } from "../commands/session-html-preview-command-handlers";
import type { createSessionDirectoryCommandHandlers } from "../commands/session-directory-command-handlers";
import type { createSystemDiagnosticsCommandHandlers } from "../commands/system-diagnostics-command-handlers";
import type { createSystemPlatformCommandHandlers } from "../commands/system-platform-command-handlers";
import type { createTaskStoreCheckCommandHandlers } from "../commands/task-store-check-command-handlers";
import type { createTaskAssetCommandHandlers } from "../commands/task-asset-command-handlers";
import type { createTaskCommandHandlers } from "../commands/task-command-handlers";
import type { createBranchAutoUpdateCommandHandlers } from "../commands/branch-auto-update-command-handlers";
import type { createTaskMergeStatusCommandHandlers } from "../commands/task-merge-status-command-handlers";
import type { createRepoActionCommandHandlers } from "../commands/repo-action-command-handlers";
import type { createTaskWorktreeCommandHandlers } from "../commands/task-worktree-command-handlers";
import type { createTerminalCommandHandlers } from "../commands/terminal-command-handlers";
import type { createWorkspaceFilesCommandHandlers } from "../commands/workspace-files-command-handlers";
import type { createWorkspaceLifecycleCommandHandlers } from "../commands/workspace-lifecycle-command-handlers";
import type { createModelSettingsCommandHandlers } from "../commands/model-settings-command-handlers";
import type { createWorkspaceSettingsCommandHandlers } from "../commands/workspace-settings-command-handlers";
import type { createWorkspaceSessionDraftCommandHandlers } from "../commands/workspace-session-draft-command-handlers";
import type { createWorkspaceSessionCommandHandlers } from "../commands/workspace-session-command-handlers";
import type { createMachineResourcesCommandHandlers } from "../commands/machine-resources-command-handlers";
import type { createWorkspaceProcessCommandHandlers } from "../commands/workspace-process-command-handlers";
import type { createUsageCommandHandlers } from "../commands/usage-command-handlers";
import type { createRunnerCommandHandlers } from "../commands/runner-command-handlers";
import type { HostCommandName } from "../commands/host-command-registry";

type AllHostCommandHandlers = {
  usage_sources_list: import("../../application/usage/usage-report-service").UsageReportService["listSources"];
  workspace_stage_local_attachment: ReturnType<
    typeof import("../runner-link/server/runner-resources").createRunnerResources
  >["stage"];
} & ReturnType<typeof createWorkflowReadCommandHandlers> &
  ReturnType<typeof createWorkflowLibraryCommandHandlers> &
  ReturnType<typeof createWorkspaceSessionLaunchCommandHandlers> &
  ReturnType<typeof createNotificationCommandHandlers> &
  ReturnType<typeof createAutopilotCommandHandlers> &
  ReturnType<typeof createRoutineCommandHandlers> &
  ReturnType<typeof createKeyboardShortcutCommandHandlers> &
  ReturnType<typeof createBrowserCommandHandlers> &
  ReturnType<typeof createGeneratedImageCommandHandlers> &
  ReturnType<typeof createWorkspaceProviderSetupCommandHandlers> &
  ReturnType<typeof createCloneRepositoryCommandHandlers> &
  ReturnType<typeof createAgentSessionLiveCommandHandlers> &
  ReturnType<typeof createAgentSessionLiveReadCommandHandlers> &
  ReturnType<typeof createWorkflowLaunchCommandHandlers> &
  ReturnType<typeof createSessionAutomationCommandHandlers> &
  ReturnType<typeof createSessionSnoozeCommandHandlers> &
  ReturnType<typeof createAgentRuntimeQueryCommandHandlers> &
  ReturnType<typeof createAgentRuntimeToolCommandHandlers> &
  ReturnType<typeof createAgentRuntimePreviewModelsCommandHandlers> &
  ReturnType<typeof createAgentAssetCommandHandlers> &
  ReturnType<typeof createWorkspaceSessionImportCommandHandlers> &
  ReturnType<typeof createWorkspaceSessionCommandHandlers> &
  ReturnType<typeof createWorkspaceSessionDraftCommandHandlers> &
  ReturnType<typeof createFilesystemCommandHandlers> &
  ReturnType<typeof createGitCommandHandlers> &
  ReturnType<typeof createGitWorktreeCreationCommandHandlers> &
  ReturnType<typeof createGitProviderCommandHandlers> &
  ReturnType<typeof createIssueImportCommandHandlers> &
  ReturnType<typeof createAzureAreaPathsCommandHandlers> &
  ReturnType<typeof createAzureDevOpsConnectionCommandHandlers> &
  ReturnType<typeof createGitlabConnectionCommandHandlers> &
  ReturnType<typeof createLocalAttachmentCommandHandlers> &
  ReturnType<typeof createOpenInToolsCommandHandlers> &
  ReturnType<typeof createPullRequestReviewCommandHandlers> &
  ReturnType<typeof createPullRequestSearchCommandHandlers> &
  ReturnType<typeof createRuntimeDefinitionsCommandHandlers> &
  ReturnType<typeof createRuntimeExecutableCommandHandlers> &
  ReturnType<typeof createRuntimeCommandHandlers> &
  ReturnType<typeof createRuntimeLifecycleCommandHandlers> &
  ReturnType<typeof createSessionHtmlPreviewCommandHandlers> &
  ReturnType<typeof createSessionDirectoryCommandHandlers> &
  ReturnType<typeof createSystemDiagnosticsCommandHandlers> &
  ReturnType<typeof createSystemPlatformCommandHandlers> &
  ReturnType<typeof createMachineResourcesCommandHandlers> &
  ReturnType<typeof createTaskStoreCheckCommandHandlers> &
  ReturnType<typeof createTaskAssetCommandHandlers> &
  ReturnType<typeof createTaskCommandHandlers> &
  ReturnType<typeof createTaskMergeStatusCommandHandlers> &
  ReturnType<typeof createBranchAutoUpdateCommandHandlers> &
  ReturnType<typeof createTaskWorktreeCommandHandlers> &
  ReturnType<typeof createTerminalCommandHandlers> &
  ReturnType<typeof createRepoActionCommandHandlers> &
  ReturnType<typeof createWorkspaceFilesCommandHandlers> &
  ReturnType<typeof createWorkspaceLifecycleCommandHandlers> &
  ReturnType<typeof createWorkspaceSettingsCommandHandlers> &
  ReturnType<typeof createModelSettingsCommandHandlers> &
  ReturnType<typeof createSharedRepoFilesCommandHandlers> &
  ReturnType<typeof createWorkspaceProcessCommandHandlers> &
  ReturnType<typeof createUsageCommandHandlers> &
  ReturnType<typeof createRunnerCommandHandlers>;

type CompleteHostCommandHandlers<Handlers> =
  Exclude<keyof Handlers, HostCommandName> extends never
    ? Exclude<HostCommandName, keyof Handlers> extends never
      ? Handlers
      : never
    : never;

type HostCommandHandlerResult<Handler> = Handler extends (
  ...args: never[]
) => Effect.Effect<infer Result, infer _Error, infer _Requirements>
  ? Result
  : never;

type HostCommandHandlers = CompleteHostCommandHandlers<AllHostCommandHandlers>;

export type HostCommandResultMap = {
  [Command in HostCommandName]: HostCommandHandlerResult<HostCommandHandlers[Command]>;
};
