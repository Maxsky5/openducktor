import {
  type TransferReviewInput,
  type TransferStartInput,
  type TransferControlInput,
  transferReviewInputSchema,
  transferStartInputSchema,
  transferControlInputSchema,
  type ShortcutPreferences,
  type RunnerId,
  type StagedLocalAttachment,
  type LocalAttachmentPathInput,
  type LocalAttachmentStageInput,
  type LocalImageReadInput,
  type LocalImageReadResult,
  localImageReadInputSchema,
  type WorkspaceProviderSetupRef,
  type WorkspaceProviderSetupSelection,
  type BranchAutoUpdateSnapshot,
  type WorkspaceRef,
  type RunnerWorkspaceRef,
  type WorkspaceProviderSetupCommit,
  type SettingsSnapshotRuntimePreview,
  type SettingsSnapshotSaveResult,
  type AgentModelFavorite,
  type AgentModelFavoriteEdit,
  agentModelFavoriteEditSchema,
  type ModelSettings,
  type ModelSettingsUpdateInput,
  type ModelSettingsUpdateResult,
  modelSettingsUpdateInputSchema,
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
  type GitProviderRepository,
  type KanbanTaskCardView,
  type RepositoryGitProviderContext,
  type EffectiveRepoConfig,
  type RepoConfig,
  type SettingsSnapshot,
  type SettingsSnapshotSaveInput,
  type SidebarSessionGrouping,
  type WorkspaceRecord,
  type WorkspaceAgentStudioStateAction,
  type WorkspaceCatalog,
  type WorkspacePathResolution,
  type WorkspaceRemovalCommandResult,
  type WorkspaceRemovalInput,
  workspaceRemovalInputSchema,
  type WorkspaceResolvePathInput,
  workspaceResolvePathInputSchema,
  workspaceProviderSetupBeginSchema,
  type RunnersListResult,
  type WorkspaceProviderScope,
  type ThemePreference,
} from "@openducktor/contracts";
import type { z } from "zod";
import type { HostCommandInvoke, InvokeOptions } from "./invoke-utils";

/** Starts the setup of a new workspace for a folder of a runner. */
type WorkspaceProviderSetupBeginInput = z.infer<typeof workspaceProviderSetupBeginSchema>;

const providerTarget = ({ workspaceId, targetRunnerId }: WorkspaceProviderScope) => ({
  workspaceId,
  ...(targetRunnerId && { targetRunnerId }),
});

