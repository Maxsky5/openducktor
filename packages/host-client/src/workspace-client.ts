import { type ShortcutPreferences } from "@openducktor/contracts";
import type { WorkspaceRef } from "@openducktor/contracts";
import {
  type LocalImageReadInput,
  type LocalImageReadResult,
  localImageReadInputSchema,
  type WorkspaceProviderSetupRef,
  type WorkspaceProviderSetupSelection,
  type WorkspaceProviderSetupCommit,
  type SettingsSnapshotRuntimePreview,
  type SettingsSnapshotSaveResult,
  type AgentModelFavorite,
  type AzureDevOpsConnectionState,
  type GitlabAccount,
  type GitlabAccountAddTokenInput,
  type GitlabAccountsListInput,
  type GitlabConnectionStatus,
  type GitlabConnectionStatusInput,
  type GitlabDeviceCode,
  type GitlabRepository,
  type GitlabSignInPollInput,
  type GitlabSignInPollResult,
  type AzureDevOpsDeviceCode,
  type AzureDevOpsRepository,
  type CustomAgentRole,
  type CustomAgentRoleInput,
  type GitProviderRepository,
  type KanbanTaskCardView,
  type RepositoryGitProviderContext,
  type RepoConfig,
  type SettingsSnapshot,
  type SettingsSnapshotSaveInput,
  type SidebarSessionGrouping,
  type WorkspaceRecord,
  type WorkspaceAgentStudioState,
  type WorkspaceAgentStudioStateAction,
  type WorkspaceCatalog,
  type WorkspacePathResolution,
  type WorkspaceRemovalCommandResult,
} from "@openducktor/contracts";
import type { HostCommandInvoke, InvokeOptions } from "./invoke-utils";

import type { StagedLocalAttachment } from "@openducktor/contracts";

export type ResolvedLocalAttachment = StagedLocalAttachment;

const workspaceList = async (invokeFn: HostCommandInvoke): Promise<WorkspaceRecord[]> => {
  return invokeFn("workspace_list", undefined);
};

const workspaceSelect = async (
  invokeFn: HostCommandInvoke,
  workspaceId: string,
): Promise<WorkspaceRecord> => {
  return invokeFn("workspace_select", { workspaceId });
};

const workspaceCatalogGet = async (invokeFn: HostCommandInvoke): Promise<WorkspaceCatalog> => {
  return invokeFn("workspace_catalog_get", undefined);
};

const workspaceResolvePath = async (
  invokeFn: HostCommandInvoke,
  repoPath: string,
): Promise<WorkspacePathResolution> => {
  return invokeFn("workspace_resolve_path", { repoPath });
};

const workspaceClose = async (
  invokeFn: HostCommandInvoke,
  workspaceId: string,
  expectedRepoPath: string,
): Promise<WorkspaceCatalog> => {
  return invokeFn("workspace_close", { workspaceId, expectedRepoPath });
};

const workspaceReopen = async (
  invokeFn: HostCommandInvoke,
  workspaceId: string,
  expectedRepoPath: string,
): Promise<WorkspaceCatalog> => {
  return invokeFn("workspace_reopen", { workspaceId, expectedRepoPath });
};

const workspaceRemove = async (
  invokeFn: HostCommandInvoke,
  input: {
    workspaceId: string;
    expectedRepoPath: string;
    removeTaskWorktrees: boolean;
  },
): Promise<WorkspaceRemovalCommandResult> => {
  return invokeFn("workspace_remove", input);
};

const workspaceReorder = async (
  invokeFn: HostCommandInvoke,
  workspaceOrder: string[],
): Promise<WorkspaceRecord[]> => {
  return invokeFn("workspace_reorder", { workspaceOrder });
};

const workspaceGetRepoConfig = async (
  invokeFn: HostCommandInvoke,
  workspaceId: string,
): Promise<RepoConfig> => {
  return invokeFn("workspace_get_repo_config", { workspaceId });
};

