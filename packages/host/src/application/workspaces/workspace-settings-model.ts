import {
  checkoutBinding,
  type AgentModelFavorite,
  type CustomAgentRole,
  type CustomAgentRoleInput,
  type EffectiveRepoConfig,
  type GlobalConfig,
  type KanbanTaskCardView,
  type RepoConfig,
  type RemoteAccessSettings,
  type RunnerWorkspaceRef,
  type RuntimeProfileSettings,
  repoConfigSchema,
  type SettingsSnapshot,
  type SettingsSnapshotSaveInput,
  type SidebarSessionGrouping,
  settingsSnapshotSchema,
  type ThemePreference,
  type UsageSource,
  type WorkspaceCatalog,
  type WorkspacePathResolution,
  type WorkspaceRecord,
  type WorkspaceAgentStudioStateAction,
  type WorkspaceRemovalPhase,
  type WorkspaceRemovalRecord,
  type WorkspaceRef,
  type WorkspaceSession,
} from "@openducktor/contracts";
import { Effect } from "effect";
import type { FilesystemPort } from "../../ports/filesystem-port";
import type { RuntimeProfilePlan } from "../runtimes/runtime-profile-settings";
import type { ReviewedRunnerSettingsCommit } from "./runner-settings-commit";
import { workspaceRecordForId } from "./workspace-catalog-model";
import type {
  LocalRepoConfig,
  RepoSettingsRead,
  RepoSettingsWithModels,
} from "./shared-repo-settings-reads";
import type { SharedFilesTrustChange } from "@openducktor/contracts/runner-link";
import {
  errorMessage,
  type HostInvariantErrorAggregate,
  HostOperationError,
  type HostOperationErrorAggregate,
  HostValidationError,
  type HostValidationErrorAggregate,
} from "../../effect/host-errors";
import type {
  SettingsConfigError,
  SettingsConfigPort,
  SettingsConfigChange,
  SettingsConfigPersistence,
  WorkspaceCatalogCheckout,
} from "../../ports/settings-config-port";

export type WorkspaceSettingsError =
  | HostOperationErrorAggregate
  | HostInvariantErrorAggregate
  | HostValidationErrorAggregate
  | SettingsConfigError;

/** The settings reads of an operation that uses no default model, which a runner can also serve. */
export type RepoSettingsReader = {
  readRepoSettings(
    workspace: string | WorkspaceRef,
  ): Effect.Effect<RepoSettingsRead, WorkspaceSettingsError>;
};

