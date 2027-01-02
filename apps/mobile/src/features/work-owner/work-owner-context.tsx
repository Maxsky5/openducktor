import { type ResolvedTaskCard as TaskCard } from "@openducktor/workflows";
import type {
  GitCurrentBranch,
  GitTargetBranch,
  WorkspaceRecord,
  WorkspaceSession,
} from "@openducktor/contracts";
import {
  TasksStateContext,
  useActiveWorkspaceContext,
  useRequiredContext,
} from "@openducktor/frontend-core/app-state/app-state-contexts";
import type { InlineCommentOwner } from "@openducktor/frontend-core/drafts/inline-comment-owner";
import type { DiffDataState } from "@openducktor/frontend-core/git/contracts";
import type {
  GitRefresh,
  ManualRefresh,
} from "@openducktor/frontend-core/git/refresh/use-git-refresh";
import {
  type TaskGitContextMode,
  resolveTaskExecutionFileExplorerRoot,
  resolveTaskExecutionFileExplorerTargetBranch,
} from "@openducktor/frontend-core/git/task/task-worktree-paths";
import { useTaskGitPanel } from "@openducktor/frontend-core/git/task/use-task-git-panel";
import { useGitCommentDraftValidation } from "@openducktor/frontend-core/git/use-git-comment-draft-validation";
import {
  useSessionTarget,
  useWorkspaceSessionGit,
} from "@openducktor/frontend-core/git/workspace-session/use-workspace-session-git";
import { sessionWorkFolder } from "@openducktor/frontend-core/workspace-sessions/session-work-folder";
import { useWorkspaceSessionGitPanel } from "@openducktor/frontend-core/git/workspace-session/use-workspace-session-git-panel";
import { agentSessionListQueryOptions } from "@openducktor/frontend-core/queries/agent-sessions";
import { currentBranchQueryOptions } from "@openducktor/frontend-core/queries/git";
import { useRunnerSelection } from "@openducktor/frontend-core/queries/runners";
import {
  repoConfigQueryOptions,
  toRepoSettingsInput,
} from "@openducktor/frontend-core/queries/workspace";
import { workspaceSessionTitle } from "@openducktor/frontend-core/sessions/agent-orchestrator/session-read-model/workspace-session-records";
import { workspaceSessionListQueryOptions } from "@openducktor/frontend-core/queries/workspace-sessions";
import {
  useSelectedCheckout,
  useSelectedWorkspaceAccess,
} from "@openducktor/frontend-core/workspaces/use-workspace-checkout";
import type {
  WorkspaceAccessRef,
  WorkspaceCheckoutRef,
} from "@openducktor/frontend-core/workspaces/workspace-runner";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useRoute } from "expo-router";
import {
  createContext,
  type PropsWithChildren,
  type ReactElement,
  use,
  useCallback,
  useMemo,
} from "react";
import { appStateVisibility } from "@/composition/app-visibility";
import { useScreenInView } from "@/navigation/use-screen-in-view";
import { useFocusGitRefresh } from "./use-focus-git-refresh";
import {
  chatFeedbackTarget,
  checkoutUnavailable,
  type PendingOwnerResolution,
  resolveChatOwner,
  taskFeedbackTarget,
  type WorkOwnerFeedbackTarget,
} from "./work-owner-model";
import { type WorkOwnerRef, workOwnerRefKey } from "./work-owner-params";
import { useTaskOwnerResolution, useWorkspaceListRead } from "./use-task-owner-resolution";

/** The comparison branch choice of a work owner, as the desktop Git panel target control. */
export type WorkOwnerComparisonChoice = {
  target: GitTargetBranch | null;
  /** True for a chat in the repository root, which can compare with its tracked upstream. */
  allowUpstream: boolean;
  /** True when the choice sends a host command: a task saves its target branch. */
  command: boolean;
  /** What the choice changes. */
  hint: string;
  /** Applies the choice. A failure shows as a toast. */
  apply: (target: GitTargetBranch) => void;
};

