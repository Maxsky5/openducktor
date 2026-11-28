import { z } from "zod";
import { AGENT_RUNTIME_QUERY_COMMAND_CONTRACTS } from "./agent-runtime-query-command-contracts";
import type { HostCommandName } from "./host-command-contracts";
import { agentChatHandoffResultSchema } from "./agent-chat-handoff-command-schemas";
import {
  agentGeneratedImageBatchResultSchema,
  agentGeneratedImageDescribeResultSchema,
  agentGeneratedImageReadResultSchema,
} from "./agent-image-generation-schemas";
import {
  agentMessageQueueManageResultSchema,
  agentMessageSubmitResultSchema,
} from "./agent-message-delivery-schemas";
import { runtimeDescriptorSchema } from "./agent-runtime-schemas";
import {
  agentSessionStartupResultSchema,
  agentWorkflowSessionForkResultSchema,
} from "./agent-session-control-schemas";
import {
  agentSessionContextUsageSchema,
  agentSessionLiveLoadDiffResultSchema,
  agentSessionLiveReadResultSchema,
  agentSessionLiveSnapshotEnvelopeSchema,
  agentSessionLiveSnapshotSchema,
} from "./agent-session-live-schemas";
import { autopilotRecoveryClaimResultSchema, autopilotStateSchema } from "./autopilot-schemas";
import {
  azureDevOpsConnectionStateSchema,
  azureDevOpsDeviceCodeSchema,
} from "./azure-devops-schemas";
import {
  browserAnnotationCaptureSchema,
  browserDevToolsOpenResponseSchema,
  browserEngineStateSchema,
  browserSitePermissionsResponseSchema,
  browserTabSummarySchema,
  browserTabsListResponseSchema,
} from "./browser-tab-schemas";
import {
  agentModelFavoritesSchema,
  appPlatformSchema,
  kanbanTaskCardViewSchema,
  repoConfigSchema,
  settingsSnapshotSchema,
  sidebarSessionGroupingSchema,
} from "./config-schemas";
import { taskArtifactSaveResultSchema } from "./external-task-sync-schemas";
import {
  directoryListingSchema,
  filesystemResolvedPathSchema,
  workspaceFileTreeRefreshResultSchema,
  workspaceFileTreeSchema,
  workspaceTextFileReadResultSchema,
  workspaceTextFileWriteResultSchema,
} from "./filesystem-schemas";
import {
  commitsAheadBehindSchema,
  fileDiffSchema,
  fileStatusSchema,
  gitBranchSchema,
  gitChangeSelectionResultSchema,
  gitCommitAllResultSchema,
  gitComparisonTargetSchema,
  gitConflictAbortResultSchema,
  gitCurrentBranchSchema,
  gitFetchRemoteResultSchema,
  gitHistoryPageSchema,
  gitLocalChangesSchema,
  gitProviderRepositorySchema,
  gitPullBranchResultSchema,
  gitPushBranchResultSchema,
  gitRebaseAbortResultSchema,
  gitRebaseBranchResultSchema,
  gitWorktreeStatusSchema,
  gitWorktreeSummarySchema,
  pullRequestSchema,
  repositoryGitProviderContextSchema,
  taskApprovalContextLoadResultSchema,
  taskPullRequestDetectResultSchema,
  workspaceRecordSchema,
} from "./git-schemas";
import {
  gitlabAccountSchema,
  gitlabAccountsListResultSchema,
  gitlabConnectionStatusSchema,
  gitlabDeviceCodeSchema,
  gitlabRepositorySchema,
  gitlabSignInPollResultSchema,
} from "./gitlab-schemas";
import {
  hostRuntimeSnapshotSchema,
  runtimeLifecycleImpactSchema,
  runtimeRestartResultSchema,
  settingsSnapshotRuntimePreviewSchema,
  settingsSnapshotSaveResultSchema,
} from "./host-runtime-schemas";
import {
  azureAreaPathsResultSchema,
  issueImageGetResultSchema,
  issueItemsImportResultSchema,
  issueItemsListResultSchema,
  sourceIssueSchema,
} from "./issue-import-schemas";
import { shortcutPreferencesSchema } from "./keyboard-shortcut-schemas";
import { localImageReadResultSchema } from "./local-image-schemas";
import { taskMetadataArtifactSchema, taskMetadataPayloadSchema } from "./metadata-schemas";
import { selectedNotificationSchema } from "./notification-stream-schemas";
import { sessionHtmlPreviewReadResultSchema } from "./odt-html-preview-schemas";
import { pullRequestReviewContextSchema } from "./pull-request-review-schemas";
import { repoPullRequestSyncResponseSchema } from "./pull-request-sync-schemas";
import {
  gitCheckSchema,
  pathCheckSchema,
  runtimeExecutableCheckSchema,
  runtimeInstanceSummarySchema,
  taskStoreCheckSchema,
  taskWorktreeSummarySchema,
} from "./run-schemas";
import { agentSessionRecordSchema, taskAgentSessionsSchema } from "./session-schemas";
import { systemOpenInToolInfoSchema } from "./system-open-schemas";
import {
  artifactDeleteResultSchema,
  artifactReadResultSchema,
  artifactSaveResultSchema,
  taskArtifactCollectionSchema,
} from "./task-artifact-schemas";
import { taskAssetStageResultSchema } from "./task-asset-schemas";
import { taskMergeStatusSnapshotSchema } from "./task-merge-status-schemas";
import {
  taskCardSchema,
  taskDirectMergeResultSchema,
  taskStopImpactSchema,
  taskWorktreeCleanupImpactSchema,
  taskWorktreeOwnersSchema,
} from "./task-schemas";
import {
  terminalCloseResponseSchema,
  terminalCreateResponseSchema,
  terminalListResponseSchema,
  terminalPreparePathInputResponseSchema,
  terminalRestartResponseSchema,
} from "./terminal-schemas";
import { usageReportSchema } from "./usage-schemas";
import { workflowCatalogSchema, workspaceWorkflowContextSchema } from "./workflow-client-schemas";
import { workflowLaunchResultSchema } from "./workflow-launch-schemas";
import {
  workflowDocumentViewSchema,
  workflowDraftDiscardResultSchema,
  workflowExportSchema,
  workflowIdResultSchema,
  workflowImportPreviewSchema,
  workflowLibrarySchema,
  workflowPublishResultSchema,
  workflowRoleImpactSchema,
  workflowRoleSaveResultSchema,
  workflowTaskMoveGroupsSchema,
  workflowTaskUseSchema,
  workflowTasksMoveResultSchema,
  workflowVersionListSchema,
} from "./workflow-library-schemas";
import {
  workspaceCatalogSchema,
  workspacePathResolutionSchema,
  workspaceRemovalCommandResultSchema,
} from "./workspace-lifecycle-schemas";
import {
  workspaceProcessListSchema,
  workspaceProcessStopResponseSchema,
} from "./workspace-process-schemas";
import {
  workspaceProviderSetupDetectionSchema,
  workspaceProviderSetupGithubSchema,
  workspaceProviderSetupProgressReadSchema,
  workspaceProviderSetupProgressSchema,
  workspaceProviderSetupSessionSchema,
  workspaceProviderSetupStatusSchema,
  workspaceProviderSetupTargetBranchesSchema,
} from "./workspace-provider-setup-schemas";
import {
  workspaceSessionExternalListResultSchema,
  workspaceSessionForkResultSchema,
  workspaceSessionImportResultSchema,
  workspaceSessionStartResultSchema,
  workspaceSessionWorktreesListResultSchema,
} from "./workspace-session-command-schemas";
import { workspaceSessionLaunchResultSchema } from "./workspace-session-launch-schemas";
import {
  customAgentRoleSchema,
  workspaceSessionArchivePreviewSchema,
  workspaceSessionSchema,
} from "./workspace-session-schemas";