const workspaceReplaceAgentStudioState = async (
  invokeFn: HostCommandInvoke,
  workspaceId: string,
  state: WorkspaceAgentStudioState,
): Promise<RepoConfig> => {
  return invokeFn("workspace_replace_agent_studio_state", { workspaceId, state });
};

const workspaceApplyAgentStudioStateAction = async (
  invokeFn: HostCommandInvoke,
  workspaceId: string,
  action: WorkspaceAgentStudioStateAction,
): Promise<RepoConfig> => {
  return invokeFn("workspace_apply_agent_studio_state_action", { workspaceId, action });
};

const workspaceGetSettingsSnapshot = async (
  invokeFn: HostCommandInvoke,
): Promise<SettingsSnapshot> => {
  return invokeFn("workspace_get_settings_snapshot", undefined);
};

const workspacePreviewSettingsSnapshotRuntime = async (
  invokeFn: HostCommandInvoke,
  snapshot: SettingsSnapshotSaveInput,
): Promise<SettingsSnapshotRuntimePreview> => {
  return invokeFn("workspace_preview_settings_snapshot_runtime", { snapshot });
};

const workspaceSaveSettingsSnapshot = async (
  invokeFn: HostCommandInvoke,
  snapshot: SettingsSnapshotSaveInput,
  runtimeConfirmation?: string,
): Promise<SettingsSnapshotSaveResult> => {
  return invokeFn(
    "workspace_save_settings_snapshot",
    runtimeConfirmation === undefined ? { snapshot } : { snapshot, runtimeConfirmation },
  );
};

const workspaceUpdateAgentModelFavorites = async (
  invokeFn: HostCommandInvoke,
  favorites: AgentModelFavorite[],
): Promise<AgentModelFavorite[]> => {
  return invokeFn("workspace_update_agent_model_favorites", { favorites });
};

const workspaceUpdateKanbanTaskCardView = async (
  invokeFn: HostCommandInvoke,
  taskCardView: KanbanTaskCardView,
): Promise<KanbanTaskCardView> => {
  return invokeFn("workspace_update_kanban_task_card_view", { taskCardView });
};

const workspaceUpdateSidebarSessionGrouping = async (
  invokeFn: HostCommandInvoke,
  grouping: SidebarSessionGrouping,
): Promise<SidebarSessionGrouping> =>
  invokeFn("workspace_update_sidebar_session_grouping", { grouping });

const workspaceDetectGithubRepository = async (
  invokeFn: HostCommandInvoke,
  scope: WorkspaceRef,
): Promise<GitProviderRepository | null> => {
  return invokeFn("workspace_detect_github_repository", {
    workspaceId: scope.workspaceId,
    repoPath: scope.repoPath,
  });
};

const workspaceDetectAzureDevOpsRepository = async (
  invokeFn: HostCommandInvoke,
  scope: WorkspaceRef,
): Promise<GitProviderRepository> =>
  invokeFn("workspace_detect_azure_devops_repository", {
    workspaceId: scope.workspaceId,
    repoPath: scope.repoPath,
  });

export type AzureDevOpsConnectionInput = WorkspaceRef & {
  repository: AzureDevOpsRepository;
};

const workspaceGetGitProviderContext = async (
  invokeFn: HostCommandInvoke,
  scope: WorkspaceRef,
  options?: InvokeOptions,
): Promise<RepositoryGitProviderContext> => {
  return invokeFn(
    "workspace_get_git_provider_context",
    { workspaceId: scope.workspaceId, repoPath: scope.repoPath },
    options,
  );
};

const setTheme = async (invokeFn: HostCommandInvoke, theme: string): Promise<void> => {
  await invokeFn("set_theme", { theme });
};

const workspaceStageLocalAttachment = async (
  invokeFn: HostCommandInvoke,
  input: {
    name: string;
    mime?: string;
    base64Data: string;
  },
): Promise<StagedLocalAttachment> => {
  return invokeFn("workspace_stage_local_attachment", input);
};

const workspaceResolveLocalAttachmentPath = async (
  invokeFn: HostCommandInvoke,
  input: {
    path: string;
  },
): Promise<ResolvedLocalAttachment> => {
  return invokeFn("workspace_resolve_local_attachment_path", input);
};