/** The Git and file context of a work owner. */
type WorkOwnerGit = {
  diffData: DiffDataState;
  /** `repository` for a chat in the repository root, which compares with its upstream. */
  contextMode: TaskGitContextMode;
  /** The task worktree or chat directory, or null while it is unknown. */
  workingDirectory: string | null;
  /** True while the directory or its checkout resolves, before the file tree can read. */
  workingDirectoryPending: boolean;
  /** Why Git and files cannot read the directory, or null when they can or it still resolves. */
  workingDirectoryUnavailableReason: string | null;
  currentBranch: GitCurrentBranch | null;
  /** The label of the comparison target, such as `origin/main`. */
  targetBranch: string;
  /** The comparison branch choice, or null when this screen cannot change it. */
  comparisonChoice: WorkOwnerComparisonChoice | null;
  /** The checkout key of the file tree reads. */
  fileTreeBranchKey: string;
  /** The comparison reference of the file tree Git markers, or null for local markers only. */
  fileTreeTargetBranch: string | null;
  refresh: GitRefresh;
  manualRefresh: ManualRefresh;
};

/** A task or chat with the data that its work views share. */
export type WorkOwner = {
  ref: WorkOwnerRef;
  /** A stable key of the owner, for view state. */
  key: string;
  workspace: WorkspaceRecord;
  /**
   * The workspace on the runner of the owner. A chat owner always has one. Views that read the
   * folder show `checkoutState` without it. Git views need its repository folder too.
   */
  checkout: WorkspaceAccessRef | null;
  /** Why `checkout` is null: its runner still loads or cannot give the folder. */
  checkoutState: UnresolvedOwnerState | null;
  title: string;
  task: TaskCard | null;
  record: WorkspaceSession | null;
  commentOwner: InlineCommentOwner;
  /** The agent that receives feedback and conflict requests. */
  recipientLabel: "Builder" | "agent";
  feedback: WorkOwnerFeedbackTarget;
  git: WorkOwnerGit;
};

/** A work owner whose folder a view can read now: a checkout, or a session folder of No project. */
export type ReadableWorkOwner = WorkOwner & { checkout: WorkspaceAccessRef };

/** A work owner whose workspace has a repository folder on the host. */
export type CheckedOutWorkOwner = WorkOwner & { checkout: WorkspaceCheckoutRef };

export type UnresolvedOwnerState =
  | { status: "loading"; label: string }
  | (Omit<Extract<PendingOwnerResolution, { status: "error" }>, "canRetry"> & {
      retry: (() => void) | null;
    });

export type WorkOwnerState = UnresolvedOwnerState | { status: "ready"; owner: WorkOwner };

const WorkOwnerContext = createContext<WorkOwnerState | null>(null);

/**
 * The owner of the work views on this screen. Read it under `WorkOwnerProvider`. The state is
 * `loading` until the workspace and the task or chat load, and `error` when they cannot load.
 */
export const useWorkOwner = (): WorkOwnerState => {
  const state = use(WorkOwnerContext);
  if (!state) throw new Error("Work views need a WorkOwnerProvider for their task or session.");
  return state;
};

export type WorkOwnerProviderProps = PropsWithChildren<{
  ownerRef: WorkOwnerRef;
  /**
   * True when the screen shows changes, so the local and branch diffs read while it has focus.
   * Other views read only the directory, the branch, and the comparison target.
   */
  diffs: boolean;
}>;

/**
 * Resolves a task or chat for its work views: the workspace and repository, the task worktree or
 * chat directory, the current and target branch, the Git reads, and the session for feedback.
 */
