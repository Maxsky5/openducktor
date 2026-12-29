import type {
  AgentModelFavorite,
  GitBranch,
  GitCurrentBranch,
  GitProviderRepository,
  GitCheck,
  PathCheck,
  SettingsSnapshotRuntimePreview,
  SettingsSnapshotSaveInput,
  SettingsSnapshotSaveResult,
  TaskStoreCheck,
  IncompleteWorkspaceRemoval,
  WorkspacePathResolution,
  WorkspaceRecord,
  WorkspaceLifecycleTargetInput,
  WorkspaceRemovalInput,
  WorkspaceProviderSetupCommit,
  WorkspaceProviderSetupProgress,
  WorkspaceProviderScope,
  AgentModelFavoriteEdit,
} from "@openducktor/contracts";
import type {
  RepoAgentDefaultRole,
  ModelDefaultDraft,
  NamingModelDraft,
} from "@openducktor/frontend-core/lib/repo-agent-defaults";
import type { ObservedCheck } from "@openducktor/frontend-core/types/diagnostics";
import type { RepoSettingsInput } from "@openducktor/frontend-core/types/session-slices";

export type {
  ActiveWorkspace,
  AgentOperationsContextValue,
  AgentSessionHistoryLoadContextValue,
  AgentSessionReadModelStateContextValue,
  HostRuntimeEvents,
  HostRuntimeStatusContextValue,
  RepoAgentDefaultInput,
  RepoSettingsInput,
} from "@openducktor/frontend-core/types/session-slices";

export type WorkspaceModelDefaultsDraft = {
  defaultModel?: ModelDefaultDraft | undefined;
  /** The model that writes session titles and branch names. Only the settings edit it. */
  namingModel?: NamingModelDraft | undefined;
  agentDefaults: Partial<Record<RepoAgentDefaultRole, ModelDefaultDraft | undefined>>;
};

/**
 * The model defaults that a form shows. A saved workspace also has its ID: its repository
 * workflows add their bundled roles. A new workspace has none.
 */
export type WorkspaceModelDefaultsView = WorkspaceModelDefaultsDraft & {
  readonly workspaceId?: string | undefined;
};

export type WorkspaceStateContextValue = {
  isSwitchingWorkspace: boolean;
  isLoadingBranches: boolean;
  isSwitchingBranch: boolean;
  branchSyncDegraded: boolean;
  workspaces: WorkspaceRecord[];
  closedWorkspaces: WorkspaceRecord[];
  incompleteRemovals: IncompleteWorkspaceRemoval[];
  activeWorkspace: WorkspaceRecord | null;
  branches: GitBranch[];
  activeBranch: GitCurrentBranch | null;
  commitWorkspaceProviderSetup: (
    input: WorkspaceProviderSetupCommit,
  ) => Promise<WorkspaceProviderSetupProgress>;
  selectWorkspace: (
    workspaceId: string,
    onSelected?: () => void,
    options?: { immediate?: boolean },
  ) => Promise<void>;
  closeWorkspace: (input: WorkspaceLifecycleTargetInput) => Promise<void>;
  removeWorkspace: (input: WorkspaceRemovalInput) => Promise<void>;
  reopenWorkspace: (input: WorkspaceLifecycleTargetInput & { runnerId?: string }) => Promise<void>;
  resolveWorkspacePath: (repoPath: string, runnerId?: string) => Promise<WorkspacePathResolution>;
  reorderWorkspaces: (workspaceIds: string[]) => Promise<void>;
  refreshBranches: (force?: boolean) => Promise<void>;
  switchBranch: (branchName: string, onSwitched?: () => void) => Promise<void>;
  loadRepoSettings: () => Promise<RepoSettingsInput>;
  detectGithubRepository: (scope: WorkspaceProviderScope) => Promise<GitProviderRepository | null>;
  /** Validates a save and returns the live sessions it would stop. It writes nothing. */
  previewSettingsSnapshotRuntime: (
    snapshot: SettingsSnapshotSaveInput,
    runnerId?: string,
  ) => Promise<SettingsSnapshotRuntimePreview>;
  saveSettingsSnapshot: (
    snapshot: SettingsSnapshotSaveInput,
    runtimeConfirmation?: string,
    runnerId?: string,
  ) => Promise<SettingsSaveOutcome>;
  saveAgentModelFavorites: (favorites: AgentModelFavoriteEdit) => Promise<AgentModelFavorite[]>;
};

export type WorkspaceBranchStateContextValue = Pick<
  WorkspaceStateContextValue,
  | "activeWorkspace"
  | "branches"
  | "activeBranch"
  | "isLoadingBranches"
  | "isSwitchingBranch"
  | "branchSyncDegraded"
  | "switchBranch"
>;

export type WorkspacePresenceContextValue = {
  hasWorkspaces: boolean;
  hasLoadedWorkspaceList: boolean;
  /** True when the open and closed workspace lists both loaded and neither list is fetching. */
  workspaceRecordsAreCurrent: boolean;
  isLoadingWorkspaces: boolean;
  workspaceLoadError: Error | null;
  retryWorkspaces: () => Promise<void>;
};

export type ChecksStateContextValue = {
  pathCheck: ObservedCheck<PathCheck>;
  gitCheck: ObservedCheck<GitCheck>;
  /** The selected workspace that the task store check below describes. */
  checksWorkspaceId: string | null;
  taskStoreCheck: ObservedCheck<TaskStoreCheck>;
  isRefreshingChecks: boolean;
  /** Reruns host checks and, when a workspace is selected, workspace checks. Never starts a runtime. */
  refreshChecks: () => Promise<void>;
};

/**
 * The host result of a settings save. A written save keeps its runtime application results when
 * the local cache reload fails. `refreshError` reports that failure.
 */
export type SettingsSaveOutcome =
  | (Extract<SettingsSnapshotSaveResult, { type: "saved" | "partial" }> & {
      refreshError: string | null;
    })
  | Extract<SettingsSnapshotSaveResult, { type: "runtime_impact_changed" }>;