/** A command that answers with no value. */
const voidResultSchema = z.union([z.undefined(), z.null()]).transform((): undefined => undefined);
/** A command that answers whether it ran its work. */
const okResultSchema = z.object({ ok: z.boolean() });
/** A canonical path. */
const canonicalPathSchema = z.string().min(1);
/** A local attachment that the host staged. */
const stagedLocalAttachmentSchema = z.object({
  path: z.string().refine((path) => path.trim().length > 0),
});
export type StagedLocalAttachment = z.output<typeof stagedLocalAttachmentSchema>;

/**
 * The result of each host command, as a client reads it. Every command has one entry, so a new
 * command cannot skip its result contract. The remote protocol guard compares these schemas with
 * the baseline of the protocol version.
 */
export const HOST_COMMAND_RESULT_SCHEMAS = {
  agent_chat_handoff_check: agentChatHandoffResultSchema,
  agent_chat_handoff_send: agentChatHandoffResultSchema,
  agent_runtime_claude_tool_catalog:
    AGENT_RUNTIME_QUERY_COMMAND_CONTRACTS.claudeToolCatalog.responseSchema,
  agent_runtime_file_status: AGENT_RUNTIME_QUERY_COMMAND_CONTRACTS.fileStatus.responseSchema,
  agent_runtime_generate_text: AGENT_RUNTIME_QUERY_COMMAND_CONTRACTS.generateText.responseSchema,
  agent_runtime_load_catalog: AGENT_RUNTIME_QUERY_COMMAND_CONTRACTS.loadCatalog.responseSchema,
  agent_runtime_load_session_diff:
    AGENT_RUNTIME_QUERY_COMMAND_CONTRACTS.loadSessionDiff.responseSchema,
  agent_runtime_load_session_history:
    AGENT_RUNTIME_QUERY_COMMAND_CONTRACTS.loadSessionHistory.responseSchema,
  agent_runtime_load_session_todos:
    AGENT_RUNTIME_QUERY_COMMAND_CONTRACTS.loadSessionTodos.responseSchema,
  agent_runtime_load_session_tool_part:
    AGENT_RUNTIME_QUERY_COMMAND_CONTRACTS.loadSessionToolPart.responseSchema,
  agent_runtime_preview_models: AGENT_RUNTIME_QUERY_COMMAND_CONTRACTS.previewModels.responseSchema,
  agent_runtime_search_files: AGENT_RUNTIME_QUERY_COMMAND_CONTRACTS.searchFiles.responseSchema,
  agent_session_background_task_stop: voidResultSchema,
  agent_session_begin_generated_image_batch: agentGeneratedImageBatchResultSchema,
  agent_session_control_fork: agentSessionStartupResultSchema,
  agent_session_control_release: voidResultSchema,
  agent_session_control_resume: agentSessionStartupResultSchema,
  agent_session_control_start: agentSessionStartupResultSchema,
  agent_session_control_stop: voidResultSchema,
  agent_session_control_update_model: voidResultSchema,
  agent_session_delete: z.boolean(),
  agent_session_describe_generated_images: agentGeneratedImageDescribeResultSchema,
  agent_session_goal_control: voidResultSchema,
  agent_session_live_allow_denied_action: voidResultSchema,
  agent_session_live_attach: agentSessionLiveSnapshotEnvelopeSchema,
  agent_session_live_list: z.array(agentSessionLiveSnapshotSchema),
  agent_session_live_load_context: agentSessionContextUsageSchema.nullable(),
  agent_session_live_load_diff: agentSessionLiveLoadDiffResultSchema,
  agent_session_live_read: agentSessionLiveReadResultSchema,
  agent_session_live_refresh: voidResultSchema,
  agent_session_live_reply_approval: voidResultSchema,
  agent_session_live_reply_question: voidResultSchema,
  agent_session_message_queue_manage: agentMessageQueueManageResultSchema,
  agent_session_message_submit: agentMessageSubmitResultSchema,
  agent_session_read_generated_image: agentGeneratedImageReadResultSchema,
  agent_session_release_generated_image_batch: voidResultSchema,
  agent_session_stop: okResultSchema,
  agent_session_usage_limit_auto_resume_cancel: voidResultSchema,
  agent_session_workflow_fork: agentWorkflowSessionForkResultSchema,
  agent_session_workflow_launch: workflowLaunchResultSchema,
  agent_session_workflow_start: agentSessionStartupResultSchema,
  agent_sessions_list: z.array(agentSessionRecordSchema),
  agent_sessions_list_for_tasks: z.array(taskAgentSessionsSchema),
  autopilot_recovery_claim: autopilotRecoveryClaimResultSchema,
  autopilot_state_read: autopilotStateSchema,
  azure_area_paths_list: azureAreaPathsResultSchema,
  browser_annotation_capture: browserAnnotationCaptureSchema,
  browser_devtools_open: browserDevToolsOpenResponseSchema,
  browser_download_reveal: voidResultSchema,
  browser_picker_set: voidResultSchema,
  browser_popup_window_show: voidResultSchema,
  browser_prompt_answer: voidResultSchema,
  browser_site_permissions_read: browserSitePermissionsResponseSchema,
  browser_site_permissions_reset: voidResultSchema,
  browser_state_read: browserEngineStateSchema,
  browser_tab_close: voidResultSchema,
  browser_tab_frame_state: voidResultSchema,
  browser_tab_navigate: voidResultSchema,
  browser_tab_open: browserTabSummarySchema,
  browser_tab_set_shared: browserTabSummarySchema,
  browser_tab_start: browserTabSummarySchema,
  browser_tabs_list: browserTabsListResponseSchema,
  custom_agent_role_create: customAgentRoleSchema,
  custom_agent_role_delete: voidResultSchema,
  custom_agent_role_list: z.array(customAgentRoleSchema),
  custom_agent_role_update: customAgentRoleSchema,
  filesystem_list_directory: directoryListingSchema,
  filesystem_list_tree: workspaceFileTreeSchema,
  filesystem_read_text_file: workspaceTextFileReadResultSchema,
  filesystem_refresh_tree: workspaceFileTreeRefreshResultSchema,
  filesystem_resolve_path: filesystemResolvedPathSchema,
  filesystem_write_text_file: workspaceTextFileWriteResultSchema,
  git_abort_conflict: gitConflictAbortResultSchema,
  git_canonicalize_path: canonicalPathSchema,
  git_change_selection: gitChangeSelectionResultSchema,
  git_check: gitCheckSchema,
  git_commit_all: gitCommitAllResultSchema,
  git_commit_staged: gitCommitAllResultSchema,
  git_commits_ahead_behind: commitsAheadBehindSchema,
  git_comparison_target_get: gitComparisonTargetSchema,
  git_create_worktree: gitWorktreeSummarySchema,
  git_fetch_remote: gitFetchRemoteResultSchema,
  git_get_branches: z.array(gitBranchSchema),
  git_get_current_branch: gitCurrentBranchSchema,
  git_get_diff: z.array(fileDiffSchema),
  git_get_history_page: gitHistoryPageSchema,
  git_get_local_changes: gitLocalChangesSchema,
  git_get_status: z.array(fileStatusSchema),
  git_get_worktree_status: gitWorktreeStatusSchema,
  git_pull_branch: gitPullBranchResultSchema,
  git_push_branch: gitPushBranchResultSchema,
  git_rebase_abort: gitRebaseAbortResultSchema,
  git_rebase_branch: gitRebaseBranchResultSchema,
  git_remove_worktree: okResultSchema,
  git_switch_branch: gitCurrentBranchSchema,
  gitlab_account_add_token: gitlabAccountSchema,
  gitlab_accounts_list: gitlabAccountsListResultSchema,
  gitlab_connection_status: gitlabConnectionStatusSchema,
  gitlab_sign_in_poll: gitlabSignInPollResultSchema,
  gitlab_sign_in_start: gitlabDeviceCodeSchema,
  issue_image_get: issueImageGetResultSchema,
  issue_item_get: sourceIssueSchema,
  issue_items_import: issueItemsImportResultSchema,
  issue_items_list: issueItemsListResultSchema,
  local_image_read: localImageReadResultSchema,
  notification_publish_action: selectedNotificationSchema,
  open_external_url: okResultSchema,
  path_check: pathCheckSchema,
  pull_request_review_context_get: pullRequestReviewContextSchema,
  repo_pull_request_sync: repoPullRequestSyncResponseSchema,
  runtime_definitions_list: z.array(runtimeDescriptorSchema),
  runtime_executables_check: runtimeExecutableCheckSchema,
  runtime_require: runtimeInstanceSummarySchema,
  runtime_restart: runtimeRestartResultSchema,
  runtime_restart_impact: runtimeLifecycleImpactSchema,
  runtime_status: hostRuntimeSnapshotSchema,
  session_html_preview_read: sessionHtmlPreviewReadResultSchema,
  set_theme: voidResultSchema,
  system_get_platform: appPlatformSchema,
  system_list_open_in_tools: z.array(systemOpenInToolInfoSchema),
  system_open_directory_in_tool: okResultSchema,
  task_apply_event: taskCardSchema,
  task_approval_context_get: taskApprovalContextLoadResultSchema,
  task_artifact_create: artifactSaveResultSchema,
  task_artifact_delete: artifactDeleteResultSchema,
  task_artifact_read: artifactReadResultSchema,
  task_artifact_rename: artifactSaveResultSchema,
  task_artifact_replace: artifactSaveResultSchema,
  task_artifacts_list: taskArtifactCollectionSchema,
  task_asset_discard_staged: voidResultSchema,
  task_asset_stage: taskAssetStageResultSchema,
  task_close: taskCardSchema,
  task_create: taskCardSchema,
  task_delete: okResultSchema,
  task_direct_merge: taskDirectMergeResultSchema,
  task_direct_merge_complete: taskCardSchema,
  task_ids_list: z.array(z.string()),
  task_merge_status_check: taskMergeStatusSnapshotSchema,
  task_merge_status_get: taskMergeStatusSnapshotSchema,
  task_metadata_get: taskMetadataPayloadSchema,
  task_pull_request_detect: taskPullRequestDetectResultSchema,
  task_pull_request_link_merged: taskCardSchema,
  task_pull_request_unlink: z.boolean(),
  task_pull_request_upsert: pullRequestSchema,
  task_reset: taskCardSchema,
  task_stop_impact_get: taskStopImpactSchema,
  task_store_check: taskStoreCheckSchema,
  task_update: taskCardSchema,
  task_worktree_cleanup_impact_get: taskWorktreeCleanupImpactSchema,
  task_worktree_get: taskWorktreeSummarySchema.nullable(),
  task_worktree_owners_get: taskWorktreeOwnersSchema,
  task_worktree_remove: voidResultSchema,
  tasks_list: z.array(taskCardSchema),
  tasks_list_all: z.array(taskCardSchema),
  terminal_close: terminalCloseResponseSchema,
  terminal_create: terminalCreateResponseSchema,
  terminal_list: terminalListResponseSchema,
  terminal_prepare_path_input: terminalPreparePathInputResponseSchema,
  terminal_restart: terminalRestartResponseSchema,
  terminal_run_action: terminalCreateResponseSchema,
  usage_report_read: usageReportSchema,
  workflow_artifact_get: taskMetadataArtifactSchema,
  workflow_artifact_save: taskArtifactSaveResultSchema,
  workflow_availability_set: voidResultSchema,
  workflow_catalog_get: workflowCatalogSchema,
  workflow_create: workflowIdResultSchema,
  workflow_default_set: voidResultSchema,
  workflow_delete: voidResultSchema,
  workflow_document_get: workflowDocumentViewSchema,
  workflow_draft_discard: workflowDraftDiscardResultSchema,
  workflow_draft_save: workflowIdResultSchema,
  workflow_export: workflowExportSchema,
  workflow_import_commit: workflowIdResultSchema,
  workflow_import_preview: workflowImportPreviewSchema,
  workflow_library_list: workflowLibrarySchema,
  workflow_publish: workflowPublishResultSchema,
  workflow_role_delete: voidResultSchema,
  workflow_role_impact_get: workflowRoleImpactSchema,
  workflow_role_save: workflowRoleSaveResultSchema,
  workflow_task_moves_get: workflowTaskMoveGroupsSchema,
  workflow_task_use_get: workflowTaskUseSchema,
  workflow_tasks_move: workflowTasksMoveResultSchema,
  workflow_versions_list: workflowVersionListSchema,
  workspace_apply_agent_studio_state_action: repoConfigSchema,
  workspace_cancel_azure_devops_sign_in: voidResultSchema,
  workspace_catalog_get: workspaceCatalogSchema,
  workspace_close: workspaceCatalogSchema,
  workspace_detect_azure_devops_repository: gitProviderRepositorySchema,
  workspace_detect_github_repository: gitProviderRepositorySchema.nullable(),
  workspace_detect_gitlab_repository: gitlabRepositorySchema,
  workspace_disconnect_azure_devops: voidResultSchema,
  workspace_get_azure_devops_connection: azureDevOpsConnectionStateSchema,
  workspace_get_git_provider_context: repositoryGitProviderContextSchema,
  workspace_get_keyboard_shortcuts: shortcutPreferencesSchema,
  workspace_get_repo_config: repoConfigSchema,
  workspace_get_settings_snapshot: settingsSnapshotSchema,
  workspace_list: z.array(workspaceRecordSchema),
  workspace_preview_settings_snapshot_runtime: settingsSnapshotRuntimePreviewSchema,
  workspace_process_stop: workspaceProcessStopResponseSchema,
  workspace_processes_list: workspaceProcessListSchema,
  workspace_provider_setup_areas: z.array(z.string()),
  workspace_provider_setup_begin: workspaceProviderSetupSessionSchema,
  workspace_provider_setup_cancel_sign_in: voidResultSchema,
  workspace_provider_setup_commit: workspaceProviderSetupProgressSchema,
  workspace_provider_setup_detect: workspaceProviderSetupDetectionSchema,
  workspace_provider_setup_discard: voidResultSchema,
  workspace_provider_setup_disconnect: voidResultSchema,
  workspace_provider_setup_github: workspaceProviderSetupGithubSchema,
  workspace_provider_setup_pat: azureDevOpsConnectionStateSchema,
  workspace_provider_setup_progress: workspaceProviderSetupProgressReadSchema,
  workspace_provider_setup_set: workspaceProviderSetupSessionSchema,
  workspace_provider_setup_sign_in: azureDevOpsDeviceCodeSchema,
  workspace_provider_setup_status: workspaceProviderSetupStatusSchema,
  workspace_provider_setup_target_branches: workspaceProviderSetupTargetBranchesSchema,
  workspace_remove: workspaceRemovalCommandResultSchema,
  workspace_reopen: workspaceCatalogSchema,
  workspace_reorder: z.array(workspaceRecordSchema),
  workspace_replace_agent_studio_state: repoConfigSchema,
  workspace_replace_azure_devops_pat: azureDevOpsConnectionStateSchema,
  workspace_resolve_local_attachment_path: stagedLocalAttachmentSchema,
  workspace_resolve_path: workspacePathResolutionSchema,
  workspace_save_keyboard_shortcuts: shortcutPreferencesSchema,
  workspace_save_settings_snapshot: settingsSnapshotSaveResultSchema,
  workspace_select: workspaceRecordSchema,
  workspace_session_archive: workspaceSessionSchema,
  workspace_session_archive_preview: workspaceSessionArchivePreviewSchema,
  workspace_session_external_list: workspaceSessionExternalListResultSchema,
  workspace_session_external_release: z.boolean(),
  workspace_session_fork: workspaceSessionForkResultSchema,
  workspace_session_get: workspaceSessionSchema,
  workspace_session_ids_list: z.array(z.string()),
  workspace_session_import: workspaceSessionImportResultSchema,
  workspace_session_launch: workspaceSessionLaunchResultSchema,
  workspace_session_list_active: z.array(workspaceSessionSchema),
  workspace_session_list_archived: z.array(workspaceSessionSchema),
  workspace_session_rename: workspaceSessionSchema,
  workspace_session_restore: workspaceSessionSchema,
  workspace_session_set_draft_model: workspaceSessionSchema,
  workspace_session_set_target_branch: workspaceSessionSchema,
  workspace_session_start: workspaceSessionStartResultSchema,
  workspace_session_worktrees_list: workspaceSessionWorktreesListResultSchema,
  workspace_stage_local_attachment: stagedLocalAttachmentSchema,
  workspace_start_azure_devops_sign_in: azureDevOpsDeviceCodeSchema,
  workspace_update_agent_model_favorites: agentModelFavoritesSchema,
  workspace_update_kanban_task_card_view: kanbanTaskCardViewSchema,
  workspace_update_sidebar_session_grouping: sidebarSessionGroupingSchema,
  workspace_workflow_get: workspaceWorkflowContextSchema,
} as const satisfies Record<HostCommandName, z.ZodType>;

/** The result of host command `Command`. */
export type HostCommandResult<Command extends HostCommandName> = z.output<
  (typeof HOST_COMMAND_RESULT_SCHEMAS)[Command]
>;
