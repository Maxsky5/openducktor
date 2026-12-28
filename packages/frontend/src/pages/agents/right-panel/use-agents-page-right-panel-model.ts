import { useWorkspaceCheckout } from "@openducktor/frontend-core/workspaces/use-workspace-checkout";
import type { InlineCommentOwner } from "@openducktor/frontend-core/drafts/inline-comment-owner";
import type {
  GitTargetBranch,
  RepositoryGitProviderContext,
  SystemOpenInToolId,
} from "@openducktor/contracts";
import { useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo } from "react";
import type {
  TaskExecutionDocumentPanelModel,
  TaskExecutionToolsModel,
} from "@/components/features/agents";
import { useGitCommentDraftValidation } from "@openducktor/frontend-core/git/use-git-comment-draft-validation";
import type { SessionFileContext } from "@/features/file-tabs/session-file-tabs-context";
import { useSessionComparisonControl } from "@/features/agent-studio-git/use-session-comparison-control";
import type { BuildToolsSelectedView } from "@/features/agent-studio-build-tools/use-agent-studio-build-tools-bootstrap";
import type { AgentStudioBuildToolsWorktreeSnapshot } from "@/features/agent-studio-build-tools/use-agent-studio-build-tools-worktree-snapshot";
import type { GitDiffRefresh } from "@openducktor/frontend-core/git/contracts";
import { withFileQueries } from "@openducktor/frontend-core/git/refresh/git-file-refresh";
import type { SessionPanelFiles, SessionPanelModel } from "@/features/session-panels";
import { refetchUnavailableGitProviders } from "@openducktor/frontend-core/queries/git-provider-context";
import { pullRequestHealthError } from "@openducktor/frontend-core/review/git-provider-health";
import { canDetectTaskPullRequest } from "@openducktor/frontend-core/tasks/presentation/task-display";
import type { useTasksState } from "@/state";
import {
  type PullRequestReviewContextQueryInput,
  prefetchPullRequestReviewContextFromQuery,
} from "@openducktor/frontend-core/queries/pull-request-review";
import type { AgentSessionIdentity } from "@openducktor/frontend-core/types/agent-orchestrator";
import type { ActiveWorkspace } from "@/types/state-slices";
import type { AgentsPageBuildTools } from "../shell/use-agents-page-build-tools";
import { useHostClient } from "@openducktor/frontend-core/connection/client-connection-react";
import { useSessionViewActive } from "@openducktor/frontend-core/sessions/navigation/session-view-context";

export type UseAgentsPageRightPanelModelArgs = {
  activeWorkspace: ActiveWorkspace | null;
  /** The page shell owns the git state, so the chat header can read the same git conflict. */
  buildTools: AgentsPageBuildTools;
  selectedView: BuildToolsSelectedView;
  panel: SessionPanelModel;
  pullRequestReviewUnavailableReason: string | null;
  documentsModel: TaskExecutionDocumentPanelModel | null;
  /** The folder of the Files tab, which the file search of the panels shares. */
  fileContext: SessionFileContext;
  files: SessionPanelFiles;
  setTaskTargetBranch?: ReturnType<typeof useTasksState>["setTaskTargetBranch"];
  detectingPullRequestTaskIds: ReadonlySet<string>;
  onDetectPullRequest: (taskId: string) => void;
  gitProviderContext?: RepositoryGitProviderContext | undefined;
  gitProviderReadError?: string | null;
};

type BuildAgentsPageDiffModelSnapshot = Pick<
  AgentStudioBuildToolsWorktreeSnapshot,
  "diffData" | "gitPanelContextMode" | "openInTarget" | "resolvedGitPanelBranch"
>;

type BuildAgentsPageDiffModelArgs<GitActions extends object> = {
  workspaceId: string | null;
  subjectKey: string;
  buildToolsSnapshot: BuildAgentsPageDiffModelSnapshot;
  gitActions: GitActions;
  selectedTask: BuildToolsSelectedView["selectedTask"];
  commentOwner?: InlineCommentOwner | null;
  detectingPullRequestTaskIds: ReadonlySet<string>;
  onDetectPullRequest: (taskId: string) => void;
  gitProviderContext?: RepositoryGitProviderContext | undefined;
  gitProviderReadError?: string | null;
  openDirectoryInTool?: ((path: string, toolId: SystemOpenInToolId) => Promise<void>) | undefined;
};

