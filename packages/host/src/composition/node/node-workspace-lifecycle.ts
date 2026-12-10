import type { AgentSessionLiveStateService } from "../../application/agent-sessions/agent-session-live-state-service";
import type { TaskSessionLifecycleCoordinator } from "../../application/tasks/worktrees/task-session-lifecycle-coordinator";
import type { TerminalService } from "../../application/terminals/terminal-service";
import { createWorkspaceActivityInspector } from "../../application/workspaces/workspace-activity-inspector";
import type { WorkspaceAdmissionService } from "../../application/workspaces/workspace-admission-service";
import { createWorkspaceLifecycleService } from "../../application/workspaces/workspace-lifecycle-service";
import type { WorkspaceSettingsService } from "../../application/workspaces/workspace-settings-model";
import type { AzureDevOpsConnectionPort } from "../../ports/azure-devops-connection-port";
import type { GitPort } from "../../ports/git-port";
import type { SettingsConfigPort } from "../../ports/settings-config-port";
import type { WorktreeFilePort } from "../../ports/worktree-file-port";
import type { NodeGitlabComposition } from "./git-provider-composition";
import type { createNodeBrowser } from "./node-browser-composition";
import type { createNodeHtmlPreviewServices } from "./node-html-preview-services";
import type { NodeTaskAssetServices } from "./node-task-asset-services";
import { createNodeWorkspaceStorageRemoval } from "./node-workspace-storage-removal";

export const createNodeWorkspaceLifecycle = ({
  onWorkspaceReopened,
  agentSessionLiveStateService,
  terminalService,
  hasUnresolvedHandoff,
  workspaceAdmissionService,
  git,
  settingsConfig,
  assets,
  azureDevOpsConnection,
  gitlab,
  browserService,
  htmlPreviews,
  removeWorkspaceMessageQueues,
  taskSessionLifecycleCoordinator,
  workspaceSettingsService,
  worktreeFiles,
}: {
  onWorkspaceReopened: Parameters<typeof createWorkspaceLifecycleService>[0]["onWorkspaceReopened"];
  agentSessionLiveStateService: AgentSessionLiveStateService;
  terminalService: TerminalService;
  hasUnresolvedHandoff: (workspaceId: string) => boolean;
  workspaceAdmissionService: WorkspaceAdmissionService;
  git: GitPort;
  settingsConfig: SettingsConfigPort;
  assets: NodeTaskAssetServices;
  azureDevOpsConnection: AzureDevOpsConnectionPort | undefined;
  gitlab: NodeGitlabComposition;
  browserService: ReturnType<typeof createNodeBrowser>["browserService"];
  htmlPreviews: ReturnType<typeof createNodeHtmlPreviewServices>;
  removeWorkspaceMessageQueues: Parameters<
    typeof createNodeWorkspaceStorageRemoval
  >[0]["removeWorkspaceMessageQueues"];
  taskSessionLifecycleCoordinator: TaskSessionLifecycleCoordinator;
  workspaceSettingsService: WorkspaceSettingsService;
  worktreeFiles: WorktreeFilePort;
}) =>
  createWorkspaceLifecycleService({
    onWorkspaceReopened,
    activity: createWorkspaceActivityInspector({ agentSessionLiveStateService, terminalService }),
    hasUnresolvedHandoff,
    admission: workspaceAdmissionService,
    gitPort: git,
    settingsConfig,
    storage: createNodeWorkspaceStorageRemoval({
      taskAssets: assets,
      azureDevOpsConnection,
      gitlabConnection: gitlab.connection,
      browserService,
      sessionHtmlPreviewStore: htmlPreviews.store,
      removeWorkspaceMessageQueues,
    }),
    taskSessionLifecycleCoordinator,
    taskStore: assets.taskStore,
    taskOwnership: assets.taskOwnership,
    workspaceSettingsService,
    worktreeFiles,
  });