export function WorkOwnerProvider({
  ownerRef,
  diffs,
  children,
}: WorkOwnerProviderProps): ReactElement {
  return ownerRef.kind === "task" ? (
    <TaskOwnerSource ownerRef={ownerRef} diffs={diffs}>
      {children}
    </TaskOwnerSource>
  ) : (
    <ChatOwnerSource ownerRef={ownerRef} diffs={diffs}>
      {children}
    </ChatOwnerSource>
  );
}

const toOwnerState = (
  resolution: PendingOwnerResolution,
  retry: () => void,
): UnresolvedOwnerState => {
  if (resolution.status === "loading") return resolution;
  const { canRetry, ...error } = resolution;
  return { ...error, retry: canRetry ? retry : null };
};

type TaskOwnerRef = Extract<WorkOwnerRef, { kind: "task" }>;

/**
 * The Git reads of a task worktree for its work views: the diffs while `showsDiffs` is true, the
 * worktree, the branches, and the file tree root. Restored comments of files that left the diff
 * stop being sendable.
 */
const useTaskWorkGit = ({
  ownerRef,
  workspaceResolved,
  checkout,
  task,
  commentOwner,
  showsDiffs,
}: {
  ownerRef: TaskOwnerRef;
  workspaceResolved: boolean;
  checkout: WorkspaceCheckoutRef | null;
  task: TaskCard | null;
  commentOwner: InlineCommentOwner | null;
  showsDiffs: boolean;
}) => {
  const queryClient = useQueryClient();
  const repoConfig = useQuery({
    ...repoConfigQueryOptions(ownerRef.workspaceId, checkout?.runnerId),
    enabled: workspaceResolved,
  });
  const repoSettings = useMemo(
    () => (repoConfig.data ? toRepoSettingsInput(repoConfig.data) : null),
    [repoConfig.data],
  );
  const loadRepoSettings = useCallback(
    async () =>
      toRepoSettingsInput(
        await queryClient.fetchQuery({
          ...repoConfigQueryOptions(ownerRef.workspaceId, checkout?.runnerId),
          staleTime: 0,
        }),
      ),
    [ownerRef.workspaceId, queryClient, checkout?.runnerId],
  );
  const panel = useTaskGitPanel({
    repo: task ? checkout : null,
    taskId: task?.id ?? null,
    contextMode: "worktree",
    sessionWorktreePath: null,
    viewKey: JSON.stringify([ownerRef.workspaceId, ownerRef.taskId]),
    repositoryBranchKey: null,
    savedTarget: task?.targetBranch,
    savedTargetError: task?.targetBranchError ?? null,
    taskWorktreeVersion: task?.updatedAt ?? null,
    repoSettings,
    repoSettingsError: repoConfig.error,
    loadRepoSettings,
    isEnabled: showsDiffs && task !== null,
    resolveWorktree: true,
    hasSelectedTask: task !== null,
    refreshOnFocus: showsDiffs && task !== null,
    visibility: appStateVisibility,
  });
  const { diffData, worktree, targetBranchState, comparison } = panel;
  useGitCommentDraftValidation({
    commentOwner,
    targetBranch: comparison.resolvedTarget,
    comparisonUnavailableReason: diffData.comparisonUnavailableReason ?? null,
    scopeStatesByScope: diffData.scopeStatesByScope,
    loadedScopesByScope: diffData.loadedScopesByScope,
  });
  const fileRoot = resolveTaskExecutionFileExplorerRoot({
    workspaceRepoPath: checkout?.repoPath ?? null,
    contextMode: "worktree",
    worktreePath: worktree.path,
    isWorktreeResolving: worktree.isResolving,
    worktreeError: worktree.error,
  });
  const workingDirectoryPending =
    fileRoot.rootPath === null ? worktree.isResolving : !panel.branchSettled;
  const fileTreeTargetBranch = resolveTaskExecutionFileExplorerTargetBranch({
    contextMode: "worktree",
    targetBranch: diffData.comparisonReference ?? null,
    upstreamStatus: diffData.upstreamStatus,
    hasLoadedRepositoryStatus: diffData.loadedScopesByScope.uncommitted,
    targetBranchValidationError: targetBranchState.validationError,
  });
  return { panel, fileRoot, workingDirectoryPending, fileTreeTargetBranch };
};

