import {
  type ShortcutPreferences,
  type StagedLocalAttachment,
  type WorkspaceRef,
  type LocalImageReadInput,
  type LocalImageReadResult,
  localImageReadInputSchema,
  type WorkspaceProviderSetupRef,
  type WorkspaceProviderSetupSelection,
  type WorkspaceProviderSetupCommit,
  type SettingsSnapshotRuntimePreview,
  type SettingsSnapshotSaveResult,
  type AgentModelFavorite,
  type AgentModelFavoriteEdit,
  agentModelFavoriteEditSchema,
  runnerRenameSchema,
  runnerTokenRefSchema,
  runnerTokenCreateSchema,
  runnerTargetSchema,
  workspaceCheckoutAttachSchema,
  azureOrganizationConnectionOpenSchema,
  type AzureOrganizationConnectionOpen,
  type AzureOrganizationConnectionRef,
  cloneRepositoryListInputSchema,
  type CloneRepositoryEntry,
  type CloneRepositoryListInput,
  type WorkspaceCheckoutAttachInput,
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
  type EffectiveRepoConfig,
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
  type WorkspaceRemovalInput,
  workspaceRemovalInputSchema,
  type WorkspaceResolvePathInput,
  workspaceResolvePathInputSchema,
  workspaceProviderSetupBeginSchema,
  type RunnerId,
  type RunnersListResult,
  type WorkspaceProviderScope,
  type ThemePreference,
} from "@openducktor/contracts";
import type { z } from "zod";
import type { HostCommandInvoke, InvokeOptions } from "./invoke-utils";

/** Starts the setup of a new workspace for a folder of a runner. */
type WorkspaceProviderSetupBeginInput = z.infer<typeof workspaceProviderSetupBeginSchema>;

export type ResolvedLocalAttachment = StagedLocalAttachment;

const workspaceList = async (invokeFn: HostCommandInvoke): Promise<WorkspaceRecord[]> => {
  return invokeFn("workspace_list", undefined);
};

const runnersList = async (invokeFn: HostCommandInvoke): Promise<RunnersListResult> => {
  return invokeFn("runners_list", undefined);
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
  input: WorkspaceResolvePathInput,
): Promise<WorkspacePathResolution> => {
  return invokeFn("workspace_resolve_path", workspaceResolvePathInputSchema.parse(input));
};

const workspaceClose = async (
  invokeFn: HostCommandInvoke,
  workspaceId: string,
): Promise<WorkspaceCatalog> => {
  return invokeFn("workspace_close", { workspaceId });
};

const workspaceReopen = async (
  invokeFn: HostCommandInvoke,
  workspaceId: string,
): Promise<WorkspaceCatalog> => {
  return invokeFn("workspace_reopen", { workspaceId });
};

const workspaceRemove = async (
  invokeFn: HostCommandInvoke,
  input: WorkspaceRemovalInput,
): Promise<WorkspaceRemovalCommandResult> => {
  return invokeFn("workspace_remove", workspaceRemovalInputSchema.parse(input));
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
  targetRunnerId?: RunnerId | null,
): Promise<EffectiveRepoConfig> => {
  return invokeFn("workspace_get_repo_config", {
    ...(targetRunnerId !== undefined && { targetRunnerId }),
    workspaceId,
  });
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
  targetRunnerId?: RunnerId,
): Promise<SettingsSnapshot> => {
  return invokeFn(
    "workspace_get_settings_snapshot",
    targetRunnerId ? { targetRunnerId } : undefined,
  );
};

const workspacePreviewSettingsSnapshotRuntime = async (
  invokeFn: HostCommandInvoke,
  snapshot: SettingsSnapshotSaveInput,
  targetRunnerId?: RunnerId,
): Promise<SettingsSnapshotRuntimePreview> => {
  return invokeFn("workspace_preview_settings_snapshot_runtime", {
    ...(targetRunnerId && { targetRunnerId }),
    snapshot,
  });
};

const workspaceSaveSettingsSnapshot = async (
  invokeFn: HostCommandInvoke,
  snapshot: SettingsSnapshotSaveInput,
  runtimeConfirmation?: string,
  targetRunnerId?: RunnerId,
): Promise<SettingsSnapshotSaveResult> => {
  return invokeFn("workspace_save_settings_snapshot", {
    snapshot,
    ...(runtimeConfirmation !== undefined && { runtimeConfirmation }),
    ...(targetRunnerId && { targetRunnerId }),
  });
};