export type WorkspaceSettingsService = {
  readRemoteAccessSettings(): Effect.Effect<RemoteAccessSettings, WorkspaceSettingsError>;
  saveRemoteAccessSettings(
    settings: RemoteAccessSettings,
  ): Effect.Effect<void, WorkspaceSettingsError>;
  listCustomAgentRoles(): Effect.Effect<CustomAgentRole[], WorkspaceSettingsError>;
  createCustomAgentRole(
    input: CustomAgentRoleInput,
  ): Effect.Effect<CustomAgentRole, WorkspaceSettingsError>;
  updateCustomAgentRole(
    id: string,
    input: CustomAgentRoleInput,
  ): Effect.Effect<CustomAgentRole, WorkspaceSettingsError>;
  deleteCustomAgentRole(id: string): Effect.Effect<void, WorkspaceSettingsError>;
  listWorkspaces(): Effect.Effect<WorkspaceRecord[], WorkspaceSettingsError>;
  getWorkspaceCatalog(): Effect.Effect<WorkspaceCatalog, WorkspaceSettingsError>;
  addWorkspace(input: WorkspaceAddInput): Effect.Effect<WorkspaceRecord, WorkspaceSettingsError>;
  /**
   * Creates No project at its first use. With `firstSession`, it saves both in one transaction, so a
   * failure saves neither. When No project exists, it saves nothing and `created` is false.
   */
  ensureNoProjectWorkspace(
    firstSession?: WorkspaceSession,
  ): Effect.Effect<{ readonly created: boolean }, WorkspaceSettingsError>;
  selectWorkspace(workspaceId: string): Effect.Effect<WorkspaceRecord, WorkspaceSettingsError>;
  closeWorkspace(workspaceId: string): Effect.Effect<WorkspaceCatalog, WorkspaceSettingsError>;
  reopenWorkspace(workspaceId: string): Effect.Effect<WorkspaceCatalog, WorkspaceSettingsError>;
  resolveWorkspacePath(
    repoPath: string,
  ): Effect.Effect<WorkspacePathResolution, WorkspaceSettingsError>;
  removeWorkspaceRegistration(
    workspaceId: string,
  ): Effect.Effect<WorkspaceCatalog, WorkspaceSettingsError>;
  beginWorkspaceRemoval(input: {
    workspaceId: string;
    removeTaskWorktrees: boolean;
  }): Effect.Effect<WorkspaceRemovalRecord, WorkspaceSettingsError>;
  /**
   * Saves the phase of a removal on the server and its pending worktree on the runner, so a retry
   * continues with the same worktree.
   */
  recordWorkspaceRemovalProgress(input: {
    workspaceId: string;
    phase: WorkspaceRemovalPhase;
    pendingWorktreePath: string | null;
  }): Effect.Effect<void, WorkspaceSettingsError>;
  /** The worktree that a stopped removal removes next. */
  readPendingRemovalWorktree(
    workspaceId: string,
  ): Effect.Effect<string | null, WorkspaceSettingsError>;
  reorderWorkspaces(
    workspaceOrder: string[],
  ): Effect.Effect<WorkspaceRecord[], WorkspaceSettingsError>;
  /**
   * The settings of a workspace for one operation. A trusted checkout reads its settings file once.
   * The operation reads shared values through `requireShared`. With a scope, the read fails when
   * the workspace no longer matches it.
   */
  readRepoSettings(
    workspace: string | WorkspaceRef,
  ): Effect.Effect<RepoSettingsWithModels, WorkspaceSettingsError>;
  /**
   * The effective settings of a workspace for a client. A broken shared file does not fail the
   * read: blocked settings keep their local values and `blockedSharedSettings` names them.
   */
  getEffectiveRepoConfig(
    workspace: string | WorkspaceRef,
    source?: "server" | "checkout",
  ): Effect.Effect<EffectiveRepoConfig, WorkspaceSettingsError>;
  /** Changes the trust of the shared files of the workspace of `scope`. */
  changeSharedFilesTrust(
    scope: WorkspaceRef,
    change: SharedFilesTrustChange,
    expectedRepoPath: string,
  ): Effect.Effect<void, WorkspaceSettingsError>;
  /**
   * The saved identity and paths, for callers that use no shared setting. It reads no file. With a
   * scope, the read fails when the workspace no longer matches it.
   */
  getLocalRepoConfig(
    workspace: string | WorkspaceRef,
  ): Effect.Effect<LocalRepoConfig, WorkspaceSettingsError>;
  getLocalRepoConfigByRepoPath(
    repoPath: string,
  ): Effect.Effect<LocalRepoConfig, WorkspaceSettingsError>;
  replaceAgentStudioState(
    workspaceId: string,
    state: RepoConfig["agentStudioState"],
  ): Effect.Effect<RepoConfig, WorkspaceSettingsError>;
  applyAgentStudioStateAction(
    workspaceId: string,
    action: WorkspaceAgentStudioStateAction,
  ): Effect.Effect<RepoConfig, WorkspaceSettingsError>;
  /** Replaces the git provider settings of a workspace, for workspace provider setup. */
  updateRepoGitConfig(
    workspaceId: string,
    git: RepoConfig["git"],
  ): Effect.Effect<WorkspaceRecord, WorkspaceSettingsError>;
  getSettingsSnapshot(): Effect.Effect<SettingsSnapshot, WorkspaceSettingsError>;
  /** Validates a settings save without writing it. */
  prepareSettingsSnapshot(
    snapshot: SettingsSnapshotSaveInput,
  ): Effect.Effect<PreparedSettingsSnapshot, WorkspaceSettingsError>;
  /**
   * Lets `commit` decide whether to run `write` for a prepared save. `write` applies the
   * prepared edits to the current settings in the write transaction. The whole call holds the
   * config write lock.
   */
  saveSettingsSnapshotWith<A, E>(
    prepared: PreparedSettingsSnapshot,
    commit: (
      write: Effect.Effect<SettingsWriteResult, WorkspaceSettingsError>,
    ) => Effect.Effect<A, E>,
  ): Effect.Effect<A, E | WorkspaceSettingsError>;
  updateKanbanTaskCardView(
    taskCardView: KanbanTaskCardView,
  ): Effect.Effect<KanbanTaskCardView, WorkspaceSettingsError>;
  updateSidebarSessionGrouping(
    grouping: SidebarSessionGrouping,
  ): Effect.Effect<SidebarSessionGrouping, WorkspaceSettingsError>;
  /** Reads only the server settings, so it never waits for a runner. */
  getTheme(): Effect.Effect<ThemePreference, WorkspaceSettingsError>;
  setTheme(theme: ThemePreference): Effect.Effect<void, WorkspaceSettingsError>;
};
export type SettingsWriteResult = SettingsConfigPersistence & {
  workspaces: WorkspaceRecord[];
};
export type PreparedSettingsSnapshot = {
  readonly edits: SettingsSnapshotSaveInput;
  readonly current: GlobalConfig;
  readonly next: GlobalConfig;
  readonly profilePlan: RuntimeProfilePlan | null;
  /**
   * The runner part of the save: the profile edit, which the runner plans again, the machine
   * settings, and the checkouts. It is null when the save changes nothing on the runner.
   */
  readonly runnerCommit: ReviewedRunnerSettingsCommit | null;
};
/** A new workspace: its server settings and the folder of its checkout on the runner. */
export type WorkspaceAddInput = {
  repoPath: string;
  workspaceId: string;
  workspaceName: string;
  abbreviation?: string | undefined;
  tileColor?: string | undefined;
  defaultTargetBranch: RepoConfig["defaultTargetBranch"];
  branchAutoUpdate?: RepoConfig["branchAutoUpdate"] | undefined;
  git?: RepoConfig["git"];
  defaultModel?: RepoConfig["defaultModel"];
  namingModel?: RepoConfig["namingModel"];
  agentDefaults?: RepoConfig["agentDefaults"];
  onRegistered?: (workspace: WorkspaceRecord) => void;
};
export const touchRecentWorkspace = (
  config: Pick<GlobalConfig, "recentWorkspaces">,
  workspaceId: string,
): void => {
  config.recentWorkspaces = [
    workspaceId,
    ...config.recentWorkspaces.filter((entry) => entry !== workspaceId),
  ].slice(0, 20);
};
export const toSettingsSnapshot = (
  config: GlobalConfig,
  agentModelFavorites: readonly AgentModelFavorite[],
  runtimeProfiles?: readonly RuntimeProfileSettings[],
  usageSources?: readonly UsageSource[],
): SettingsSnapshot =>
  settingsSnapshotSchema.parse({
    ...config,
    agentModelFavorites,
    workspaces: Object.fromEntries(
      Object.entries(config.workspaces).filter(
        ([, repoConfig]) => !repoConfig.closed && repoConfig.removal === undefined,
      ),
    ),
    runtimeProfiles,
    usageSources,
  });