/**
 * The target branch choice of a task. It saves the task target branch, as the desktop task Git
 * panel does. Task commands run in the selected workspace, so another workspace shows it read-only.
 */
const useTaskComparisonChoice = (
  ownerRef: TaskOwnerRef,
  target: GitTargetBranch | null,
): WorkOwnerComparisonChoice | null => {
  const { setTaskTargetBranch } = useRequiredContext(TasksStateContext, "TaskOwnerSource");
  const { activeWorkspace } = useActiveWorkspaceContext();
  const selected = activeWorkspace?.workspaceId === ownerRef.workspaceId;
  const { taskId } = ownerRef;
  return useMemo(
    () =>
      selected
        ? {
            target,
            allowUpstream: false,
            command: true,
            hint: "The task saves this target branch. The Builder merges into it.",
            apply: (next) => {
              // The task mutation shows its own failure toast.
              setTaskTargetBranch(taskId, next).catch(() => {});
            },
          }
        : null,
    [selected, setTaskTargetBranch, target, taskId],
  );
};

function TaskOwnerSource({
  ownerRef,
  diffs,
  children,
}: PropsWithChildren<{ ownerRef: TaskOwnerRef; diffs: boolean }>) {
  const { isPreloaded } = useRoute();
  const showsDiffs = useScreenInView() && diffs;
  const { resolution, workspace, retry } = useTaskOwnerResolution(ownerRef);
  const resolved = resolution.status === "ready" ? resolution.owner : null;
  const task = resolved?.task ?? null;
  const runner = useRunnerSelection(workspace, null, task?.runnerId ?? task?.pendingRunnerId);
  const checkout = useSelectedCheckout(workspace, runner);
  const { panel, fileRoot, workingDirectoryPending, fileTreeTargetBranch } = useTaskWorkGit({
    ownerRef,
    workspaceResolved: workspace !== null,
    checkout,
    task,
    commentOwner: isPreloaded ? null : (resolved?.commentOwner ?? null),
    showsDiffs,
  });
  const { diffData, worktree } = panel;
  useFocusGitRefresh({
    enabled: showsDiffs && task !== null,
    loaded: diffData.loadedScopesByScope.uncommitted,
    refresh: panel.refresh,
  });
  const comparisonChoice = useTaskComparisonChoice(ownerRef, panel.comparison.target);
  const sessionsQuery = useQuery({
    ...agentSessionListQueryOptions({ workspaceId: ownerRef.workspaceId }, ownerRef.taskId),
    enabled: workspace !== null && task !== null,
  });
  const { refetch: refetchSessions } = sessionsQuery;
  const retrySessions = useCallback(() => {
    void refetchSessions();
  }, [refetchSessions]);
  const feedback = useMemo(
    () =>
      taskFeedbackTarget(
        ownerRef.workspaceId,
        {
          data: sessionsQuery.data,
          error: sessionsQuery.error,
          isPending: sessionsQuery.isPending,
        },
        worktree.path,
        retrySessions,
        task
          ? (task.taskWorkflow.roles.find(({ id }) =>
              task.taskWorkflow.definition.steps.some(
                (step) =>
                  step.kind === "agent" &&
                  step.roleId === id &&
                  step.launchActions.some((launch) => launch.context === "human_feedback"),
              ),
            ) ?? null)
          : null,
      ),
    [
      ownerRef.workspaceId,
      task,
      retrySessions,
      sessionsQuery.data,
      sessionsQuery.error,
      sessionsQuery.isPending,
      worktree.path,
    ],
  );
  const state = useMemo<WorkOwnerState>(() => {
    if (resolution.status !== "ready") return toOwnerState(resolution, retry);
    const { owner } = resolution;
    return {
      status: "ready",
      owner: {
        ref: ownerRef,
        key: workOwnerRefKey(ownerRef),
        workspace: owner.workspace,
        checkout,
        checkoutState: checkout
          ? null
          : toOwnerState(checkoutUnavailable(owner.workspace, runner), retry),
        title: owner.task.title,
        task: owner.task,
        record: null,
        commentOwner: owner.commentOwner,
        recipientLabel: "Builder",
        feedback,
        git: {
          diffData,
          contextMode: "worktree",
          workingDirectory: fileRoot.rootPath,
          workingDirectoryPending,
          workingDirectoryUnavailableReason: workingDirectoryPending
            ? null
            : fileRoot.unavailableReason,
          currentBranch: panel.currentBranch,
          targetBranch: diffData.targetBranch,
          comparisonChoice,
          fileTreeBranchKey: diffData.branch ?? "__unknown_branch__",
          fileTreeTargetBranch,
          refresh: panel.refresh,
          manualRefresh: panel.manualRefresh,
        },
      },
    };
  }, [
    checkout,
    comparisonChoice,
    diffData,
    feedback,
    fileRoot.rootPath,
    fileRoot.unavailableReason,
    fileTreeTargetBranch,
    ownerRef,
    panel.currentBranch,
    panel.manualRefresh,
    panel.refresh,
    resolution,
    retry,
    runner,
    workingDirectoryPending,
  ]);
  return <WorkOwnerContext value={state}>{children}</WorkOwnerContext>;
}