export class HostWorkspaceClient {
  workspaceProviderSetupBegin(input: { repoPath: string }) {
    return this.invokeFn("workspace_provider_setup_begin", input);
  }
  workspaceProviderSetupSet(
    input: WorkspaceProviderSetupRef & { selection: WorkspaceProviderSetupSelection },
  ) {
    return this.invokeFn("workspace_provider_setup_set", {
      setupId: input.setupId,
      revision: input.revision,
      selection: input.selection,
    });
  }
  workspaceProviderSetupDetect(input: WorkspaceProviderSetupRef) {
    return this.invokeFn("workspace_provider_setup_detect", {
      setupId: input.setupId,
      revision: input.revision,
    });
  }
  workspaceProviderSetupStatus(input: WorkspaceProviderSetupRef) {
    return this.invokeFn("workspace_provider_setup_status", {
      setupId: input.setupId,
      revision: input.revision,
    });
  }
  workspaceProviderSetupTargetBranches(input: WorkspaceProviderSetupRef) {
    return this.invokeFn("workspace_provider_setup_target_branches", {
      setupId: input.setupId,
      revision: input.revision,
    });
  }
  workspaceProviderSetupGithub(input: WorkspaceProviderSetupRef & { host: string }) {
    return this.invokeFn("workspace_provider_setup_github", {
      setupId: input.setupId,
      revision: input.revision,
      host: input.host,
    });
  }
  workspaceProviderSetupAreas(input: WorkspaceProviderSetupRef) {
    return this.invokeFn("workspace_provider_setup_areas", {
      setupId: input.setupId,
      revision: input.revision,
    });
  }
  workspaceProviderSetupSignIn(input: WorkspaceProviderSetupRef) {
    return this.invokeFn("workspace_provider_setup_sign_in", {
      setupId: input.setupId,
      revision: input.revision,
    });
  }
  workspaceProviderSetupCancelSignIn(input: WorkspaceProviderSetupRef & { attemptId: string }) {
    return this.invokeFn("workspace_provider_setup_cancel_sign_in", {
      setupId: input.setupId,
      revision: input.revision,
      attemptId: input.attemptId,
    });
  }
  workspaceProviderSetupPat(input: WorkspaceProviderSetupRef & { pat: string }) {
    return this.invokeFn("workspace_provider_setup_pat", {
      setupId: input.setupId,
      revision: input.revision,
      pat: input.pat,
    });
  }
  workspaceProviderSetupDisconnect(input: WorkspaceProviderSetupRef) {
    return this.invokeFn("workspace_provider_setup_disconnect", {
      setupId: input.setupId,
      revision: input.revision,
    });
  }
  workspaceProviderSetupCommit(input: WorkspaceProviderSetupCommit) {
    return this.invokeFn("workspace_provider_setup_commit", {
      setupId: input.setupId,
      revision: input.revision,
      workspaceId: input.workspaceId,
      workspaceName: input.workspaceName,
      abbreviation: input.abbreviation,
      tileColor: input.tileColor,
      defaultTargetBranch: input.defaultTargetBranch,
      defaultModel: input.defaultModel,
      agentDefaults: input.agentDefaults,
    });
  }
  workspaceProviderSetupProgress(input: { setupId: string }) {
    return this.invokeFn("workspace_provider_setup_progress", input);
  }
  workspaceProviderSetupDiscard(input: { setupId: string }) {
    return this.invokeFn("workspace_provider_setup_discard", input);
  }
  constructor(private readonly invokeFn: HostCommandInvoke) {}

  async customAgentRoleList(): Promise<CustomAgentRole[]> {
    return this.invokeFn("custom_agent_role_list", undefined);
  }

  async customAgentRoleCreate(input: CustomAgentRoleInput): Promise<CustomAgentRole> {
    return this.invokeFn("custom_agent_role_create", { input });
  }

