import type { WorkspaceSettingsService } from "./workspace-settings-model";
import type { SerialLane } from "../../effect/serial-gate";

/**
 * `selectWorkspace`, the Agent Studio state edits, and `updateAgentModelFavorites` serialize only
 * their write, because the rest of the call waits for a runner.
 */
export const withSerializedConfigWrites = (
  service: WorkspaceSettingsService,
  serialize: SerialLane["run"],
): WorkspaceSettingsService => {
  return {
    ...service,
    createCustomAgentRole: (input) => serialize(service.createCustomAgentRole(input)),
    updateCustomAgentRole: (id, input) => serialize(service.updateCustomAgentRole(id, input)),
    deleteCustomAgentRole: (id) => serialize(service.deleteCustomAgentRole(id)),
    addWorkspace: (input) => serialize(service.addWorkspace(input)),
    closeWorkspace: (workspaceId) => serialize(service.closeWorkspace(workspaceId)),
    reopenWorkspace: (workspaceId) => serialize(service.reopenWorkspace(workspaceId)),
    removeWorkspaceRegistration: (workspaceId) =>
      serialize(service.removeWorkspaceRegistration(workspaceId)),
    beginWorkspaceRemoval: (input) => serialize(service.beginWorkspaceRemoval(input)),
    recordWorkspaceRemovalProgress: (input) =>
      serialize(service.recordWorkspaceRemovalProgress(input)),
    reorderWorkspaces: (workspaceOrder) => serialize(service.reorderWorkspaces(workspaceOrder)),
    changeSharedFilesTrust: (scope, change, expectedRepoPath) =>
      serialize(service.changeSharedFilesTrust(scope, change, expectedRepoPath)),
    updateRepoGitConfig: (workspaceId, git) =>
      serialize(service.updateRepoGitConfig(workspaceId, git)),
    saveSettingsSnapshotWith: (prepared, commit) =>
      serialize(service.saveSettingsSnapshotWith(prepared, commit)),
    updateKanbanTaskCardView: (taskCardView) =>
      serialize(service.updateKanbanTaskCardView(taskCardView)),
    updateSidebarSessionGrouping: (grouping) =>
      serialize(service.updateSidebarSessionGrouping(grouping)),
    setTheme: (theme) => serialize(service.setTheme(theme)),
    saveRemoteAccessSettings: (settings) => serialize(service.saveRemoteAccessSettings(settings)),
  };
};