const workspaceUpdateAgentModelFavorites = async (
  invokeFn: HostCommandInvoke,
  change: AgentModelFavoriteEdit,
): Promise<AgentModelFavorite[]> => {
  return invokeFn("workspace_update_agent_model_favorites", {
    change: agentModelFavoriteEditSchema.parse(change),
  });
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

const providerTarget = ({ workspaceId, targetRunnerId }: WorkspaceProviderScope) => ({
  workspaceId,
  ...(targetRunnerId && { targetRunnerId }),
});

const workspaceDetectGithubRepository = async (
  invokeFn: HostCommandInvoke,
  scope: WorkspaceRef,
): Promise<GitProviderRepository | null> => {
  return invokeFn("workspace_detect_github_repository", providerTarget(scope));
};

const workspaceDetectAzureDevOpsRepository = async (
  invokeFn: HostCommandInvoke,
  scope: WorkspaceRef,
): Promise<GitProviderRepository> =>
  invokeFn("workspace_detect_azure_devops_repository", providerTarget(scope));

export type AzureDevOpsConnectionInput = WorkspaceProviderScope & {
  repository: AzureDevOpsRepository;
};

const workspaceGetGitProviderContext = async (
  invokeFn: HostCommandInvoke,
  scope: WorkspaceRef,
  options?: InvokeOptions,
): Promise<RepositoryGitProviderContext> => {
  return invokeFn("workspace_get_git_provider_context", providerTarget(scope), options);
};

const setTheme = async (invokeFn: HostCommandInvoke, theme: string): Promise<void> => {
  await invokeFn("set_theme", { theme });
};

/** A file that a client copies to a runner, so an agent of that runner can read it. */
type LocalAttachmentStageInput = {
  runnerId: RunnerId;
  name: string;
  mime?: string;
  base64Data: string;
};

/** A file of a runner that an agent message names. */
type LocalAttachmentPathInput = {
  runnerId: RunnerId;
  path: string;
};

const workspaceStageLocalAttachment = async (
  invokeFn: HostCommandInvoke,
  input: LocalAttachmentStageInput,
): Promise<StagedLocalAttachment> => {
  return invokeFn("workspace_stage_local_attachment", input);
};

const workspaceResolveLocalAttachmentPath = async (
  invokeFn: HostCommandInvoke,
  input: LocalAttachmentPathInput,
): Promise<ResolvedLocalAttachment> => {
  return invokeFn("workspace_resolve_local_attachment_path", input);
};

export class HostWorkspaceClient {
  workspaceProviderSetupBegin(input: WorkspaceProviderSetupBeginInput) {
    return this.invokeFn(
      "workspace_provider_setup_begin",
      workspaceProviderSetupBeginSchema.parse(input),
    );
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

  runnerRename(targetRunnerId: RunnerId, displayName: string) {
    return this.invokeFn(
      "runner_rename",
      runnerRenameSchema.parse({ targetRunnerId, displayName }),
    );
  }
  runnerRevoke(targetRunnerId: RunnerId) {
    return this.invokeFn("runner_revoke", runnerTargetSchema.parse({ targetRunnerId }));
  }
  runnerForgetPreview(targetRunnerId: RunnerId) {
    return this.invokeFn("runner_forget_preview", runnerTargetSchema.parse({ targetRunnerId }));
  }
  runnerForget(targetRunnerId: RunnerId) {
    return this.invokeFn("runner_forget", runnerTargetSchema.parse({ targetRunnerId }));
  }
  runnerTokenList() {
    return this.invokeFn("runner_token_list", undefined);
  }
  runnerTokenCreate(targetRunnerId?: RunnerId) {
    return this.invokeFn(
      "runner_token_create",
      runnerTokenCreateSchema.parse(targetRunnerId ? { targetRunnerId } : {}),
    );
  }
  runnerTokenRevoke(tokenId: string) {
    return this.invokeFn("runner_token_revoke", runnerTokenRefSchema.parse({ tokenId }));
  }
  workspaceCheckoutAttach(input: WorkspaceCheckoutAttachInput) {
    return this.invokeFn("workspace_checkout_attach", workspaceCheckoutAttachSchema.parse(input));
  }
  /** Lists the repositories that the provider CLI account of the server can clone. */
  async listCloneRepositories(input: CloneRepositoryListInput): Promise<CloneRepositoryEntry[]> {
    return this.invokeFn(
      "workspace_clone_repositories_list",
      cloneRepositoryListInputSchema.parse(input),
    );
  }
  azureOrganizationConnectionOpen(input: AzureOrganizationConnectionOpen) {
    return this.invokeFn(
      "azure_organization_connection_open",
      azureOrganizationConnectionOpenSchema.parse(input),
    );
  }
  azureOrganizationConnectionGet({ connectionId }: AzureOrganizationConnectionRef) {
    return this.invokeFn("azure_organization_connection_get", { connectionId });
  }
  azureOrganizationConnectionDiscard({ connectionId }: AzureOrganizationConnectionRef) {
    return this.invokeFn("azure_organization_connection_discard", { connectionId });
  }
  /** The runners that the server knows, with their current status. */
  async runnersList(): Promise<RunnersListResult> {
    return runnersList(this.invokeFn);
  }

  async workspaceSelect(workspaceId: string): Promise<WorkspaceRecord> {
    return workspaceSelect(this.invokeFn, workspaceId);
  }

  async workspaceCatalogGet(): Promise<WorkspaceCatalog> {
    return workspaceCatalogGet(this.invokeFn);
  }

  async workspaceResolvePath(input: WorkspaceResolvePathInput): Promise<WorkspacePathResolution> {
    return workspaceResolvePath(this.invokeFn, input);
  }

  async workspaceClose(workspaceId: string): Promise<WorkspaceCatalog> {
    return workspaceClose(this.invokeFn, workspaceId);
  }

  async workspaceReopen(workspaceId: string): Promise<WorkspaceCatalog> {
    return workspaceReopen(this.invokeFn, workspaceId);
  }

  async workspaceRemove(input: WorkspaceRemovalInput): Promise<WorkspaceRemovalCommandResult> {
    return workspaceRemove(this.invokeFn, input);
  }

  async workspaceReorder(workspaceOrder: string[]): Promise<WorkspaceRecord[]> {
    return workspaceReorder(this.invokeFn, workspaceOrder);
  }

  /** An explicit null reads saved server data without consulting a checkout. */
  async workspaceGetRepoConfig(
    workspaceId: string,
    targetRunnerId?: RunnerId | null,
  ): Promise<EffectiveRepoConfig> {
    return workspaceGetRepoConfig(this.invokeFn, workspaceId, targetRunnerId);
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

  async workspaceGetSettingsSnapshot(targetRunnerId?: RunnerId): Promise<SettingsSnapshot> {
    return workspaceGetSettingsSnapshot(this.invokeFn, targetRunnerId);
  }

  async workspacePreviewSettingsSnapshotRuntime(
    snapshot: SettingsSnapshotSaveInput,
    targetRunnerId?: RunnerId,
  ): Promise<SettingsSnapshotRuntimePreview> {
    return workspacePreviewSettingsSnapshotRuntime(this.invokeFn, snapshot, targetRunnerId);
  }

  async workspaceSaveSettingsSnapshot(
    snapshot: SettingsSnapshotSaveInput,
    runtimeConfirmation?: string,
    targetRunnerId?: RunnerId,
  ): Promise<SettingsSnapshotSaveResult> {
    return workspaceSaveSettingsSnapshot(
      this.invokeFn,
      snapshot,
      runtimeConfirmation,
      targetRunnerId,
    );
  }

  async workspaceUpdateAgentModelFavorites(
    change: AgentModelFavoriteEdit,
  ): Promise<AgentModelFavorite[]> {
    return workspaceUpdateAgentModelFavorites(this.invokeFn, change);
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
    scope: WorkspaceProviderScope,
  ): Promise<GitProviderRepository | null> {
    return workspaceDetectGithubRepository(this.invokeFn, scope);
  }

  async workspaceDetectAzureDevOpsRepository(
    scope: WorkspaceProviderScope,
  ): Promise<GitProviderRepository> {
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

  async workspaceDetectGitlabRepository(scope: WorkspaceProviderScope): Promise<GitlabRepository> {
    return this.invokeFn("workspace_detect_gitlab_repository", providerTarget(scope));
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
    scope: WorkspaceProviderScope,
    options?: InvokeOptions,
  ): Promise<RepositoryGitProviderContext> {
    return workspaceGetGitProviderContext(this.invokeFn, scope, options);
  }

  async workspaceStageLocalAttachment(
    input: LocalAttachmentStageInput,
  ): Promise<StagedLocalAttachment> {
    return workspaceStageLocalAttachment(this.invokeFn, input);
  }

  async workspaceResolveLocalAttachmentPath(
    input: LocalAttachmentPathInput,
  ): Promise<ResolvedLocalAttachment> {
    return workspaceResolveLocalAttachmentPath(this.invokeFn, input);
  }

  /** Reads an image file of the host, such as an agent screenshot that a reply shows. */
  async localImageRead(
    input: LocalImageReadInput,
    options?: InvokeOptions,
  ): Promise<LocalImageReadResult> {
    return this.invokeFn("local_image_read", localImageReadInputSchema.parse(input), options);
  }

  async getTheme(): Promise<ThemePreference> {
    return this.invokeFn("get_theme", undefined);
  }

  async setTheme(theme: string): Promise<void> {
    return setTheme(this.invokeFn, theme);
  }
}
