import {
  workspaceSessionExternalListInputSchema,
  workspaceSessionExternalReleaseInputSchema,
  workspaceSessionImportInputSchema,
} from "./workspace-session-command-schemas";
import { z } from "zod";
import { subagentStopSchema, subagentResultResendSchema } from "./managed-subagent-schemas";
import { AGENT_ASSET_COMMAND_CONTRACTS } from "./agent-asset-schemas";
import { AGENT_RUNTIME_QUERY_COMMAND_CONTRACTS } from "./agent-runtime-query-command-contracts";
import type { HostCommandName } from "./host-command-contracts";
import { SESSION_MCP_COMMAND_CONTRACTS } from "./session-mcp-schemas";
import {
  agentGeneratedImageBatchInputSchema,
  agentGeneratedImageBatchReleaseInputSchema,
  agentGeneratedImageDescribeInputSchema,
  agentGeneratedImageReadInputSchema,
} from "./agent-image-generation-schemas";
import {
  agentMessageQueueManageInputSchema,
  agentMessageSubmitInputSchema,
} from "./agent-message-delivery-schemas";
import {
  agentRepositorySessionStartInputSchema,
  agentSessionBackgroundTaskStopInputSchema,
  agentSessionControlForkInputSchema,
  agentSessionControlReleaseInputSchema,
  agentSessionControlStopInputSchema,
  agentSessionControlUpdateModelInputSchema,
  agentSessionGoalControlInputSchema,
  agentSessionResumeIntentSchema,
  agentSessionUsageLimitAutoResumeCancelInputSchema,
  agentWorkflowSessionForkInputSchema,
  agentWorkflowSessionStartInputSchema,
} from "./agent-session-control-schemas";
import {
  agentSessionLiveAllowDeniedActionInputSchema,
  agentSessionLiveAttachInputSchema,
  agentSessionLiveListInputSchema,
  agentSessionLiveLoadContextInputSchema,
  agentSessionLiveLoadDiffInputSchema,
  agentSessionLiveReadInputSchema,
  agentSessionLiveRefreshInputSchema,
  agentSessionLiveReplyApprovalInputSchema,
  agentSessionLiveReplyQuestionInputSchema,
} from "./agent-session-live-schemas";
import {
  browserAnnotationCaptureRequestSchema,
  browserPickerSetRequestSchema,
  browserPromptAnswerRequestSchema,
  browserSitePermissionsRequestSchema,
  browserSitePermissionsResetRequestSchema,
  browserTabFrameStateRequestSchema,
  browserTabNavigateRequestSchema,
  browserTabOpenRequestSchema,
  browserTabSetSharedRequestSchema,
  browserTabSetViewportRequestSchema,
  browserTabStartRequestSchema,
  runnerBrowserDownloadRefSchema,
  runnerBrowserTabRefSchema,
} from "./browser-tab-schemas";
import {
  filesystemListDirectoryInputSchema,
  filesystemResolvePathInputSchema,
  localAttachmentPathInputSchema,
  localAttachmentStageInputSchema,
  workspaceFileTreeInputSchema,
  workspaceFileDownloadInputSchema,
  workspaceFileTreeRefreshInputSchema,
  workspaceTextFileReadInputSchema,
  workspaceTextFileWriteInputSchema,
} from "./filesystem-schemas";
import {
  gitChangeSelectionRequestSchema,
  gitCommitAllRequestSchema,
  gitCommitStagedRequestSchema,
  gitConflictAbortRequestSchema,
  gitDiffScopeSchema,
  gitFetchRemoteRequestSchema,
  gitHistoryPageRequestSchema,
  gitFilePatchRequestSchema,
  gitLocalChangesRequestSchema,
  gitPullBranchRequestSchema,
  gitReadContextSchema,
  gitRebaseAbortRequestSchema,
  gitRebaseBranchRequestSchema,
  gitTargetBranchSchema,
} from "./git-schemas";
import { runtimeKindInputSchema, runtimeRestartInputSchema } from "./host-runtime-schemas";
import { agentSessionStopTargetSchema } from "./session-schemas";
import { localImageReadInputSchema } from "./local-image-schemas";
import { sessionHtmlPreviewReadRequestSchema } from "./odt-html-preview-schemas";
import { pathCheckInputSchema, runtimeExecutableCheckInputSchema } from "./run-schemas";
import { runnerCommandEnvelopeSchema, runnerRefSchema } from "./runner-id-schemas";
import {
  openExternalUrlInputSchema,
  systemListOpenInToolsRequestSchema,
  systemOpenDirectoryInToolRequestSchema,
  systemOpenFileRequestSchema,
} from "./system-open-schemas";
import {
  terminalCloseRequestSchema,
  terminalCreateRequestSchema,
  terminalListRequestSchema,
  terminalPreparePathInputRequestSchema,
  terminalRestartRequestSchema,
  terminalRunActionRequestSchema,
} from "./terminal-schemas";
import { workflowLaunchRequestSchema } from "./workflow-launch-schemas";
import { workspaceSessionLaunchRequestSchema } from "./workspace-session-launch-schemas";
import {
  sharedRepoSettingsSaveInputSchema,
  sharedRepoSettingsTrustInputSchema,
} from "./shared-repo-settings-schemas";
import { workflowLibraryInputSchemas } from "./workflow-library-schemas";
import { workspaceResolvePathInputSchema } from "./workspace-lifecycle-schemas";
import { workspaceProcessStopRequestSchema } from "./workspace-process-schemas";
import {
  workspaceProviderSetupBeginSchema,
  workspaceCheckoutAttachSchema,
} from "./workspace-provider-setup-schemas";
import { workspaceSessionDraftRefInputSchema } from "./workspace-session-command-schemas";
import { workspaceIdSchema } from "./workspace-id-schemas";