type BuildAgentsPageDiffOptionalModel = {
  openDirectoryInTool?: (toolId: SystemOpenInToolId) => Promise<void>;
  isDetectingPullRequest?: true;
  onDetectPullRequest?: () => void;
  detectPullRequestDisabledReason?: string;
};

/** Identifies the task and session that the git panel shows. */
function toGitPanelSubjectKey({
  workspaceId,
  taskId,
  sessionIdentity,
}: {
  workspaceId: string | null;
  taskId: string;
  sessionIdentity: Pick<AgentSessionIdentity, "runtimeKind" | "externalSessionId"> | null;
}): string {
  return JSON.stringify([
    workspaceId,
    taskId,
    sessionIdentity ? [sessionIdentity.runtimeKind, sessionIdentity.externalSessionId] : null,
  ]);
}

export function buildAgentsPageDiffModel<GitActions extends object>({
  workspaceId,
  subjectKey,
  buildToolsSnapshot,
  gitActions,
  selectedTask,
  commentOwner = null,
  detectingPullRequestTaskIds,
  onDetectPullRequest,
  gitProviderContext,
  gitProviderReadError = null,
  openDirectoryInTool,
}: BuildAgentsPageDiffModelArgs<GitActions>) {
  const { diffData, gitPanelContextMode, openInTarget, resolvedGitPanelBranch } =
    buildToolsSnapshot;
  const readFailedWithoutContext = gitProviderContext == null && gitProviderReadError != null;
  const pullRequestDetectionTask =
    (gitProviderContext?.descriptor.capabilities.supportsPullRequests === true ||
      readFailedWithoutContext) &&
    selectedTask &&
    !selectedTask.pullRequest &&
    canDetectTaskPullRequest(selectedTask)
      ? selectedTask
      : null;
  const detectPullRequestDisabledReason =
    gitProviderReadError ?? pullRequestHealthError(gitProviderContext);
  const openInTargetPath = openInTarget.path;
  const optionalModel: BuildAgentsPageDiffOptionalModel = {};
  if (openInTargetPath && openDirectoryInTool) {
    optionalModel.openDirectoryInTool = (toolId) => openDirectoryInTool(openInTargetPath, toolId);
  }
  if (selectedTask && detectingPullRequestTaskIds.has(selectedTask.id)) {
    optionalModel.isDetectingPullRequest = true;
  }
  if (pullRequestDetectionTask) {
    optionalModel.onDetectPullRequest = () => onDetectPullRequest(pullRequestDetectionTask.id);
    if (detectPullRequestDisabledReason) {
      optionalModel.detectPullRequestDisabledReason = detectPullRequestDisabledReason;
    }
  }

  return {
    ...diffData,
    subjectKey,
    gitProviderWorkspaceId: workspaceId,
    contextMode: gitPanelContextMode,
    commentOwner,
    branch: resolvedGitPanelBranch,
    openInTargetPath: openInTarget.path,
    openInDisabledReason: openInTarget.disabledReason,
    pullRequest: selectedTask?.pullRequest ?? null,
    ...gitActions,
    ...optionalModel,
  };
}

