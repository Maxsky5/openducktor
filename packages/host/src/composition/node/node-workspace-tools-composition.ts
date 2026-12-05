import type { GitPort } from "../../ports/git-port";
import type { SettingsConfigPort } from "../../ports/settings-config-port";
import type { TaskStorePort } from "../../ports/task-repository-ports";
import type { WorktreeFilePort } from "../../ports/worktree-file-port";
import type { LocalAttachmentService } from "../../application/attachments/local-attachment-service";
import type { TaskWorktreeService } from "../../application/tasks/worktrees/task-worktree-service";
import type { WorkspaceAdmissionService } from "../../application/workspaces/workspace-admission-service";
import type { WorkspaceSettingsService } from "../../application/workspaces/workspace-settings-model";
import type { AgentSessionLiveAdapterRegistryPort } from "../../ports/agent-session-live-adapter-port";
import { createWorktreeActionRunner } from "../../application/actions/worktree-action-runner";
import type { HostEventBusPort } from "../../events/host-event-bus";
import type { HostLifecycleLogger } from "../host-lifecycle";
import { createNodeBrowser } from "./node-browser-composition";
import { createNodeHtmlPreviewServices } from "./node-html-preview-services";
import type { NodeHostSharedPorts } from "./node-shared-storage";
import { createNodeTerminalService } from "./node-terminal-composition";
import type { NodeTaskAssetServices } from "./node-task-asset-services";
import type { createNodeWorkspaceSessionPersistence } from "./node-workspace-session-persistence";

export const createNodeWorkspaceToolsComposition = ({
  defaultPorts,
  workspaceAdmissionService,
  taskWorktreeService,
  workspaceSettingsService,
  assets,
  git,
  taskStore,
  workspaceSessions,
  liveSessionAdapterRegistry,
  stagedOwners,
  localAttachmentService,
  eventBus,
  lifecycleLogger,
  workingDirectoryDependencies,
}: {
  defaultPorts: NodeHostSharedPorts;
  workspaceAdmissionService: WorkspaceAdmissionService;
  taskWorktreeService: TaskWorktreeService;
  workspaceSettingsService: WorkspaceSettingsService;
  assets: NodeTaskAssetServices;
  git: GitPort;
  taskStore: TaskStorePort;
  workspaceSessions: ReturnType<typeof createNodeWorkspaceSessionPersistence>;
  liveSessionAdapterRegistry: AgentSessionLiveAdapterRegistryPort;
  stagedOwners: Parameters<typeof createNodeBrowser>[0]["stagedOwners"];
  localAttachmentService: LocalAttachmentService;
  eventBus: HostEventBusPort | undefined;
  lifecycleLogger: HostLifecycleLogger;
  workingDirectoryDependencies: {
    gitPort: GitPort;
    settingsConfig: SettingsConfigPort;
    workspaceSettingsService: WorkspaceSettingsService;
    worktreeFiles?: WorktreeFilePort;
  };
}) => {
  const terminalService = createNodeTerminalService({
    ports: defaultPorts,
    admission: workspaceAdmissionService,
    taskWorktrees: taskWorktreeService,
    settings: workspaceSettingsService,
    sessions: assets.workspaceSessionStore,
  });
  const { browserService, ...callers } = createNodeBrowser({
    engine: defaultPorts.browserEngine,
    automation: defaultPorts.browserAutomation,
    configRoot: defaultPorts.configDir.root,
    settings: workspaceSettingsService,
    git,
    tasks: taskStore,
    workspaceSessions: workspaceSessions.store,
    liveSessions: liveSessionAdapterRegistry,
    stagedOwners,
    localAttachments: localAttachmentService,
    eventBus,
    lifecycleLogger,
  });
  const worktreeActions = createWorktreeActionRunner(terminalService);
  const htmlPreviews = createNodeHtmlPreviewServices(
    defaultPorts.configDir,
    callers.managedCallers,
    workingDirectoryDependencies,
  );
  return { terminalService, browserService, callers, worktreeActions, htmlPreviews };
};