export function useChatOwnerResolution(ownerRef: Extract<WorkOwnerRef, { kind: "chat" }>) {
  const workspaces = useWorkspaceListRead();
  const recordsQuery = useQuery(workspaceSessionListQueryOptions(ownerRef.workspaceId));
  const resolution = useMemo(
    () =>
      resolveChatOwner(ownerRef, workspaces.read, {
        data: recordsQuery.data,
        error: recordsQuery.error,
        isPending: recordsQuery.isPending,
      }),
    [ownerRef, recordsQuery.data, recordsQuery.error, recordsQuery.isPending, workspaces.read],
  );
  const { refetch: refetchWorkspaces } = workspaces;
  const { refetch: refetchRecords } = recordsQuery;
  const retry = useCallback(() => {
    void refetchWorkspaces();
    void refetchRecords();
  }, [refetchRecords, refetchWorkspaces]);
  const workspace = resolution.status === "ready" ? resolution.owner.workspace : null;
  return { resolution, workspace, retry };
}

function ChatOwnerSource({
  ownerRef,
  diffs,
  children,
}: PropsWithChildren<{ ownerRef: Extract<WorkOwnerRef, { kind: "chat" }>; diffs: boolean }>) {
  const { resolution, workspace, retry } = useChatOwnerResolution(ownerRef);
  const runner = useRunnerSelection(workspace, null, ownerRef.runnerId);
  const checkout = useSelectedWorkspaceAccess(workspace, runner);
  if (resolution.status !== "ready") {
    return <WorkOwnerContext value={toOwnerState(resolution, retry)}>{children}</WorkOwnerContext>;
  }
  const { owner } = resolution;
  if (!checkout) {
    const state = toOwnerState(checkoutUnavailable(owner.workspace, runner), retry);
    return <WorkOwnerContext value={state}>{children}</WorkOwnerContext>;
  }
  // The Git hooks need the saved chat, so they mount once it loads.
  return (
    <ChatGitSource
      ownerRef={ownerRef}
      diffs={diffs}
      workspace={owner.workspace}
      checkout={checkout}
      record={owner.record}
      commentOwner={owner.commentOwner}
      title={workspaceSessionTitle(owner.record)}
    >
      {children}
    </ChatGitSource>
  );
}

