import { createWorkflowReadCommandHandlers } from "../../interface/commands/workflow-read-command-handlers";
import {
  createAgentSessionLiveCommandHandlers,
  createWorkflowLaunchCommandHandlers,
} from "../../interface/commands/agent-session-live-command-handlers";
import { createAgentRuntimeQueryCommandHandlers } from "../../interface/commands/agent-runtime-query-command-handlers";
import { createClaudeToolCatalogService } from "../../application/runtimes/claude-tool-catalog-service";
import type { AgentTextGenerationPort } from "../../ports/agent-text-generation-port";
import { createAgentAssetService } from "../../application/agent-assets/agent-asset-service";
import { createAgentAssetCommandHandlers } from "../../interface/commands/agent-asset-command-handlers";
import { createModelCatalogPreviewComposition as previewModels } from "./model-catalog-preview-composition";
import type { createNodeSessionLaunchControls } from "./node-session-launch-controls";
import type { createNodeMessageDelivery } from "./node-message-delivery";
import type { createNodeTaskSessionServices } from "./node-task-session-services";
import type { NodeHostDefaultPorts } from "./node-host-default-ports";
import type { NodeHostSharedPorts } from "./node-shared-storage";
import { createTaskAssetCommandHandlers } from "../../interface/commands/task-asset-command-handlers";
import { createTaskCommandHandlers } from "../../interface/commands/task-command-handlers";
import { createTaskMergeStatusCommandHandlers } from "../../interface/commands/task-merge-status-command-handlers";
import { createTaskWorktreeCommandHandlers } from "../../interface/commands/task-worktree-command-handlers";
import { createNodeWorkflowLibraryCommandHandlers } from "./node-workflow-library-composition";

type LibraryDeps = Parameters<typeof createNodeWorkflowLibraryCommandHandlers>[0];

export const createNodeWorkflowCommandHandlers = ({
  launchControls,
  messageDelivery,
  taskSessions,
  defaultPorts,
  git,
  runtimeDefinitionsService,
  clientVersion,
  runtimeRegistry,
  adapterRegistry,
  textGeneration,
  taskAssetStagingService,
  taskWorktreeService,
  eventBus,
  live,
  workspaceSessions,
  workspaceSettingsService,
}: {
  launchControls: ReturnType<
    typeof createNodeSessionLaunchControls<
      ReturnType<typeof createNodeTaskSessionServices>["agentSessionCommandService"]
    >
  >;
  messageDelivery: ReturnType<typeof createNodeMessageDelivery>;
  taskSessions: ReturnType<typeof createNodeTaskSessionServices>;
  defaultPorts: NodeHostDefaultPorts & Pick<NodeHostSharedPorts, "workflowLibraryStore">;
  git: Parameters<typeof previewModels>[1] & Parameters<typeof createAgentAssetService>[0]["git"];
  runtimeDefinitionsService: Parameters<typeof previewModels>[2];
  clientVersion: Parameters<typeof previewModels>[3];
  runtimeRegistry: Parameters<typeof createClaudeToolCatalogService>[0]["runtimeRegistry"];
  adapterRegistry: Parameters<typeof createClaudeToolCatalogService>[0]["adapterRegistry"] &
    Parameters<typeof createAgentAssetService>[0]["adapterRegistry"];
  textGeneration: AgentTextGenerationPort;
  taskAssetStagingService: Parameters<typeof createTaskAssetCommandHandlers>[0];
  taskWorktreeService: Parameters<typeof createTaskWorktreeCommandHandlers>[0];
  eventBus: LibraryDeps["eventBus"];
  live: LibraryDeps["live"];
  workspaceSessions: { readSessionRootRefs: LibraryDeps["readSessionRootRefs"] };
  workspaceSettingsService: LibraryDeps["settings"] &
    Parameters<typeof createAgentAssetService>[0]["settings"];
}) => ({
  ...createNodeWorkflowLibraryCommandHandlers({
    store: defaultPorts.workflowLibraryStore,
    eventBus,
    live,
    readSessionRootRefs: workspaceSessions.readSessionRootRefs,
    settings: workspaceSettingsService,
    taskSync: taskSessions.taskSyncService,
  }),
  ...createAgentAssetCommandHandlers(
    createAgentAssetService({
      runtimeRegistry,
      adapterRegistry,
      settings: workspaceSettingsService,
      git,
      homeDirectory: () => defaultPorts.filesystem.homeDirectory(),
      runInBackground: messageDelivery.runBackground,
    }),
  ),
  ...createWorkflowReadCommandHandlers(taskSessions.workflowReads),
  ...createAgentSessionLiveCommandHandlers(launchControls.commands, messageDelivery),
  ...createWorkflowLaunchCommandHandlers(taskSessions.workflowLaunchService),
  ...createAgentRuntimeQueryCommandHandlers(
    taskSessions.agentRuntimeQueries,
    previewModels(defaultPorts, git, runtimeDefinitionsService, clientVersion),
    createClaudeToolCatalogService({ runtimeRegistry, adapterRegistry }),
    textGeneration,
  ),
  ...createTaskAssetCommandHandlers(taskAssetStagingService),
  ...createTaskCommandHandlers(taskSessions.taskService),
  ...createTaskMergeStatusCommandHandlers(taskSessions.mergeDetection),
  ...createTaskWorktreeCommandHandlers(taskWorktreeService),
});
