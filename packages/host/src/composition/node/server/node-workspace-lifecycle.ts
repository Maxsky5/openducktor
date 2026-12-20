import { Effect } from "effect";
import type { TaskBranchClaimsPort } from "../../../ports/task-branch-claims-port";
import type { WorkspaceCheckoutsPort } from "../../../ports/workspace-checkouts-port";
import type { AgentSessionLiveControlPort } from "../../../application/agent-sessions/agent-session-live-state-service";
import type { TaskSessionLifecycleCoordinator } from "../../../application/tasks/worktrees/task-session-lifecycle-coordinator";
import type { TerminalService } from "../../../application/terminals/terminal-service";
import { createWorkspaceActivityInspector } from "../../../application/workspaces/workspace-activity-inspector";
import type { WorkspaceAdmissionService } from "../../../application/workspaces/workspace-admission-service";
import { createWorkspaceLifecycleService } from "../../../application/workspaces/workspace-lifecycle-service";
import type { WorkspaceSettingsService } from "../../../application/workspaces/workspace-settings-model";
import type { AzureDevOpsConnectionPort } from "../../../ports/azure-devops-connection-port";
import type { FilesystemPort } from "../../../ports/filesystem-port";
import type { GitPort } from "../../../ports/git-port";
import type { SettingsConfigPort } from "../../../ports/settings-config-port";
import type { TaskCleanupPort } from "../../../ports/task-cleanup-port";
import type { NodeGitlabComposition } from "./git-provider-composition";
import type {
  RemoteBrowserTabs,
  RemoteHtmlPreviews,
} from "../../../adapters/runner-link/server-side/remote-browser";
import type { NodeTaskAssetServices } from "./node-task-asset-services";
import { createNodeWorkspaceStorageRemoval } from "./node-workspace-storage-removal";

export const createNodeWorkspaceLifecycle = ({
  runner: { runnerId, taskBranchClaims: branchClaims, checkouts, filesystem },
  onWorkspaceReopened,
  subagents,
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
  worktreeRemoval,
}: {
  /** The embedded runner, with its branch claims, checkouts, and path checks. */
  runner: {
    runnerId: string;
    taskBranchClaims: Pick<TaskBranchClaimsPort, "list">;
    checkouts: Pick<WorkspaceCheckoutsPort, "read" | "forget">;
    filesystem: Pick<FilesystemPort, "canonicalize" | "exists">;
  };
  onWorkspaceReopened: Parameters<typeof createWorkspaceLifecycleService>[0]["onWorkspaceReopened"];
  subagents: Pick<
    import("../../../application/subagents/subagent-coordinator").SubagentCoordinator,
    "hasWork" | "withOwnerCleanup" | "evict"
  >;
  agentSessionLiveStateService: Pick<AgentSessionLiveControlPort, "list" | "releaseSession">;
  terminalService: Pick<TerminalService, "inspectWorkspaceActivity">;
  hasUnresolvedHandoff: (workspaceId: string) => boolean;
  workspaceAdmissionService: WorkspaceAdmissionService;
  git: GitPort;
  settingsConfig: SettingsConfigPort;
  assets: NodeTaskAssetServices;
  azureDevOpsConnection: AzureDevOpsConnectionPort | undefined;
  gitlab: NodeGitlabComposition;
  /** The browser and the HTML previews of the runner, which keep workspace data. */
  browserService: Pick<RemoteBrowserTabs, "removeWorkspace">;
  htmlPreviews: { store: Pick<RemoteHtmlPreviews, "removeWorkspace"> };
  removeWorkspaceMessageQueues: Parameters<
    typeof createNodeWorkspaceStorageRemoval
  >[0]["removeWorkspaceMessageQueues"];
  taskSessionLifecycleCoordinator: TaskSessionLifecycleCoordinator;
  workspaceSettingsService: WorkspaceSettingsService;
  /** The task cleanup of the runner, which removes each task worktree. */
  worktreeRemoval: Pick<TaskCleanupPort, "removeWorktrees" | "readTaskWorktrees">;
}) =>
  createWorkspaceLifecycleService({
    onWorkspaceReopened,
    activity: createWorkspaceActivityInspector({
      subagents,
      runnerId,
      agentSessionLiveStateService,
      terminalService,
    }),
    hasUnresolvedHandoff,
    admission: workspaceAdmissionService,
    gitPort: git,
    filesystem,
    settingsConfig,
    storage: createNodeWorkspaceStorageRemoval({
      taskAssets: assets,
      azureDevOpsConnection,
      gitlabConnection: gitlab.connection,
      browserService,
      sessionHtmlPreviewStore: htmlPreviews.store,
      removeWorkspaceMessageQueues: (workspaceId) =>
        removeWorkspaceMessageQueues(workspaceId).pipe(
          Effect.tap(() => Effect.sync(() => subagents.evict({ workspaceId }))),
        ),
    }),
    taskSessionLifecycleCoordinator,
    taskStore: assets.taskStore,
    branchClaims,
    runnerId,
    checkouts,
    taskOwnership: assets.taskOwnership,
    workspaceSettingsService,
    worktreeRemoval,
  });
