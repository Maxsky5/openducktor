import { createRepoActionService } from "../../application/actions/repo-action-service";
import type { HostRuntimeService } from "../../application/runtimes/host-runtime-service";
import type { WorkflowLibraryService } from "../../application/workflow-library/workflow-library-service";
import {
  createSharedRepoFilesService,
  type SharedRepoFilesServiceDependencies,
} from "../../application/workspaces/shared-repo-files-service";
import type { WorkspaceSettingsService } from "../../application/workspaces/workspace-settings-service";
import type { HostEventBusPort } from "../../events/host-event-bus";
import { createRepoActionCommandHandlers } from "../../interface/commands/repo-action-command-handlers";
import { createSharedRepoFilesCommandHandlers } from "../../interface/commands/shared-repo-files-command-handlers";
import { createWorkspaceLifecycleCommandHandlers } from "../../interface/commands/workspace-lifecycle-command-handlers";
import { createWorkspaceSettingsCommandHandlers } from "../../interface/commands/workspace-settings-command-handlers";
import { createNodeKeyboardShortcutHandlers } from "./node-keyboard-shortcut-handlers";
import type { NodeHostSharedPorts } from "./node-shared-storage";

/**
 * The repository settings commands, with the shared files of each checkout, the repository
 * actions, the workspace lifecycle, and the keyboard shortcuts.
 */
export const createNodeWorkspaceSettingsCommandHandlers = (
  settings: WorkspaceSettingsService,
  hostRuntime: HostRuntimeService,
  {
    settingsConfig,
    ports,
    taskStore,
    workflowLibrary,
    eventBus,
    lifecycle,
    terminals,
  }: {
    settingsConfig: SharedRepoFilesServiceDependencies["settingsConfig"] &
      Parameters<typeof createNodeKeyboardShortcutHandlers>[0];
    ports: Pick<NodeHostSharedPorts, "workspaceWorkflows" | "repositoryFiles" | "git">;
    taskStore: SharedRepoFilesServiceDependencies["taskStore"];
    workflowLibrary: WorkflowLibraryService;
    eventBus: HostEventBusPort | undefined;
    lifecycle: Parameters<typeof createWorkspaceLifecycleCommandHandlers>[1];
    terminals: Parameters<typeof createRepoActionService>[0]["terminals"];
  },
) => ({
  ...createWorkspaceSettingsCommandHandlers(settings, hostRuntime),
  ...createSharedRepoFilesCommandHandlers(
    createSharedRepoFilesService({
      settingsConfig,
      settings,
      workflows: ports.workspaceWorkflows,
      repositoryFiles: ports.repositoryFiles,
      gitPort: ports.git,
      taskStore,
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
  ...createRepoActionCommandHandlers(createRepoActionService({ terminals, settings })),
  ...createNodeKeyboardShortcutHandlers(settingsConfig, eventBus),
  ...createWorkspaceLifecycleCommandHandlers(settings, lifecycle),
});
