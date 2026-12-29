import {
  HOST_COMMAND_RESULT_SCHEMAS,
  type HostCommandArgs,
  type HostCommandName,
  type HostCommandResult,
  autopilotRecoveryClaimInputSchema,
  autopilotStateReadInputSchema,
  type AutopilotRecoveryClaimInput,
  type AutopilotRecoveryClaimResult,
  type AutopilotState,
  type AutopilotStateReadInput,
  type NotificationOccurrence,
  type SelectedNotification,
  type AggregateUsageReport,
  type UsageReportReadInput,
  type UsageSource,
  type RunnerId,
  usageReportReadInputSchema,
} from "@openducktor/contracts";

export {
  BROWSER_EVENT_STREAM_NAME,
  STARTUP_EVENT_STREAM_NAME,
  BACKGROUND_OPERATION_EVENT_STREAM_NAME,
  USAGE_EVENT_STREAM_NAME,
  hostEventStreamEventName,
  agentSessionLiveEnvelopeScope,
  liveSessionStreamEventName,
} from "@openducktor/contracts";
export { createAgentSessionLiveAttachment } from "./agent-session-live-attachment";

import { HostAgentSessionLiveClient } from "./agent-session-live-client";
import { HostAgentClient } from "./build-runtime-client";
import { HostAgentAssetClient } from "./agent-asset-client";
import { HostAgentRuntimeQueryClient } from "./agent-runtime-query-client";
import { HostFilesystemClient } from "./filesystem-client";
import { HostGitClient } from "./git-client";
import type { HostCommandInvoke, InvokeFn, InvokeOptions } from "./invoke-utils";
import type { z } from "zod";
import { HostPullRequestReviewClient } from "./pull-request-review-client";
import { HostSystemClient } from "./system-client";
import { HostTaskClient } from "./task-client";
import { HostTerminalClient } from "./terminal-client";
import { HostBrowserClient } from "./browser-client";
import { HostWorkflowLibraryClient } from "./workflow-library-client";
import { HostSharedRepoFilesClient } from "./shared-repo-files-client";

export {
  HOST_UNREACHABLE_MESSAGE,
  HostUnreachableError,
  isHostUnreachableError,
} from "./host-unreachable-error";
export { HostInvokeError } from "./invoke-utils";
export type { BackgroundOperationInvocation, InvokeFn, InvokeOptions } from "./invoke-utils";
export { HostTerminalClientError } from "./terminal-client";
export { HostBrowserClientError } from "./browser-client";
export type { AzureDevOpsConnectionInput } from "./workspace-client";

import { HostWorkspaceClient } from "./workspace-client";
import { HostWorkspaceSessionClient } from "./workspace-session-client";

type PublicMethods<Client> = {
  [
    Key in keyof Client as Client[Key] extends (...args: infer _Args) => infer _Result ? Key : never
  ]: Client[Key];
};

type HostClientApi = {
  notificationPublishAction(occurrence: NotificationOccurrence): Promise<SelectedNotification>;
  autopilotStateRead(input: AutopilotStateReadInput): Promise<AutopilotState>;
  autopilotRecoveryClaim(input: AutopilotRecoveryClaimInput): Promise<AutopilotRecoveryClaimResult>;
  usageReportRead(input: UsageReportReadInput, signal?: AbortSignal): Promise<AggregateUsageReport>;
  usageSourcesList(runnerId: RunnerId): Promise<UsageSource[]>;
} & PublicMethods<HostWorkspaceClient> &
  PublicMethods<HostWorkspaceSessionClient> &
  PublicMethods<HostFilesystemClient> &
  PublicMethods<HostPullRequestReviewClient> &
  PublicMethods<HostSystemClient> &
  PublicMethods<HostTaskClient> &
  PublicMethods<HostTerminalClient> &
  PublicMethods<HostBrowserClient> &
  PublicMethods<HostAgentClient> &
  PublicMethods<HostAgentSessionLiveClient> &
  PublicMethods<HostAgentRuntimeQueryClient> &
  PublicMethods<HostAgentAssetClient> &
  PublicMethods<HostGitClient> &
  PublicMethods<HostWorkflowLibraryClient> &
  PublicMethods<HostSharedRepoFilesClient>;

export type HostClient = HostClientApi;