export type AzureDevOpsConnectionInput = WorkspaceProviderScope & {
  repository: AzureDevOpsRepository;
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
  /** Starts an automatic branch update of one checkout now, and returns the results after it. */
  branchAutoUpdateRun({
    workspaceId,
    runnerId,
  }: RunnerWorkspaceRef): Promise<BranchAutoUpdateSnapshot> {
    return this.invokeFn("branch_auto_update_run", { workspaceId, targetRunnerId: runnerId });
  }

  branchAutoUpdateStatusGet({ workspaceId }: WorkspaceRef): Promise<BranchAutoUpdateSnapshot> {
    return this.invokeFn("branch_auto_update_status_get", { workspaceId });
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
      branchAutoUpdate: input.branchAutoUpdate,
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

  async workspaceList(): Promise<WorkspaceRecord[]> {
    return this.invokeFn("workspace_list", undefined);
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
  runnerTransferReview(input: TransferReviewInput) {
    return this.invokeFn("runner_transfer_review", transferReviewInputSchema.parse(input));
  }
  runnerTransferStart(input: TransferStartInput) {
    return this.invokeFn("runner_transfer_start", transferStartInputSchema.parse(input));
  }
  runnerTransferControl(input: TransferControlInput) {
    return this.invokeFn("runner_transfer_control", transferControlInputSchema.parse(input));
  }
  runnerTransfersRead(workspaceId: string) {
    return this.invokeFn("runner_transfers_read", { workspaceId });
  }
  async runnersList(): Promise<RunnersListResult> {
    return this.invokeFn("runners_list", undefined);
  }

  async workspaceSelect(workspaceId: string): Promise<WorkspaceRecord> {
    return this.invokeFn("workspace_select", { workspaceId });
  }

  async workspaceCatalogGet(): Promise<WorkspaceCatalog> {
    return this.invokeFn("workspace_catalog_get", undefined);
  }

  async workspaceResolvePath(input: WorkspaceResolvePathInput): Promise<WorkspacePathResolution> {
    return this.invokeFn("workspace_resolve_path", workspaceResolvePathInputSchema.parse(input));
  }

  async workspaceClose(workspaceId: string): Promise<WorkspaceCatalog> {
    return this.invokeFn("workspace_close", { workspaceId });
  }

  async workspaceReopen(workspaceId: string): Promise<WorkspaceCatalog> {
    return this.invokeFn("workspace_reopen", { workspaceId });
  }

  async workspaceRemove(input: WorkspaceRemovalInput): Promise<WorkspaceRemovalCommandResult> {
    return this.invokeFn("workspace_remove", workspaceRemovalInputSchema.parse(input));
  }

  async workspaceReorder(workspaceOrder: string[]): Promise<WorkspaceRecord[]> {
    return this.invokeFn("workspace_reorder", { workspaceOrder });
  }

  /** An explicit null reads saved server data without consulting a checkout. */
  async workspaceGetRepoConfig(
    workspaceId: string,
    targetRunnerId?: RunnerId | null,
  ): Promise<EffectiveRepoConfig> {
    return this.invokeFn("workspace_get_repo_config", {
      ...(targetRunnerId !== undefined && { targetRunnerId }),
      workspaceId,
    });
  }

  async workspaceApplyAgentStudioStateAction(
    workspaceId: string,
    action: WorkspaceAgentStudioStateAction,
  ): Promise<RepoConfig> {
    return this.invokeFn("workspace_apply_agent_studio_state_action", { workspaceId, action });
  }

  async workspaceGetSettingsSnapshot(targetRunnerId?: RunnerId): Promise<SettingsSnapshot> {
    return this.invokeFn(
      "workspace_get_settings_snapshot",
      targetRunnerId ? { targetRunnerId } : undefined,
    );
  }

  async workspacePreviewSettingsSnapshotRuntime(
    snapshot: SettingsSnapshotSaveInput,
    targetRunnerId?: RunnerId,
  ): Promise<SettingsSnapshotRuntimePreview> {
    return this.invokeFn("workspace_preview_settings_snapshot_runtime", {
      ...(targetRunnerId && { targetRunnerId }),
      snapshot,
    });
  }

  async workspaceSaveSettingsSnapshot(
    snapshot: SettingsSnapshotSaveInput,
    runtimeConfirmation?: string,
    targetRunnerId?: RunnerId,
  ): Promise<SettingsSnapshotSaveResult> {
    return this.invokeFn("workspace_save_settings_snapshot", {
      snapshot,
      ...(runtimeConfirmation !== undefined && { runtimeConfirmation }),
      ...(targetRunnerId && { targetRunnerId }),
    });
  }

  async modelSettingsRead(): Promise<ModelSettings> {
    return this.invokeFn("model_settings_read", undefined);
  }

  async modelSettingsUpdate(input: ModelSettingsUpdateInput): Promise<ModelSettingsUpdateResult> {
    return this.invokeFn("model_settings_update", modelSettingsUpdateInputSchema.parse(input));
  }

  async workspaceUpdateAgentModelFavorites(
    change: AgentModelFavoriteEdit,
  ): Promise<AgentModelFavorite[]> {
    return this.invokeFn("workspace_update_agent_model_favorites", {
      change: agentModelFavoriteEditSchema.parse(change),
    });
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
    return this.invokeFn("workspace_update_kanban_task_card_view", { taskCardView });
  }

  async workspaceUpdateSidebarSessionGrouping(
    grouping: SidebarSessionGrouping,
  ): Promise<SidebarSessionGrouping> {
    return this.invokeFn("workspace_update_sidebar_session_grouping", { grouping });
  }

  async workspaceDetectGithubRepository(
    scope: WorkspaceProviderScope,
  ): Promise<GitProviderRepository | null> {
    return this.invokeFn("workspace_detect_github_repository", providerTarget(scope));
  }

  async workspaceDetectAzureDevOpsRepository(
    scope: WorkspaceProviderScope,
  ): Promise<GitProviderRepository> {
    return this.invokeFn("workspace_detect_azure_devops_repository", providerTarget(scope));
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
    return this.invokeFn("workspace_get_git_provider_context", providerTarget(scope), options);
  }

  async workspaceStageLocalAttachment(
    input: LocalAttachmentStageInput,
  ): Promise<StagedLocalAttachment> {
    return this.invokeFn("workspace_stage_local_attachment", input);
  }

  async workspaceResolveLocalAttachmentPath(
    input: LocalAttachmentPathInput,
  ): Promise<StagedLocalAttachment> {
    return this.invokeFn("workspace_resolve_local_attachment_path", input);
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
    await this.invokeFn("set_theme", { theme });
  }
}