  async customAgentRoleUpdate(id: string, input: CustomAgentRoleInput): Promise<CustomAgentRole> {
    return this.invokeFn("custom_agent_role_update", { id, input });
  }

  async customAgentRoleDelete(id: string): Promise<void> {
    return this.invokeFn("custom_agent_role_delete", { id });
  }

  async workspaceList(): Promise<WorkspaceRecord[]> {
    return workspaceList(this.invokeFn);
  }

  async workspaceSelect(workspaceId: string): Promise<WorkspaceRecord> {
    return workspaceSelect(this.invokeFn, workspaceId);
  }

  async workspaceCatalogGet(): Promise<WorkspaceCatalog> {
    return workspaceCatalogGet(this.invokeFn);
  }

  async workspaceResolvePath(repoPath: string): Promise<WorkspacePathResolution> {
    return workspaceResolvePath(this.invokeFn, repoPath);
  }

  async workspaceClose(workspaceId: string, expectedRepoPath: string): Promise<WorkspaceCatalog> {
    return workspaceClose(this.invokeFn, workspaceId, expectedRepoPath);
  }

  async workspaceReopen(workspaceId: string, expectedRepoPath: string): Promise<WorkspaceCatalog> {
    return workspaceReopen(this.invokeFn, workspaceId, expectedRepoPath);
  }

  async workspaceRemove(input: {
    workspaceId: string;
    expectedRepoPath: string;
    removeTaskWorktrees: boolean;
  }): Promise<WorkspaceRemovalCommandResult> {
    return workspaceRemove(this.invokeFn, input);
  }

  async workspaceReorder(workspaceOrder: string[]): Promise<WorkspaceRecord[]> {
    return workspaceReorder(this.invokeFn, workspaceOrder);
  }

  async workspaceGetRepoConfig(workspaceId: string): Promise<RepoConfig> {
    return workspaceGetRepoConfig(this.invokeFn, workspaceId);
  }

  async workspaceReplaceAgentStudioState(
    workspaceId: string,
    state: WorkspaceAgentStudioState,
  ): Promise<RepoConfig> {
    return workspaceReplaceAgentStudioState(this.invokeFn, workspaceId, state);
  }

  async workspaceApplyAgentStudioStateAction(
    workspaceId: string,
    action: WorkspaceAgentStudioStateAction,
  ): Promise<RepoConfig> {
    return workspaceApplyAgentStudioStateAction(this.invokeFn, workspaceId, action);
  }

  async workspaceGetSettingsSnapshot(): Promise<SettingsSnapshot> {
    return workspaceGetSettingsSnapshot(this.invokeFn);
  }

  async workspacePreviewSettingsSnapshotRuntime(
    snapshot: SettingsSnapshotSaveInput,
  ): Promise<SettingsSnapshotRuntimePreview> {
    return workspacePreviewSettingsSnapshotRuntime(this.invokeFn, snapshot);
  }

  async workspaceSaveSettingsSnapshot(
    snapshot: SettingsSnapshotSaveInput,
    runtimeConfirmation?: string,
  ): Promise<SettingsSnapshotSaveResult> {
    return workspaceSaveSettingsSnapshot(this.invokeFn, snapshot, runtimeConfirmation);
  }

  async workspaceUpdateAgentModelFavorites(
    favorites: AgentModelFavorite[],
  ): Promise<AgentModelFavorite[]> {
    return workspaceUpdateAgentModelFavorites(this.invokeFn, favorites);
  }

  async workspaceGetKeyboardShortcuts(): Promise<ShortcutPreferences> {
    return this.invokeFn("workspace_get_keyboard_shortcuts", undefined);
  }
  async workspaceSaveKeyboardShortcuts(
    preferences: ShortcutPreferences,
  ): Promise<ShortcutPreferences> {
    return this.invokeFn("workspace_save_keyboard_shortcuts", { preferences });
  }
  async workspaceUpdateKanbanTaskCardView(
    taskCardView: KanbanTaskCardView,
  ): Promise<KanbanTaskCardView> {
    return workspaceUpdateKanbanTaskCardView(this.invokeFn, taskCardView);
  }