const createHostClientApi = (invokeWithSchema: InvokeFn): HostClientApi => {
  const invokeFn: HostCommandInvoke = <Command extends HostCommandName>(
    command: Command,
    args: HostCommandArgs,
    options?: InvokeOptions,
  ) => {
    const schema: z.ZodType = HOST_COMMAND_RESULT_SCHEMAS[command];
    // SAFETY: `schema` is the entry of `command`, so it reads `HostCommandResult<Command>`.
    return invokeWithSchema(command, args, schema, options) as Promise<HostCommandResult<Command>>;
  };
  const workspaceClient = new HostWorkspaceClient(invokeFn);
  const workspaceSessionClient = new HostWorkspaceSessionClient(invokeFn);
  const filesystemClient = new HostFilesystemClient(invokeFn);
  const pullRequestReviewClient = new HostPullRequestReviewClient(invokeFn);
  const systemClient = new HostSystemClient(invokeFn);
  const taskClient = new HostTaskClient(invokeFn);
  const terminalClient = new HostTerminalClient(invokeFn);
  const browserClient = new HostBrowserClient(invokeFn);
  const agentClient = new HostAgentClient(invokeFn);
  const agentSessionLiveClient = new HostAgentSessionLiveClient(invokeFn);
  const agentRuntimeQueryClient = new HostAgentRuntimeQueryClient(invokeFn);
  const agentAssetClient = new HostAgentAssetClient(invokeFn);
  const gitClient = new HostGitClient(invokeFn);
  const workflowLibraryClient = new HostWorkflowLibraryClient(invokeFn);
  const sharedRepoFilesClient = new HostSharedRepoFilesClient(invokeFn);
  const hostClient = {
    workspaceGetSharedRepoSettings:
      sharedRepoFilesClient.workspaceGetSharedRepoSettings.bind(sharedRepoFilesClient),
    workspaceSaveSharedRepoSettings:
      sharedRepoFilesClient.workspaceSaveSharedRepoSettings.bind(sharedRepoFilesClient),
    workspaceSetSharedRepoSettingsTrust:
      sharedRepoFilesClient.workspaceSetSharedRepoSettingsTrust.bind(sharedRepoFilesClient),
    workflowRepositorySave:
      sharedRepoFilesClient.workflowRepositorySave.bind(sharedRepoFilesClient),
    workflowRepositoryVersions:
      sharedRepoFilesClient.workflowRepositoryVersions.bind(sharedRepoFilesClient),
    workflowRepositoryRemove:
      sharedRepoFilesClient.workflowRepositoryRemove.bind(sharedRepoFilesClient),
    workflowCatalogGet: taskClient.workflowCatalogGet.bind(taskClient),
    workspaceWorkflowGet: taskClient.workspaceWorkflowGet.bind(taskClient),
    notificationPublishAction: (occurrence: NotificationOccurrence) =>
      invokeFn("notification_publish_action", occurrence),
    autopilotStateRead: (input: AutopilotStateReadInput) =>
      invokeFn("autopilot_state_read", autopilotStateReadInputSchema.parse(input)),
    autopilotRecoveryClaim: (input: AutopilotRecoveryClaimInput) =>
      invokeFn("autopilot_recovery_claim", autopilotRecoveryClaimInputSchema.parse(input)),
    usageSourcesList: (runnerId) => invokeFn("usage_sources_list", { runnerId }),
    usageReportRead: (input: UsageReportReadInput, signal?: AbortSignal) =>
      invokeFn(
        "usage_report_read",
        usageReportReadInputSchema.parse(input),
        signal ? { signal } : undefined,
      ),
    workspaceSessionDraftBusyTerminals:
      workspaceSessionClient.workspaceSessionDraftBusyTerminals.bind(workspaceSessionClient),
    workspaceSessionDraftRelease:
      workspaceSessionClient.workspaceSessionDraftRelease.bind(workspaceSessionClient),
    workspaceSessionFirstMessageComments:
      workspaceSessionClient.workspaceSessionFirstMessageComments.bind(workspaceSessionClient),
    workspaceSessionExternalList:
      workspaceSessionClient.workspaceSessionExternalList.bind(workspaceSessionClient),
    workspaceSessionExternalRelease:
      workspaceSessionClient.workspaceSessionExternalRelease.bind(workspaceSessionClient),
    workspaceSessionImport:
      workspaceSessionClient.workspaceSessionImport.bind(workspaceSessionClient),
    workspaceSessionIdsList:
      workspaceSessionClient.workspaceSessionIdsList.bind(workspaceSessionClient),
    workspaceSessionListActive:
      workspaceSessionClient.workspaceSessionListActive.bind(workspaceSessionClient),
    workspaceSessionListArchived:
      workspaceSessionClient.workspaceSessionListArchived.bind(workspaceSessionClient),
    workspaceSessionGet: workspaceSessionClient.workspaceSessionGet.bind(workspaceSessionClient),
    workspaceSessionWorktreesList:
      workspaceSessionClient.workspaceSessionWorktreesList.bind(workspaceSessionClient),
    workspaceSessionStart:
      workspaceSessionClient.workspaceSessionStart.bind(workspaceSessionClient),
    workspaceSessionFork: workspaceSessionClient.workspaceSessionFork.bind(workspaceSessionClient),
    workspaceSessionLaunch:
      workspaceSessionClient.workspaceSessionLaunch.bind(workspaceSessionClient),
    workspaceSessionSetDraftModel:
      workspaceSessionClient.workspaceSessionSetDraftModel.bind(workspaceSessionClient),
    workspaceSessionSetDraftMcpServers:
      workspaceSessionClient.workspaceSessionSetDraftMcpServers.bind(workspaceSessionClient),
    workspaceSessionSetTargetBranch:
      workspaceSessionClient.workspaceSessionSetTargetBranch.bind(workspaceSessionClient),
    workspaceSessionSetPullRequestMergeAction:
      workspaceSessionClient.workspaceSessionSetPullRequestMergeAction.bind(workspaceSessionClient),
    workspaceSessionRename:
      workspaceSessionClient.workspaceSessionRename.bind(workspaceSessionClient),
    workspaceSessionArchive:
      workspaceSessionClient.workspaceSessionArchive.bind(workspaceSessionClient),
    workspaceSessionArchivePreview:
      workspaceSessionClient.workspaceSessionArchivePreview.bind(workspaceSessionClient),
    workspaceSessionRestore:
      workspaceSessionClient.workspaceSessionRestore.bind(workspaceSessionClient),
    customAgentRoleList: workspaceClient.customAgentRoleList.bind(workspaceClient),
    customAgentRoleCreate: workspaceClient.customAgentRoleCreate.bind(workspaceClient),
    customAgentRoleUpdate: workspaceClient.customAgentRoleUpdate.bind(workspaceClient),
    customAgentRoleDelete: workspaceClient.customAgentRoleDelete.bind(workspaceClient),
    workspaceList: workspaceClient.workspaceList.bind(workspaceClient),
    runnerRename: workspaceClient.runnerRename.bind(workspaceClient),
    runnerRevoke: workspaceClient.runnerRevoke.bind(workspaceClient),
    runnerForgetPreview: workspaceClient.runnerForgetPreview.bind(workspaceClient),
    runnerForget: workspaceClient.runnerForget.bind(workspaceClient),
    runnerTokenList: workspaceClient.runnerTokenList.bind(workspaceClient),
    runnerTokenCreate: workspaceClient.runnerTokenCreate.bind(workspaceClient),
    runnerTokenRevoke: workspaceClient.runnerTokenRevoke.bind(workspaceClient),
    workspaceCheckoutAttach: workspaceClient.workspaceCheckoutAttach.bind(workspaceClient),
    azureOrganizationConnectionOpen:
      workspaceClient.azureOrganizationConnectionOpen.bind(workspaceClient),
    azureOrganizationConnectionGet:
      workspaceClient.azureOrganizationConnectionGet.bind(workspaceClient),
    azureOrganizationConnectionDiscard:
      workspaceClient.azureOrganizationConnectionDiscard.bind(workspaceClient),
    listCloneRepositories: workspaceClient.listCloneRepositories.bind(workspaceClient),
    runnersList: workspaceClient.runnersList.bind(workspaceClient),
    workspaceProviderSetupBegin: workspaceClient.workspaceProviderSetupBegin.bind(workspaceClient),
    workspaceProviderSetupSet: workspaceClient.workspaceProviderSetupSet.bind(workspaceClient),
    workspaceProviderSetupDetect:
      workspaceClient.workspaceProviderSetupDetect.bind(workspaceClient),
    workspaceProviderSetupStatus:
      workspaceClient.workspaceProviderSetupStatus.bind(workspaceClient),
    workspaceProviderSetupTargetBranches:
      workspaceClient.workspaceProviderSetupTargetBranches.bind(workspaceClient),
    workspaceProviderSetupGithub:
      workspaceClient.workspaceProviderSetupGithub.bind(workspaceClient),
    workspaceProviderSetupAreas: workspaceClient.workspaceProviderSetupAreas.bind(workspaceClient),
    workspaceProviderSetupSignIn:
      workspaceClient.workspaceProviderSetupSignIn.bind(workspaceClient),
    workspaceProviderSetupCancelSignIn:
      workspaceClient.workspaceProviderSetupCancelSignIn.bind(workspaceClient),
    workspaceProviderSetupPat: workspaceClient.workspaceProviderSetupPat.bind(workspaceClient),
    workspaceProviderSetupDisconnect:
      workspaceClient.workspaceProviderSetupDisconnect.bind(workspaceClient),
    workspaceProviderSetupCommit:
      workspaceClient.workspaceProviderSetupCommit.bind(workspaceClient),
    workspaceProviderSetupProgress:
      workspaceClient.workspaceProviderSetupProgress.bind(workspaceClient),
    workspaceProviderSetupDiscard:
      workspaceClient.workspaceProviderSetupDiscard.bind(workspaceClient),
    workspaceSelect: workspaceClient.workspaceSelect.bind(workspaceClient),
    workspaceCatalogGet: workspaceClient.workspaceCatalogGet.bind(workspaceClient),
    workspaceClose: workspaceClient.workspaceClose.bind(workspaceClient),
    workspaceReopen: workspaceClient.workspaceReopen.bind(workspaceClient),
    workspaceRemove: workspaceClient.workspaceRemove.bind(workspaceClient),
    workspaceResolvePath: workspaceClient.workspaceResolvePath.bind(workspaceClient),
    workspaceReorder: workspaceClient.workspaceReorder.bind(workspaceClient),
    workspaceGetRepoConfig: workspaceClient.workspaceGetRepoConfig.bind(workspaceClient),
    workspaceReplaceAgentStudioState:
      workspaceClient.workspaceReplaceAgentStudioState.bind(workspaceClient),
    workspaceApplyAgentStudioStateAction:
      workspaceClient.workspaceApplyAgentStudioStateAction.bind(workspaceClient),
    workspaceGetSettingsSnapshot:
      workspaceClient.workspaceGetSettingsSnapshot.bind(workspaceClient),
    workspaceUpdateAgentModelFavorites:
      workspaceClient.workspaceUpdateAgentModelFavorites.bind(workspaceClient),
    workspaceGetKeyboardShortcuts:
      workspaceClient.workspaceGetKeyboardShortcuts.bind(workspaceClient),
    workspaceSaveKeyboardShortcuts:
      workspaceClient.workspaceSaveKeyboardShortcuts.bind(workspaceClient),
    workspaceUpdateKanbanTaskCardView:
      workspaceClient.workspaceUpdateKanbanTaskCardView.bind(workspaceClient),
    workspaceUpdateSidebarSessionGrouping:
      workspaceClient.workspaceUpdateSidebarSessionGrouping.bind(workspaceClient),
    workspaceDetectGithubRepository:
      workspaceClient.workspaceDetectGithubRepository.bind(workspaceClient),
    workspaceDetectAzureDevOpsRepository:
      workspaceClient.workspaceDetectAzureDevOpsRepository.bind(workspaceClient),
    workspaceGetAzureDevOpsConnection:
      workspaceClient.workspaceGetAzureDevOpsConnection.bind(workspaceClient),
    workspaceStartAzureDevOpsSignIn:
      workspaceClient.workspaceStartAzureDevOpsSignIn.bind(workspaceClient),
    workspaceCancelAzureDevOpsSignIn:
      workspaceClient.workspaceCancelAzureDevOpsSignIn.bind(workspaceClient),
    workspaceReplaceAzureDevOpsPat:
      workspaceClient.workspaceReplaceAzureDevOpsPat.bind(workspaceClient),
    workspaceDisconnectAzureDevOps:
      workspaceClient.workspaceDisconnectAzureDevOps.bind(workspaceClient),
    workspaceDetectGitlabRepository:
      workspaceClient.workspaceDetectGitlabRepository.bind(workspaceClient),
    gitlabAccountsList: workspaceClient.gitlabAccountsList.bind(workspaceClient),
    gitlabConnectionStatus: workspaceClient.gitlabConnectionStatus.bind(workspaceClient),
    gitlabAccountAddToken: workspaceClient.gitlabAccountAddToken.bind(workspaceClient),
    gitlabSignInStart: workspaceClient.gitlabSignInStart.bind(workspaceClient),
    gitlabSignInPoll: workspaceClient.gitlabSignInPoll.bind(workspaceClient),
    workspaceGetGitProviderContext:
      workspaceClient.workspaceGetGitProviderContext.bind(workspaceClient),
    workspacePreviewSettingsSnapshotRuntime:
      workspaceClient.workspacePreviewSettingsSnapshotRuntime.bind(workspaceClient),
    workspaceSaveSettingsSnapshot:
      workspaceClient.workspaceSaveSettingsSnapshot.bind(workspaceClient),
    workspaceStageLocalAttachment:
      workspaceClient.workspaceStageLocalAttachment.bind(workspaceClient),
    workspaceResolveLocalAttachmentPath:
      workspaceClient.workspaceResolveLocalAttachmentPath.bind(workspaceClient),
    localImageRead: workspaceClient.localImageRead.bind(workspaceClient),
    getTheme: workspaceClient.getTheme.bind(workspaceClient),
    setTheme: workspaceClient.setTheme.bind(workspaceClient),
    filesystemListDirectory: filesystemClient.filesystemListDirectory.bind(filesystemClient),
    filesystemResolvePath: filesystemClient.filesystemResolvePath.bind(filesystemClient),
    filesystemRefreshTree: filesystemClient.filesystemRefreshTree.bind(filesystemClient),
    filesystemListTree: filesystemClient.filesystemListTree.bind(filesystemClient),
    filesystemReadTextFile: filesystemClient.filesystemReadTextFile.bind(filesystemClient),
    filesystemWriteTextFile: filesystemClient.filesystemWriteTextFile.bind(filesystemClient),
    filesystemPrepareFileDownload:
      filesystemClient.filesystemPrepareFileDownload.bind(filesystemClient),
    pullRequestReviewContextGet:
      pullRequestReviewClient.pullRequestReviewContextGet.bind(pullRequestReviewClient),
    repoPullRequestsSearch:
      pullRequestReviewClient.repoPullRequestsSearch.bind(pullRequestReviewClient),
    systemGetPlatform: systemClient.systemGetPlatform.bind(systemClient),
    systemListOpenInTools: systemClient.systemListOpenInTools.bind(systemClient),
    openExternalUrl: systemClient.openExternalUrl.bind(systemClient),
    workspaceProcessesList: systemClient.workspaceProcessesList.bind(systemClient),
    workspaceProcessStop: systemClient.workspaceProcessStop.bind(systemClient),
    systemOpenDirectoryInTool: systemClient.systemOpenDirectoryInTool.bind(systemClient),
    systemOpenFile: systemClient.systemOpenFile.bind(systemClient),
    tasksList: taskClient.tasksList.bind(taskClient),
    tasksListAll: taskClient.tasksListAll.bind(taskClient),
    taskIdsList: taskClient.taskIdsList.bind(taskClient),
    issueItemsList: taskClient.issueItemsList.bind(taskClient),
    issueItemGet: taskClient.issueItemGet.bind(taskClient),
    issueImageGet: taskClient.issueImageGet.bind(taskClient),
    issueItemsImport: taskClient.issueItemsImport.bind(taskClient),
    azureAreaPathsList: taskClient.azureAreaPathsList.bind(taskClient),
    taskArtifactsList: taskClient.taskArtifactsList.bind(taskClient),
    taskArtifactRead: taskClient.taskArtifactRead.bind(taskClient),
    sessionHtmlPreviewRead: taskClient.sessionHtmlPreviewRead.bind(taskClient),
    sessionDirectoryList: taskClient.sessionDirectoryList.bind(taskClient),
    taskArtifactCreate: taskClient.taskArtifactCreate.bind(taskClient),
    taskArtifactRename: taskClient.taskArtifactRename.bind(taskClient),
    taskArtifactReplace: taskClient.taskArtifactReplace.bind(taskClient),
    taskArtifactDelete: taskClient.taskArtifactDelete.bind(taskClient),
    taskCreate: taskClient.taskCreate.bind(taskClient),
    taskUpdate: taskClient.taskUpdate.bind(taskClient),
    taskAssetStage: taskClient.taskAssetStage.bind(taskClient),
    taskAssetDiscardStaged: taskClient.taskAssetDiscardStaged.bind(taskClient),
    taskDelete: taskClient.taskDelete.bind(taskClient),
    taskClose: taskClient.taskClose.bind(taskClient),
    taskWorktreeCleanupImpactGet: taskClient.taskWorktreeCleanupImpactGet.bind(taskClient),
    taskWorktreeOwnersGet: taskClient.taskWorktreeOwnersGet.bind(taskClient),
    taskWorktreeRemove: taskClient.taskWorktreeRemove.bind(taskClient),
    taskMergeStatusGet: taskClient.taskMergeStatusGet.bind(taskClient),
    taskMergeStatusCheck: taskClient.taskMergeStatusCheck.bind(taskClient),
    taskReset: taskClient.taskReset.bind(taskClient),
    taskApplyEvent: taskClient.taskApplyEvent.bind(taskClient),
    taskMetadataGet: taskClient.taskMetadataGet.bind(taskClient),
    workflowArtifactGet: taskClient.workflowArtifactGet.bind(taskClient),
    workflowArtifactSave: taskClient.workflowArtifactSave.bind(taskClient),
    agentSessionsList: taskClient.agentSessionsList.bind(taskClient),
    agentSessionDelete: taskClient.agentSessionDelete.bind(taskClient),
    agentSessionsListForTasks: taskClient.agentSessionsListForTasks.bind(taskClient),
    taskStopImpactGet: taskClient.taskStopImpactGet.bind(taskClient),
    terminalCreate: terminalClient.terminalCreate.bind(terminalClient),
    terminalRunAction: terminalClient.terminalRunAction.bind(terminalClient),
    terminalList: terminalClient.terminalList.bind(terminalClient),
    terminalPreparePathInput: terminalClient.terminalPreparePathInput.bind(terminalClient),
    terminalRestart: terminalClient.terminalRestart.bind(terminalClient),
    terminalClose: terminalClient.terminalClose.bind(terminalClient),
    browserStateRead: browserClient.browserStateRead.bind(browserClient),
    browserTabsList: browserClient.browserTabsList.bind(browserClient),
    browserTabOpen: browserClient.browserTabOpen.bind(browserClient),
    browserTabStart: browserClient.browserTabStart.bind(browserClient),
    browserTabFrameState: browserClient.browserTabFrameState.bind(browserClient),
    browserTabClose: browserClient.browserTabClose.bind(browserClient),
    browserTabNavigate: browserClient.browserTabNavigate.bind(browserClient),
    browserTabSetShared: browserClient.browserTabSetShared.bind(browserClient),
    browserTabSetViewport: browserClient.browserTabSetViewport.bind(browserClient),
    browserPromptAnswer: browserClient.browserPromptAnswer.bind(browserClient),
    browserSitePermissionsRead: browserClient.browserSitePermissionsRead.bind(browserClient),
    browserSitePermissionsReset: browserClient.browserSitePermissionsReset.bind(browserClient),
    browserPickerSet: browserClient.browserPickerSet.bind(browserClient),
    browserAnnotationCapture: browserClient.browserAnnotationCapture.bind(browserClient),
    browserDownloadReveal: browserClient.browserDownloadReveal.bind(browserClient),
    browserPopupWindowShow: browserClient.browserPopupWindowShow.bind(browserClient),
    browserDevToolsOpen: browserClient.browserDevToolsOpen.bind(browserClient),
    pathCheck: agentClient.pathCheck.bind(agentClient),
    gitCheck: agentClient.gitCheck.bind(agentClient),
    runtimeExecutablesCheck: agentClient.runtimeExecutablesCheck.bind(agentClient),
    taskStoreCheck: agentClient.taskStoreCheck.bind(agentClient),
    runtimeDefinitionsList: agentClient.runtimeDefinitionsList.bind(agentClient),
    taskWorktreeGet: agentClient.taskWorktreeGet.bind(agentClient),
    runtimeStatus: agentClient.runtimeStatus.bind(agentClient),
    runtimeRestartImpact: agentClient.runtimeRestartImpact.bind(agentClient),
    runtimeRestart: agentClient.runtimeRestart.bind(agentClient),
    taskApprovalContextGet: agentClient.taskApprovalContextGet.bind(agentClient),
    taskDirectMerge: agentClient.taskDirectMerge.bind(agentClient),
    taskDirectMergeComplete: agentClient.taskDirectMergeComplete.bind(agentClient),
    taskPullRequestUpsert: agentClient.taskPullRequestUpsert.bind(agentClient),
    taskPullRequestUnlink: agentClient.taskPullRequestUnlink.bind(agentClient),
    taskPullRequestDetect: agentClient.taskPullRequestDetect.bind(agentClient),
    taskPullRequestLinkMerged: agentClient.taskPullRequestLinkMerged.bind(agentClient),
    repoPullRequestSync: agentClient.repoPullRequestSync.bind(agentClient),
    agentSessionStop: agentClient.agentSessionStop.bind(agentClient),
    agentSessionControlFork:
      agentSessionLiveClient.agentSessionControlFork.bind(agentSessionLiveClient),
    agentSessionWorkflowFork:
      agentSessionLiveClient.agentSessionWorkflowFork.bind(agentSessionLiveClient),
    agentSessionControlRelease:
      agentSessionLiveClient.agentSessionControlRelease.bind(agentSessionLiveClient),
    agentSessionControlResume:
      agentSessionLiveClient.agentSessionControlResume.bind(agentSessionLiveClient),
    agentSessionMessageSubmit:
      agentSessionLiveClient.agentSessionMessageSubmit.bind(agentSessionLiveClient),
    subagentsList: agentSessionLiveClient.subagentsList.bind(agentSessionLiveClient),
    subagentStop: agentSessionLiveClient.subagentStop.bind(agentSessionLiveClient),
    subagentResultResend: agentSessionLiveClient.subagentResultResend.bind(agentSessionLiveClient),
    sideChatStart: agentSessionLiveClient.sideChatStart.bind(agentSessionLiveClient),
    sideChatsList: agentSessionLiveClient.sideChatsList.bind(agentSessionLiveClient),
    sideChatDiscardUnused:
      agentSessionLiveClient.sideChatDiscardUnused.bind(agentSessionLiveClient),
    sideChatUpdateTitle: agentSessionLiveClient.sideChatUpdateTitle.bind(agentSessionLiveClient),
    sessionSnoozesList: agentSessionLiveClient.sessionSnoozesList.bind(agentSessionLiveClient),
    sessionSnoozeSet: agentSessionLiveClient.sessionSnoozeSet.bind(agentSessionLiveClient),
    sessionSnoozeWake: agentSessionLiveClient.sessionSnoozeWake.bind(agentSessionLiveClient),
    agentChatHandoffSend: agentSessionLiveClient.agentChatHandoffSend.bind(agentSessionLiveClient),
    agentChatHandoffCheck:
      agentSessionLiveClient.agentChatHandoffCheck.bind(agentSessionLiveClient),
    agentSessionMessageQueueManage:
      agentSessionLiveClient.agentSessionMessageQueueManage.bind(agentSessionLiveClient),
    agentSessionControlStart:
      agentSessionLiveClient.agentSessionControlStart.bind(agentSessionLiveClient),
    agentSessionWorkflowLaunch:
      agentSessionLiveClient.agentSessionWorkflowLaunch.bind(agentSessionLiveClient),
    agentSessionWorkflowStart:
      agentSessionLiveClient.agentSessionWorkflowStart.bind(agentSessionLiveClient),
    agentSessionControlStop:
      agentSessionLiveClient.agentSessionControlStop.bind(agentSessionLiveClient),
    agentSessionUsageLimitAutoResumeCancel:
      agentSessionLiveClient.agentSessionUsageLimitAutoResumeCancel.bind(agentSessionLiveClient),
    agentSessionGoalControl:
      agentSessionLiveClient.agentSessionGoalControl.bind(agentSessionLiveClient),
    agentSessionBackgroundTaskStop:
      agentSessionLiveClient.agentSessionBackgroundTaskStop.bind(agentSessionLiveClient),
    agentSessionControlUpdateModel:
      agentSessionLiveClient.agentSessionControlUpdateModel.bind(agentSessionLiveClient),
    agentSessionLiveList: agentSessionLiveClient.agentSessionLiveList.bind(agentSessionLiveClient),
    agentSessionBeginGeneratedImageBatch:
      agentSessionLiveClient.agentSessionBeginGeneratedImageBatch.bind(agentSessionLiveClient),
    agentSessionReleaseGeneratedImageBatch:
      agentSessionLiveClient.agentSessionReleaseGeneratedImageBatch.bind(agentSessionLiveClient),
    agentSessionDescribeGeneratedImages:
      agentSessionLiveClient.agentSessionDescribeGeneratedImages.bind(agentSessionLiveClient),
    agentSessionReadGeneratedImage:
      agentSessionLiveClient.agentSessionReadGeneratedImage.bind(agentSessionLiveClient),
    agentSessionLiveLoadContext:
      agentSessionLiveClient.agentSessionLiveLoadContext.bind(agentSessionLiveClient),
    agentSessionLiveLoadDiff:
      agentSessionLiveClient.agentSessionLiveLoadDiff.bind(agentSessionLiveClient),
    agentSessionLiveRead: agentSessionLiveClient.agentSessionLiveRead.bind(agentSessionLiveClient),
    agentSessionLiveAttach:
      agentSessionLiveClient.agentSessionLiveAttach.bind(agentSessionLiveClient),
    agentSessionLiveRefresh:
      agentSessionLiveClient.agentSessionLiveRefresh.bind(agentSessionLiveClient),
    agentSessionLiveReplyApproval:
      agentSessionLiveClient.agentSessionLiveReplyApproval.bind(agentSessionLiveClient),
    agentSessionLiveReplyQuestion:
      agentSessionLiveClient.agentSessionLiveReplyQuestion.bind(agentSessionLiveClient),
    agentSessionLiveAllowDeniedAction:
      agentSessionLiveClient.agentSessionLiveAllowDeniedAction.bind(agentSessionLiveClient),
    agentRuntimeFileStatus:
      agentRuntimeQueryClient.agentRuntimeFileStatus.bind(agentRuntimeQueryClient),
    agentRuntimeLoadCatalog:
      agentRuntimeQueryClient.agentRuntimeLoadCatalog.bind(agentRuntimeQueryClient),
    agentRuntimeClaudeToolCatalog:
      agentRuntimeQueryClient.agentRuntimeClaudeToolCatalog.bind(agentRuntimeQueryClient),
    agentRuntimeGenerateText:
      agentRuntimeQueryClient.agentRuntimeGenerateText.bind(agentRuntimeQueryClient),
    agentRuntimePreviewModels:
      agentRuntimeQueryClient.agentRuntimePreviewModels.bind(agentRuntimeQueryClient),
    agentRuntimeLoadSessionDiff:
      agentRuntimeQueryClient.agentRuntimeLoadSessionDiff.bind(agentRuntimeQueryClient),
    agentRuntimeLoadSessionHistory:
      agentRuntimeQueryClient.agentRuntimeLoadSessionHistory.bind(agentRuntimeQueryClient),
    agentRuntimeLoadSessionHistoryPage:
      agentRuntimeQueryClient.agentRuntimeLoadSessionHistoryPage.bind(agentRuntimeQueryClient),
    agentRuntimeLoadSessionSubagentHistory:
      agentRuntimeQueryClient.agentRuntimeLoadSessionSubagentHistory.bind(agentRuntimeQueryClient),
    agentRuntimeLoadSessionTodos:
      agentRuntimeQueryClient.agentRuntimeLoadSessionTodos.bind(agentRuntimeQueryClient),
    agentRuntimeLoadSessionToolPart:
      agentRuntimeQueryClient.agentRuntimeLoadSessionToolPart.bind(agentRuntimeQueryClient),
    agentRuntimeSearchFiles:
      agentRuntimeQueryClient.agentRuntimeSearchFiles.bind(agentRuntimeQueryClient),
    agentRuntimeLoadSessionMcpServers:
      agentRuntimeQueryClient.agentRuntimeLoadSessionMcpServers.bind(agentRuntimeQueryClient),
    agentAssetsList: agentAssetClient.agentAssetsList.bind(agentAssetClient),
    agentAssetsMcpConnections: agentAssetClient.agentAssetsMcpConnections.bind(agentAssetClient),
    sessionMcpOptions: agentAssetClient.sessionMcpOptions.bind(agentAssetClient),
    agentAssetSave: agentAssetClient.agentAssetSave.bind(agentAssetClient),
    agentAssetDelete: agentAssetClient.agentAssetDelete.bind(agentAssetClient),
    agentAssetSetEnabled: agentAssetClient.agentAssetSetEnabled.bind(agentAssetClient),
    agentAssetMcpSignIn: agentAssetClient.agentAssetMcpSignIn.bind(agentAssetClient),
    agentAssetMcpSignInResult: agentAssetClient.agentAssetMcpSignInResult.bind(agentAssetClient),
    gitCancelClone: gitClient.gitCancelClone.bind(gitClient),
    gitCanonicalizePath: gitClient.gitCanonicalizePath.bind(gitClient),
    gitGetBranches: gitClient.gitGetBranches.bind(gitClient),
    gitGetCurrentBranch: gitClient.gitGetCurrentBranch.bind(gitClient),
    gitGetComparisonTarget: gitClient.gitGetComparisonTarget.bind(gitClient),
    gitSwitchBranch: gitClient.gitSwitchBranch.bind(gitClient),
    gitCreateWorktree: gitClient.gitCreateWorktree.bind(gitClient),
    gitRemoveWorktree: gitClient.gitRemoveWorktree.bind(gitClient),
    gitPushBranch: gitClient.gitPushBranch.bind(gitClient),
    gitPullBranch: gitClient.gitPullBranch.bind(gitClient),
    gitFetchRemote: gitClient.gitFetchRemote.bind(gitClient),
    gitCommitAll: gitClient.gitCommitAll.bind(gitClient),
    gitCommitStaged: gitClient.gitCommitStaged.bind(gitClient),
    gitChangeSelection: gitClient.gitChangeSelection.bind(gitClient),
    gitGetFilePatch: gitClient.gitGetFilePatch.bind(gitClient),
    gitGetLocalChanges: gitClient.gitGetLocalChanges.bind(gitClient),
    gitGetHistoryPage: gitClient.gitGetHistoryPage.bind(gitClient),
    gitRebaseBranch: gitClient.gitRebaseBranch.bind(gitClient),
    gitRebaseAbort: gitClient.gitRebaseAbort.bind(gitClient),
    gitAbortConflict: gitClient.gitAbortConflict.bind(gitClient),
    gitGetStatus: gitClient.gitGetStatus.bind(gitClient),
    gitGetDiff: gitClient.gitGetDiff.bind(gitClient),
    gitCommitsAheadBehind: gitClient.gitCommitsAheadBehind.bind(gitClient),
    gitGetWorktreeStatus: gitClient.gitGetWorktreeStatus.bind(gitClient),
    workflowLibraryList: workflowLibraryClient.workflowLibraryList.bind(workflowLibraryClient),
    workflowDocumentGet: workflowLibraryClient.workflowDocumentGet.bind(workflowLibraryClient),
    workflowVersionsList: workflowLibraryClient.workflowVersionsList.bind(workflowLibraryClient),
    workflowTaskMovesGet: workflowLibraryClient.workflowTaskMovesGet.bind(workflowLibraryClient),
    workflowTaskUseGet: workflowLibraryClient.workflowTaskUseGet.bind(workflowLibraryClient),
    workflowRoleImpactGet: workflowLibraryClient.workflowRoleImpactGet.bind(workflowLibraryClient),
    workflowExport: workflowLibraryClient.workflowExport.bind(workflowLibraryClient),
    workflowImportPreview: workflowLibraryClient.workflowImportPreview.bind(workflowLibraryClient),
    workflowCreate: workflowLibraryClient.workflowCreate.bind(workflowLibraryClient),
    workflowDraftSave: workflowLibraryClient.workflowDraftSave.bind(workflowLibraryClient),
    workflowDraftDiscard: workflowLibraryClient.workflowDraftDiscard.bind(workflowLibraryClient),
    workflowPublish: workflowLibraryClient.workflowPublish.bind(workflowLibraryClient),
    workflowTasksMove: workflowLibraryClient.workflowTasksMove.bind(workflowLibraryClient),
    workflowDelete: workflowLibraryClient.workflowDelete.bind(workflowLibraryClient),
    workflowImportCommit: workflowLibraryClient.workflowImportCommit.bind(workflowLibraryClient),
    workflowRoleSave: workflowLibraryClient.workflowRoleSave.bind(workflowLibraryClient),
    workflowRoleDelete: workflowLibraryClient.workflowRoleDelete.bind(workflowLibraryClient),
    workflowAvailabilitySet:
      workflowLibraryClient.workflowAvailabilitySet.bind(workflowLibraryClient),
    workflowDefaultSet: workflowLibraryClient.workflowDefaultSet.bind(workflowLibraryClient),
  } satisfies HostClientApi;
  for (const methodName of Object.keys(hostClient)) {
    Object.defineProperty(hostClient, methodName, { enumerable: false });
  }
  return hostClient;
};

export function createHostClient(invokeFn: InvokeFn): HostClient {
  return createHostClientApi(invokeFn);
}