export const validateGitRepoPath = (
  filesystem: Pick<FilesystemPort, "canonicalize" | "exists" | "join">,
  repoPath: string,
) =>
  Effect.gen(function* () {
    if (!(yield* filesystem.exists(repoPath))) {
      return yield* Effect.fail(
        new HostValidationError({
          message: `Workspace path does not exist: ${repoPath}`,
          field: "repoPath",
        }),
      );
    }
    if (!(yield* filesystem.exists(filesystem.join(repoPath, ".git")))) {
      return yield* Effect.fail(
        new HostValidationError({
          message: `Workspace is not a git repository: ${repoPath}`,
          field: "repoPath",
        }),
      );
    }
    return yield* filesystem.canonicalize(repoPath).pipe(
      Effect.mapError(
        (error) =>
          new HostValidationError({
            message: `Failed canonicalizing workspace path ${repoPath}: ${String(error)}`,
            field: "repoPath",
            cause: error,
          }),
      ),
    );
  });
export const validateAndNormalizeRepoConfig = (
  filesystem: Parameters<typeof validateGitRepoPath>[0],
  { repoPath, ...fields }: WorkspaceAddInput,
  runnerId: string,
) =>
  Effect.gen(function* () {
    const canonicalRepoPath = yield* validateGitRepoPath(filesystem, repoPath);
    return yield* Effect.try({
      try: () =>
        repoConfigSchema.parse({
          ...fields,
          checkouts: [{ runnerId, checkout: { repoPath: canonicalRepoPath } }],
        }),
      catch: (cause) => new HostValidationError({ message: errorMessage(cause), cause }),
    });
  });