/** The input of a runner command whose command input is in `input`. */
const envelopeOf = <Input extends z.ZodType>(input: Input) =>
  runnerCommandEnvelopeSchema.extend({ input });

/** A workspace checkout of a runner, or a folder in it. */
const gitScopeInputSchema = runnerRefSchema.extend({
  workspaceId: workspaceIdSchema,
  workingDir: z.string().nullable().optional(),
  readContext: gitReadContextSchema.optional(),
});
const workspaceRefInputSchema = runnerRefSchema.extend({ workspaceId: workspaceIdSchema });

/**
 * The contract input of each client command that runs on a runner: the schema of its top-level
 * args. It is the one list of the runner commands. A runner reads a relayed command with it, so it
 * skips a field of a newer server.
 */
export const RUNNER_COMMAND_INPUT_SCHEMAS = {
  agent_asset_delete: envelopeOf(AGENT_ASSET_COMMAND_CONTRACTS.delete.inputSchema),
  agent_asset_mcp_sign_in: envelopeOf(AGENT_ASSET_COMMAND_CONTRACTS.mcpSignIn.inputSchema),
  agent_asset_mcp_sign_in_result: envelopeOf(
    AGENT_ASSET_COMMAND_CONTRACTS.mcpSignInResult.inputSchema,
  ),
  agent_asset_save: envelopeOf(AGENT_ASSET_COMMAND_CONTRACTS.save.inputSchema),
  agent_asset_set_enabled: envelopeOf(AGENT_ASSET_COMMAND_CONTRACTS.setEnabled.inputSchema),
  agent_assets_list: envelopeOf(AGENT_ASSET_COMMAND_CONTRACTS.list.inputSchema),
  agent_assets_mcp_connections: envelopeOf(
    AGENT_ASSET_COMMAND_CONTRACTS.mcpConnections.inputSchema,
  ),
  agent_runtime_claude_tool_catalog: envelopeOf(
    AGENT_RUNTIME_QUERY_COMMAND_CONTRACTS.claudeToolCatalog.inputSchema,
  ),
  agent_runtime_file_status: envelopeOf(
    AGENT_RUNTIME_QUERY_COMMAND_CONTRACTS.fileStatus.inputSchema,
  ),
  agent_runtime_generate_text: envelopeOf(
    AGENT_RUNTIME_QUERY_COMMAND_CONTRACTS.generateText.inputSchema,
  ),
  agent_runtime_load_catalog: envelopeOf(
    AGENT_RUNTIME_QUERY_COMMAND_CONTRACTS.loadCatalog.inputSchema,
  ),
  agent_runtime_load_session_diff: envelopeOf(
    AGENT_RUNTIME_QUERY_COMMAND_CONTRACTS.loadSessionDiff.inputSchema,
  ),
  agent_runtime_load_session_history: envelopeOf(
    AGENT_RUNTIME_QUERY_COMMAND_CONTRACTS.loadSessionHistory.inputSchema,
  ),
  agent_runtime_load_session_history_page: envelopeOf(
    AGENT_RUNTIME_QUERY_COMMAND_CONTRACTS.loadSessionHistoryPage.inputSchema,
  ),
  agent_runtime_load_session_mcp_servers: envelopeOf(
    AGENT_RUNTIME_QUERY_COMMAND_CONTRACTS.loadSessionMcpServers.inputSchema,
  ),
  agent_runtime_load_session_todos: envelopeOf(
    AGENT_RUNTIME_QUERY_COMMAND_CONTRACTS.loadSessionTodos.inputSchema,
  ),
  agent_runtime_load_session_tool_part: envelopeOf(
    AGENT_RUNTIME_QUERY_COMMAND_CONTRACTS.loadSessionToolPart.inputSchema,
  ),
  agent_runtime_preview_models: envelopeOf(
    AGENT_RUNTIME_QUERY_COMMAND_CONTRACTS.previewModels.inputSchema,
  ),
  agent_runtime_search_files: envelopeOf(
    AGENT_RUNTIME_QUERY_COMMAND_CONTRACTS.searchFiles.inputSchema,
  ),
  agent_session_background_task_stop: agentSessionBackgroundTaskStopInputSchema,
  agent_session_begin_generated_image_batch: agentGeneratedImageBatchInputSchema,
  agent_session_control_fork: agentSessionControlForkInputSchema,
  agent_session_control_release: agentSessionControlReleaseInputSchema,
  agent_session_control_resume: agentSessionResumeIntentSchema,
  agent_session_control_start: agentRepositorySessionStartInputSchema,
  agent_session_control_stop: agentSessionControlStopInputSchema,
  agent_session_control_update_model: agentSessionControlUpdateModelInputSchema,
  agent_session_describe_generated_images: agentGeneratedImageDescribeInputSchema,
  agent_session_goal_control: agentSessionGoalControlInputSchema,
  agent_session_live_allow_denied_action: agentSessionLiveAllowDeniedActionInputSchema,
  agent_session_live_attach: agentSessionLiveAttachInputSchema,
  agent_session_live_list: agentSessionLiveListInputSchema,
  agent_session_live_load_context: agentSessionLiveLoadContextInputSchema,
  agent_session_live_load_diff: agentSessionLiveLoadDiffInputSchema,
  agent_session_live_read: agentSessionLiveReadInputSchema,
  agent_session_live_refresh: agentSessionLiveRefreshInputSchema,
  agent_session_live_reply_approval: agentSessionLiveReplyApprovalInputSchema,
  agent_session_live_reply_question: agentSessionLiveReplyQuestionInputSchema,
  agent_session_message_queue_manage: agentMessageQueueManageInputSchema,
  agent_session_message_submit: agentMessageSubmitInputSchema,
  agent_session_read_generated_image: agentGeneratedImageReadInputSchema,
  agent_session_release_generated_image_batch: agentGeneratedImageBatchReleaseInputSchema,
  agent_session_usage_limit_auto_resume_cancel: agentSessionUsageLimitAutoResumeCancelInputSchema,
  agent_session_workflow_fork: agentWorkflowSessionForkInputSchema,
  agent_session_workflow_start: agentWorkflowSessionStartInputSchema,
  browser_annotation_capture: browserAnnotationCaptureRequestSchema,
  browser_devtools_open: runnerBrowserTabRefSchema,
  browser_download_reveal: runnerBrowserDownloadRefSchema,
  browser_picker_set: browserPickerSetRequestSchema,
  browser_popup_window_show: runnerBrowserTabRefSchema,
  browser_prompt_answer: browserPromptAnswerRequestSchema,
  browser_site_permissions_read: browserSitePermissionsRequestSchema,
  browser_site_permissions_reset: browserSitePermissionsResetRequestSchema,
  browser_state_read: runnerRefSchema,
  browser_tab_close: runnerBrowserTabRefSchema,
  browser_tab_frame_state: browserTabFrameStateRequestSchema,
  browser_tab_navigate: browserTabNavigateRequestSchema,
  browser_tab_open: browserTabOpenRequestSchema,
  browser_tab_set_shared: browserTabSetSharedRequestSchema,
  browser_tab_set_viewport: browserTabSetViewportRequestSchema,
  browser_tab_start: browserTabStartRequestSchema,
  browser_tabs_list: runnerRefSchema,
  filesystem_list_directory: filesystemListDirectoryInputSchema,
  filesystem_list_tree: workspaceFileTreeInputSchema,
  filesystem_prepare_file_download: workspaceFileDownloadInputSchema,
  filesystem_read_text_file: workspaceTextFileReadInputSchema,
  filesystem_refresh_tree: workspaceFileTreeRefreshInputSchema,
  filesystem_resolve_path: filesystemResolvePathInputSchema,
  filesystem_write_text_file: workspaceTextFileWriteInputSchema,
  agent_session_stop: runnerRefSchema.extend({ request: agentSessionStopTargetSchema }),
  git_abort_conflict: gitConflictAbortRequestSchema,
  git_cancel_clone: runnerRefSchema.extend({ destination: z.string().trim().min(1) }),
  git_canonicalize_path: runnerRefSchema.extend({ repoPath: z.string() }),
  git_commit_all: gitCommitAllRequestSchema,
  git_commits_ahead_behind: gitScopeInputSchema.extend({ targetBranch: z.string() }),
  git_comparison_target_get: gitScopeInputSchema.extend({ target: gitTargetBranchSchema }),
  git_create_worktree: workspaceRefInputSchema.extend({
    worktreePath: z.string(),
    branch: z.string(),
    createBranch: z.boolean().optional(),
  }),
  git_get_branches: gitScopeInputSchema,
  git_get_current_branch: gitScopeInputSchema,
  git_get_diff: gitScopeInputSchema.extend({ targetBranch: z.string().nullable().optional() }),
  git_get_status: gitScopeInputSchema,
  git_get_worktree_status: gitScopeInputSchema.extend({
    targetBranch: z.string(),
    diffScope: gitDiffScopeSchema.nullable().optional(),
  }),
  git_pull_branch: gitPullBranchRequestSchema,
  git_push_branch: gitScopeInputSchema.extend({
    branch: z.string(),
    remote: z.string().nullable().optional(),
    setUpstream: z.boolean().optional(),
    forceWithLease: z.boolean().optional(),
  }),
  git_rebase_abort: gitRebaseAbortRequestSchema,
  git_rebase_branch: gitRebaseBranchRequestSchema,
  git_remove_worktree: workspaceRefInputSchema.extend({
    worktreePath: z.string(),
    force: z.boolean().optional(),
  }),
  git_switch_branch: workspaceRefInputSchema.extend({
    branch: z.string(),
    create: z.boolean().optional(),
  }),
  git_change_selection: gitChangeSelectionRequestSchema,
  git_check: runnerRefSchema,
  git_commit_staged: gitCommitStagedRequestSchema,
  git_fetch_remote: gitFetchRemoteRequestSchema,
  git_get_history_page: gitHistoryPageRequestSchema,
  git_get_file_patch: gitFilePatchRequestSchema,
  git_get_local_changes: gitLocalChangesRequestSchema,
  local_image_read: localImageReadInputSchema,
  open_external_url: openExternalUrlInputSchema,
  path_check: pathCheckInputSchema,
  runtime_executables_check: runtimeExecutableCheckInputSchema,
  runtime_require: runtimeKindInputSchema,
  runtime_restart: runtimeRestartInputSchema,
  runtime_restart_impact: runtimeKindInputSchema,
  runtime_status: runnerRefSchema,
  session_html_preview_read: sessionHtmlPreviewReadRequestSchema,
  session_mcp_options: envelopeOf(SESSION_MCP_COMMAND_CONTRACTS.options.inputSchema),
  subagent_stop: subagentStopSchema,
  subagent_result_resend: subagentResultResendSchema,
  system_get_platform: runnerRefSchema,
  system_list_open_in_tools: systemListOpenInToolsRequestSchema,
  system_open_directory_in_tool: systemOpenDirectoryInToolRequestSchema,
  system_open_file: systemOpenFileRequestSchema,
  terminal_close: terminalCloseRequestSchema,
  terminal_create: terminalCreateRequestSchema,
  terminal_list: terminalListRequestSchema,
  terminal_prepare_path_input: terminalPreparePathInputRequestSchema,
  terminal_restart: terminalRestartRequestSchema,
  terminal_run_action: terminalRunActionRequestSchema,
  usage_sources_list: runnerRefSchema,
  agent_session_workflow_launch: workflowLaunchRequestSchema,
  workspace_session_worktrees_list: workspaceRefInputSchema,
  workspace_session_external_list: workspaceSessionExternalListInputSchema,
  workspace_session_external_release: workspaceSessionExternalReleaseInputSchema,
  workspace_session_import: workspaceSessionImportInputSchema,
  workspace_session_launch: workspaceSessionLaunchRequestSchema,
  workspace_checkout_attach: workspaceCheckoutAttachSchema,
  workspace_get_shared_repo_settings: workspaceRefInputSchema,
  workspace_save_shared_repo_settings: sharedRepoSettingsSaveInputSchema,
  workspace_set_shared_repo_settings_trust: sharedRepoSettingsTrustInputSchema,
  workflow_repository_remove: workflowLibraryInputSchemas.workflow_repository_remove,
  workflow_repository_save: workflowLibraryInputSchemas.workflow_repository_save,
  workspace_process_stop: workspaceProcessStopRequestSchema,
  workspace_processes_list: runnerRefSchema,
  workspace_provider_setup_begin: workspaceProviderSetupBeginSchema,
  workspace_resolve_local_attachment_path: localAttachmentPathInputSchema,
  workspace_resolve_path: workspaceResolvePathInputSchema,
  workspace_session_draft_busy_terminals: workspaceSessionDraftRefInputSchema,
  workspace_session_draft_release: workspaceSessionDraftRefInputSchema,
  workspace_stage_local_attachment: localAttachmentStageInputSchema,
} satisfies Partial<Record<HostCommandName, z.ZodType>>;