export function useAgentsPageRightPanelModel({
  activeWorkspace,
  buildTools,
  selectedView,
  panel,
  pullRequestReviewUnavailableReason,
  documentsModel,
  fileContext,
  files,
  setTaskTargetBranch,
  detectingPullRequestTaskIds,
  onDetectPullRequest,
  gitProviderContext,
  gitProviderReadError = null,
}: UseAgentsPageRightPanelModelArgs) {
  const queryClient = useQueryClient();
  const hostClient = useHostClient();
  // A tool view is active while its tab is selected in the shown right panel.
  const isActive = useSessionViewActive();
  const isFilesActive = isActive && panel.activeKind === "files";
  const isCiChecksActive = isActive && panel.activeKind === "ci_checks";
  const activeWorkspaceId = activeWorkspace?.workspaceId ?? null;
  const selectedTaskId = selectedView.selectedTask?.id ?? null;
  const applyTaskTarget = useCallback(
    async (target: GitTargetBranch) => {
      if (!setTaskTargetBranch || !selectedTaskId)
        throw new Error("The task target is unavailable. Select the task again.");
      await setTaskTargetBranch(selectedTaskId, target);
    },
    [selectedTaskId, setTaskTargetBranch],
  );
  // The files and the Git reads of the task are on the runner of the workspace checkout.
  const checkout = useWorkspaceCheckout(activeWorkspace);
  const runnerId = checkout?.runnerId ?? null;
  const taskTargetControl = useSessionComparisonControl({
    checkout,
    target: buildTools.buildToolsSnapshot.comparison?.target ?? null,
    editable:
      buildTools.buildToolsSnapshot.gitPanelContextMode === "worktree" &&
      !!setTaskTargetBranch &&
      !!selectedView.selectedTask,
    applyTarget: applyTaskTarget,
  });
  const { buildToolsSnapshot, gitActions } = buildTools;
  const {
    diffData,
    gitPanelContextMode,
    openInTarget,
    resolvedGitPanelBranch,
    refreshWorktree: refreshBuildToolsWorktree,
    manualRefresh,
  } = buildToolsSnapshot;
  const commentOwner = useMemo(
    () =>
      activeWorkspace
        ? {
            kind: "task" as const,
            workspaceId: activeWorkspace.workspaceId,
            taskId: selectedView.taskId,
          }
        : null,
    [activeWorkspace, selectedView.taskId],
  );
  const gitPanelSubjectKey = toGitPanelSubjectKey({
    workspaceId: activeWorkspace?.workspaceId ?? null,
    taskId: selectedView.taskId,
    sessionIdentity: selectedView.selectedSession.identity,
  });
  const openFile = files.open;
  const fileExplorerModel = useMemo(
    () => ({
      ...fileContext,
      isActive: isFilesActive,
      onOpenFile: (file: { rootPath: string; relativePath: string }) =>
        openFile(file, { focus: true }),
    }),
    [fileContext, isFilesActive, openFile],
  );
  // The Git panel opens files from the root of the Files tab.
  const fileRootPath = fileContext.rootPath;
  const viewFile = useMemo(
    () =>
      fileRootPath
        ? (relativePath: string) =>
            openFile({ rootPath: fileRootPath, relativePath }, { focus: true })
        : null,
    [fileRootPath, openFile],
  );
  const hasCiChecksTab = panel.tabs.some((tab) => tab.kind === "ci_checks");
  const linkedPullRequestProviderId = selectedView.selectedTask?.pullRequest?.providerId ?? null;
  const linkedPullRequestNumber = selectedView.selectedTask?.pullRequest?.number ?? null;
  const ciReviewQueryInput = useMemo<PullRequestReviewContextQueryInput | null>(
    () =>
      activeWorkspace?.workspaceId &&
      selectedView.taskId &&
      linkedPullRequestProviderId &&
      linkedPullRequestNumber &&
      pullRequestReviewUnavailableReason === null
        ? {
            workspaceId: activeWorkspace.workspaceId,
            taskId: selectedView.taskId,
            pullRequest: {
              providerId: linkedPullRequestProviderId,
              number: linkedPullRequestNumber,
            },
          }
        : null,
    [
      activeWorkspace?.workspaceId,
      linkedPullRequestNumber,
      linkedPullRequestProviderId,
      pullRequestReviewUnavailableReason,
      selectedView.taskId,
    ],
  );
  const hasLinkedPullRequest =
    linkedPullRequestProviderId !== null && linkedPullRequestNumber !== null;
  useEffect(() => {
    if (!isActive || !hasCiChecksTab || !hasLinkedPullRequest || !ciReviewQueryInput) {
      return;
    }

    void prefetchPullRequestReviewContextFromQuery(queryClient, ciReviewQueryInput);
  }, [isActive, ciReviewQueryInput, hasCiChecksTab, hasLinkedPullRequest, queryClient]);

  const ciChecksModel = useMemo(
    () =>
      hasCiChecksTab
        ? {
            isActive: isCiChecksActive,
            queryInput: ciReviewQueryInput,
            unavailableReason: pullRequestReviewUnavailableReason,
          }
        : null,
    [ciReviewQueryInput, hasCiChecksTab, isCiChecksActive, pullRequestReviewUnavailableReason],
  );
  const { openRootPaths } = files;
  // The Git job runs in the first folder, so the Files folder comes first.
  const fileQueryRoots = useMemo(() => {
    const filesRoot = fileContext.rootPath;
    if (filesRoot === null) return openRootPaths;
    return [filesRoot, ...openRootPaths.filter((rootPath) => rootPath !== filesRoot)];
  }, [fileContext.rootPath, openRootPaths]);
  const withFiles = useMemo(
    () =>
      runnerId === null
        ? undefined
        : withFileQueries(
            queryClient,
            runnerId,
            fileQueryRoots,
            JSON.stringify([gitPanelSubjectKey, diffData.worktreePath, fileContext.branchKey]),
          ),
    [
      diffData.worktreePath,
      fileContext.branchKey,
      fileQueryRoots,
      gitPanelSubjectKey,
      queryClient,
      runnerId,
    ],
  );
  const refreshWorktree = useCallback<GitDiffRefresh>(
    (mode) => refreshBuildToolsWorktree(mode, withFiles),
    [refreshBuildToolsWorktree, withFiles],
  );
  // Git feedback ends with the Git reads. File views show their own refresh and errors.
  const refreshManually = useCallback(() => {
    // Refresh also checks an unavailable provider, which blocks Detect PR.
    void refetchUnavailableGitProviders(queryClient);
    return refreshBuildToolsWorktree("hard", withFiles);
  }, [queryClient, refreshBuildToolsWorktree, withFiles]);
  const diffModel = useMemo(() => {
    const input: BuildAgentsPageDiffModelArgs<typeof gitActions> = {
      workspaceId: activeWorkspaceId,
      subjectKey: gitPanelSubjectKey,
      buildToolsSnapshot: {
        diffData,
        gitPanelContextMode,
        openInTarget,
        resolvedGitPanelBranch,
      },
      gitActions,
      selectedTask: selectedView.selectedTask,
      commentOwner,
      detectingPullRequestTaskIds,
      onDetectPullRequest,
      gitProviderContext,
      gitProviderReadError,
      openDirectoryInTool:
        runnerId === null
          ? undefined
          : (path: string, toolId: SystemOpenInToolId) =>
              hostClient.systemOpenDirectoryInTool(runnerId, path, toolId),
    };
    return {
      ...buildAgentsPageDiffModel(input),
      ...taskTargetControl,
      rebaseOntoTarget: diffData.comparisonReference ? gitActions.rebaseOntoTarget : undefined,
      refresh: refreshManually,
      isRefreshing: manualRefresh.isRefreshing,
      refreshError: manualRefresh.refreshError,
      onViewFile: viewFile,
    };
  }, [
    activeWorkspaceId,
    viewFile,
    diffData,
    gitPanelContextMode,
    openInTarget,
    resolvedGitPanelBranch,
    taskTargetControl,
    manualRefresh.isRefreshing,
    manualRefresh.refreshError,
    refreshManually,
    commentOwner,
    gitActions,
    onDetectPullRequest,
    gitProviderContext,
    gitProviderReadError,
    gitPanelSubjectKey,
    detectingPullRequestTaskIds,
    hostClient,
    runnerId,
    selectedView.selectedTask,
  ]);
  useGitCommentDraftValidation(diffModel);

  const toolsModel = useMemo<TaskExecutionToolsModel>(
    () => ({
      documentModel: documentsModel,
      gitModel: diffModel,
      fileExplorerModel,
      ciChecksModel,
    }),
    [ciChecksModel, diffModel, documentsModel, fileExplorerModel],
  );

  return { toolsModel, refreshWorktree };
}