export const ensureRepoPathAvailable = (
  workspaces: readonly Pick<RepoConfig, "workspaceId" | "checkouts">[],
  repoPath: string,
  currentWorkspaceId?: string,
  runnerId?: string,
): void => {
  const conflict = workspaces.find(
    (workspace) =>
      workspace.checkouts.some(
        (binding) =>
          (!runnerId || binding.runnerId === runnerId) && binding.checkout?.repoPath === repoPath,
      ) && workspace.workspaceId !== currentWorkspaceId,
  );
  if (conflict) {
    throw new HostValidationError({
      field: "repoPath",
      message: `Repository path is already registered to workspace ${conflict.workspaceId}: ${repoPath}`,
    });
  }
};
/** Fails when the catalog has the workspace ID, or another workspace with the repository path. */
export const requireRegistrable = (
  catalog: readonly Pick<RepoConfig, "workspaceId" | "checkouts">[],
  workspaceId: string,
  repoPath: string,
  runnerId: string,
): void => {
  if (catalog.some((workspace) => workspace.workspaceId === workspaceId))
    throw new HostValidationError({
      field: "workspaceId",
      message: `Workspace already exists in config: ${workspaceId}`,
    });
  ensureRepoPathAvailable(catalog, repoPath, undefined, runnerId);
};
/**
 * Saves a workspace change, and returns the workspace with `checkout`, its checkout on the runner
 * with the worktree bases that the runner resolved for it.
 */
export const saveAndReturnWorkspaceRecord = (
  settingsConfig: SettingsConfigPort,
  change: SettingsConfigChange,
  workspaceId: string,
  checkout: WorkspaceCatalogCheckout | null,
  onRegistered?: (workspace: WorkspaceRecord) => void,
  binding?: RunnerWorkspaceRef,
) =>
  Effect.gen(function* () {
    const result = yield* settingsConfig.applyConfigChange(change, [workspaceId], { binding });
    const saved = result.config.workspaces[workspaceId];
    // The server committed the workspace. Report it before a failed preferences step, so that
    // the caller keeps the saved registration.
    const record = workspaceRecordForId(
      {
        ...result.config,
        workspaces: saved
          ? { [workspaceId]: { ...saved, checkouts: checkout ? [checkoutBinding(checkout)] : [] } }
          : {},
      },
      workspaceId,
    );
    onRegistered?.(record);
    if (result.preferences !== "saved" && result.preferences !== "unchanged")
      return yield* new HostOperationError({
        operation: "settingsConfig.updateConfig",
        message: `Shared settings saved, but preferences could not be saved. Reload to confirm the saved settings before retrying. ${result.preferences.message}`,
      });
    return record;
  });
export const requireConfiguredWorkspace = <Workspace>(
  config: { readonly workspaces: Record<string, Workspace> },
  workspaceId: string,
): Workspace => {
  const existing = config.workspaces[workspaceId];
  if (!existing) {
    throw new HostValidationError({
      field: "workspaceId",
      message: `Workspace not found in config: ${workspaceId}. Add/select the workspace before updating configuration.`,
    });
  }
  return existing;
};