  async workspaceUpdateSidebarSessionGrouping(
    grouping: SidebarSessionGrouping,
  ): Promise<SidebarSessionGrouping> {
    return workspaceUpdateSidebarSessionGrouping(this.invokeFn, grouping);
  }

  async workspaceDetectGithubRepository(
    scope: WorkspaceRef,
  ): Promise<GitProviderRepository | null> {
    return workspaceDetectGithubRepository(this.invokeFn, scope);
  }

  async workspaceDetectAzureDevOpsRepository(scope: WorkspaceRef): Promise<GitProviderRepository> {
    return workspaceDetectAzureDevOpsRepository(this.invokeFn, scope);
  }

  async workspaceGetAzureDevOpsConnection(
    input: AzureDevOpsConnectionInput,
  ): Promise<AzureDevOpsConnectionState> {
    return this.invokeFn("workspace_get_azure_devops_connection", input);
  }

  async workspaceStartAzureDevOpsSignIn(
    input: AzureDevOpsConnectionInput,
  ): Promise<AzureDevOpsDeviceCode> {
    return this.invokeFn("workspace_start_azure_devops_sign_in", input);
  }

  async workspaceCancelAzureDevOpsSignIn(attemptId: string): Promise<void> {
    await this.invokeFn("workspace_cancel_azure_devops_sign_in", { attemptId });
  }

  async workspaceReplaceAzureDevOpsPat(
    input: AzureDevOpsConnectionInput & { pat: string },
  ): Promise<AzureDevOpsConnectionState> {
    return this.invokeFn("workspace_replace_azure_devops_pat", input);
  }

  async workspaceDisconnectAzureDevOps(input: AzureDevOpsConnectionInput): Promise<void> {
    await this.invokeFn("workspace_disconnect_azure_devops", input);
  }

  async workspaceDetectGitlabRepository(scope: WorkspaceRef): Promise<GitlabRepository> {
    return this.invokeFn("workspace_detect_gitlab_repository", {
      workspaceId: scope.workspaceId,
      repoPath: scope.repoPath,
    });
  }

  async gitlabAccountsList(input: GitlabAccountsListInput): Promise<GitlabAccount[]> {
    return this.invokeFn("gitlab_accounts_list", input);
  }

  async gitlabConnectionStatus(
    input: GitlabConnectionStatusInput,
  ): Promise<GitlabConnectionStatus> {
    return this.invokeFn("gitlab_connection_status", input);
  }

  async gitlabAccountAddToken(input: GitlabAccountAddTokenInput): Promise<GitlabAccount> {
    return this.invokeFn("gitlab_account_add_token", input);
  }

  async gitlabSignInStart(): Promise<GitlabDeviceCode> {
    return this.invokeFn("gitlab_sign_in_start", {});
  }

  async gitlabSignInPoll(input: GitlabSignInPollInput): Promise<GitlabSignInPollResult> {
    return this.invokeFn("gitlab_sign_in_poll", input);
  }

  async workspaceGetGitProviderContext(
    scope: WorkspaceRef,
    options?: InvokeOptions,
  ): Promise<RepositoryGitProviderContext> {
    return workspaceGetGitProviderContext(this.invokeFn, scope, options);
  }

  async workspaceStageLocalAttachment(input: {
    name: string;
    mime?: string;
    base64Data: string;
  }): Promise<StagedLocalAttachment> {
    return workspaceStageLocalAttachment(this.invokeFn, input);
  }

  async workspaceResolveLocalAttachmentPath(input: {
    path: string;
  }): Promise<ResolvedLocalAttachment> {
    return workspaceResolveLocalAttachmentPath(this.invokeFn, input);
  }

  /** Reads an image file of the host, such as an agent screenshot that a reply shows. */
  async localImageRead(input: LocalImageReadInput): Promise<LocalImageReadResult> {
    return this.invokeFn("local_image_read", localImageReadInputSchema.parse(input));
  }

  async setTheme(theme: string): Promise<void> {
    return setTheme(this.invokeFn, theme);
  }
}
