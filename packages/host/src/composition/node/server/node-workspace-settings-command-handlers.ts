import type { HostRuntimeSettingsService } from "../../../application/runtimes/host-runtime-service";
import type { WorkflowLibraryService } from "../../../application/workflow-library/workflow-library-service";
import {
  createSharedRepoFilesService,
  type SharedRepoFilesServiceDependencies,
} from "../../../application/workspaces/shared-repo-files-service";
import type { WorkspaceSettingsService } from "../../../application/workspaces/workspace-settings-service";
import type { HostEventBusPort } from "../../../events/host-event-bus";
import { createSharedRepoFilesCommandHandlers } from "../../../interface/commands/shared-repo-files-command-handlers";
import { createWorkspaceLifecycleCommandHandlers } from "../../../interface/commands/workspace-lifecycle-command-handlers";
import { createWorkspaceSettingsCommandHandlers } from "../../../interface/commands/workspace-settings-command-handlers";
import { createNodeKeyboardShortcutHandlers } from "./node-keyboard-shortcut-handlers";
import type { NodeServerPorts } from "./node-server-ports";

/**
 * The repository settings commands, with the shared files of each checkout, the repository
 * actions, the workspace lifecycle, and the keyboard shortcuts.
 */
export const createNodeWorkspaceSettingsCommandHandlers = (
  settings: WorkspaceSettingsService,
  hostRuntime: Pick<HostRuntimeSettingsService, "previewSettings" | "saveSettings">,
  {
    settingsConfig,
    ports,
    taskStore,
    workflowLibrary,
    eventBus,
    lifecycle,
  }: {
    settingsConfig: SharedRepoFilesServiceDependencies["settingsConfig"] &
      Parameters<typeof createNodeKeyboardShortcutHandlers>[0];
    ports: Pick<NodeServerPorts, "workspaceWorkflows"> & {
      runner: Pick<
        NodeServerPorts["runner"],
        "runnerId" | "repositoryFiles" | "git" | "checkouts" | "taskBranchClaims" | "filesystem"
      >;
    };
    taskStore: SharedRepoFilesServiceDependencies["taskStore"];
    workflowLibrary: WorkflowLibraryService;
    eventBus: HostEventBusPort | undefined;
    lifecycle: Parameters<typeof createWorkspaceLifecycleCommandHandlers>[1];
  },
) => ({
  ...createWorkspaceSettingsCommandHandlers(settings, hostRuntime),
  ...createSharedRepoFilesCommandHandlers(
    createSharedRepoFilesService({
      settingsConfig,
      settings,
      workflows: ports.workspaceWorkflows,
      repositoryFiles: ports.runner.repositoryFiles,
      taskStore,
      branchClaims: ports.runner.taskBranchClaims,
      runnerId: ports.runner.runnerId,
      checkouts: ports.runner.checkouts,
      pathText: ports.runner.filesystem,
      exportLatestVersion: workflowLibrary.exportLatestVersion,
      exportPublishedVersions: workflowLibrary.exportPublishedVersions,
      // A repository workflow change is a library change of every kind, like a publication.
      publishLibraryChanged: () =>
        eventBus?.publish({
          channel: "openducktor://workflow-library-changed",
          payload: { scope: "commit" },
        }),
    }),
  ),
  ...createNodeKeyboardShortcutHandlers(settingsConfig, eventBus),
  ...createWorkspaceLifecycleCommandHandlers(settings, lifecycle),
});