function ChatGitSource({
  ownerRef,
  diffs,
  workspace,
  checkout,
  record,
  commentOwner,
  title,
  children,
}: PropsWithChildren<{
  ownerRef: Extract<WorkOwnerRef, { kind: "chat" }>;
  diffs: boolean;
  workspace: WorkspaceRecord;
  checkout: WorkspaceAccessRef;
  record: WorkspaceSession;
  commentOwner: InlineCommentOwner;
  title: string;
}>): ReactElement {
  const showsDiffs = useScreenInView() && diffs;
  const isRepositoryRoot = record.executionTarget.kind === "local_repo_root";
  // The Git hooks read nothing for No project, which has no repository folder.
  const repo = useMemo(() => ({ ...checkout, repoPath: checkout.repoPath ?? "" }), [checkout]);
  // The repository root uses the workspace checkout, as the desktop workspace branch does.
  const rootBranch = useQuery({
    ...currentBranchQueryOptions(repo),
    enabled: isRepositoryRoot,
  });
  const subject = { kind: "session" as const, record };
  const savedTarget = useSessionTarget(workspace.workspaceId, subject);
  const sessionGit = useWorkspaceSessionGit({
    repo,
    folder: sessionWorkFolder(subject, repo.repoPath),
    target: savedTarget,
    activeBranch: rootBranch.data ?? null,
    isSwitchingBranch: false,
    visibility: appStateVisibility,
  });
  const { branch, workingDirectory } = sessionGit;
  const panel = useWorkspaceSessionGitPanel({
    isVisible: showsDiffs,
    repo,
    sessionId: record.id,
    git: sessionGit,
    visibility: appStateVisibility,
  });
  useFocusGitRefresh({
    enabled: showsDiffs,
    loaded: panel.diffData.loadedScopesByScope.uncommitted,
    refresh: panel.refresh,
  });
  const { target } = sessionGit;
  const { applyTarget } = savedTarget;
  const comparisonChoice = useMemo<WorkOwnerComparisonChoice>(
    () => ({
      target,
      allowUpstream: isRepositoryRoot,
      command: false,
      hint: "This choice applies only to this session, until the app restarts.",
      apply: (next) => {
        void applyTarget(next);
      },
    }),
    [applyTarget, isRepositoryRoot, target],
  );
  const workingDirectoryPending = workingDirectory !== null && !branch.branchReady;
  const workingDirectoryUnavailableReason = workingDirectory
    ? null
    : "The selected working directory is unavailable.";
  const state = useMemo<WorkOwnerState>(
    () => ({
      status: "ready",
      owner: {
        ref: ownerRef,
        key: workOwnerRefKey(ownerRef),
        workspace,
        checkout,
        checkoutState: null,
        title,
        task: null,
        record,
        commentOwner,
        recipientLabel: "agent",
        feedback: chatFeedbackTarget(ownerRef),
        git: {
          diffData: {
            ...panel.diffData,
            isLoading: panel.diffData.isLoading || !branch.branchReady,
          },
          contextMode: isRepositoryRoot ? "repository" : "worktree",
          workingDirectory,
          workingDirectoryPending,
          workingDirectoryUnavailableReason,
          currentBranch: branch.currentBranch,
          targetBranch: panel.diffData.targetBranch,
          comparisonChoice,
          fileTreeBranchKey: branch.branchKey,
          fileTreeTargetBranch: panel.resolvedTarget,
          refresh: panel.refresh,
          manualRefresh: panel.manualRefresh,
        },
      },
    }),
    [
      branch.branchKey,
      branch.branchReady,
      branch.currentBranch,
      checkout,
      commentOwner,
      comparisonChoice,
      isRepositoryRoot,
      ownerRef,
      panel.diffData,
      panel.manualRefresh,
      panel.refresh,
      panel.resolvedTarget,
      record,
      title,
      workingDirectory,
      workingDirectoryPending,
      workingDirectoryUnavailableReason,
      workspace,
    ],
  );
  return <WorkOwnerContext value={state}>{children}</WorkOwnerContext>;
}
