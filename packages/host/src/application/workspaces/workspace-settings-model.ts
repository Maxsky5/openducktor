import {
  checkoutBinding,
  type AgentModelFavorite,
  type AgentModelFavoriteEdit,
  type CustomAgentRole,
  type CustomAgentRoleInput,
  DEFAULT_BRANCH_PREFIX,
  type EffectiveRepoConfig,
  type GlobalConfig,
  type KanbanTaskCardView,
  type RepoConfig,
  type RemoteAccessSettings,
  type RepoHooks,
  type RuntimeProfileSettings,
  repoConfigSchema,
  repoHooksSchema,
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
} from "@openducktor/contracts";
import { Effect } from "effect";
import type { FilesystemPort } from "../../ports/filesystem-port";
import type { LoadedGlobalConfig } from "../../config/global-config";
import { serverConfigSchema } from "../../config/server-settings";
import type { RuntimeProfilePlan } from "../runtimes/runtime-profile-settings";
import type { ReviewedRunnerSettingsCommit } from "./runner-settings-commit";
import { workspaceRecordForId } from "./workspace-catalog-model";
import type { LocalRepoConfig, RepoSettingsRead } from "./shared-repo-settings-reads";
import type { SharedFilesTrustChange } from "@openducktor/contracts/runner-link";
import {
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

type RequiredRepoConfigDraftKey =
  | "defaultModel"
  | "defaultTargetBranch"
  | "workspaceId"
  | "workspaceName";
/** A new workspace: its server settings and the folder of its checkout on the runner. */
export type RepoConfigDraft = Pick<RepoConfig, RequiredRepoConfigDraftKey> &
  Partial<Omit<RepoConfig, RequiredRepoConfigDraftKey | "checkouts">> & {
    repoPath: string;
    worktreeBasePath?: string | undefined;
  };

export type WorkspaceSettingsError =
  | HostOperationErrorAggregate
  | HostInvariantErrorAggregate
  | HostValidationErrorAggregate
  | SettingsConfigError;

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
  ): Effect.Effect<RepoSettingsRead, WorkspaceSettingsError>;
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
  updateAgentModelFavorites(
    change: AgentModelFavoriteEdit,
  ): Effect.Effect<AgentModelFavorite[], WorkspaceSettingsError>;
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
  agentRuntimes?: GlobalConfig["agentRuntimes"];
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
type WorkspaceAddInput = {
  repoPath: string;
  workspaceId: string;
  workspaceName: string;
  abbreviation?: string | undefined;
  tileColor?: string | undefined;
  defaultTargetBranch: RepoConfig["defaultTargetBranch"];
  git?: RepoConfig["git"];
  defaultModel?: RepoConfig["defaultModel"];
  namingModel?: RepoConfig["namingModel"];
  agentDefaults?: RepoConfig["agentDefaults"];
  onRegistered?: (workspace: WorkspaceRecord) => void;
};
const normalizeOptionalNonEmptyString = (value: string | undefined): string | undefined => {
  if (value === undefined) {
    return undefined;
  }
  const text = value.trim();
  return text.length > 0 ? text : undefined;
};
const normalizeHooks = (value: RepoHooks): RepoHooks => {
  const hooks = repoHooksSchema.parse(value);
  return {
    beforeWorktreeRemoval: hooks.beforeWorktreeRemoval
      .map((command) => command.trim())
      .filter(Boolean),
  };
};
const normalizeWorktreeCopyPaths = (value: string[]): string[] =>
  value.map((entry) => entry.trim()).filter(Boolean);
const normalizeRepoConfigInput = (input: RepoConfigDraft, runnerId: string): RepoConfig => {
  const { repoPath, worktreeBasePath, ...fields } = input;
  const rawWorktreeBasePath = normalizeOptionalNonEmptyString(worktreeBasePath);
  const rawBranchPrefix = input.branchPrefix?.trim() || DEFAULT_BRANCH_PREFIX;
  return repoConfigSchema.parse({
    ...fields,
    checkouts: [{ runnerId, checkout: { repoPath, worktreeBasePath: rawWorktreeBasePath } }],
    branchPrefix: rawBranchPrefix,
    hooks: input.hooks === undefined ? undefined : normalizeHooks(input.hooks),
    worktreeCopyPaths:
      input.worktreeCopyPaths === undefined
        ? undefined
        : normalizeWorktreeCopyPaths(input.worktreeCopyPaths),
  });
};
export const touchRecentWorkspace = (
  config: Pick<LoadedGlobalConfig, "recentWorkspaces">,
  workspaceId: string,
): void => {
  config.recentWorkspaces = [
    workspaceId,
    ...config.recentWorkspaces.filter((entry) => entry !== workspaceId),
  ].slice(0, 20);
};
export const toSettingsSnapshot = (
  config: LoadedGlobalConfig,
  runtimeProfiles?: readonly RuntimeProfileSettings[],
  usageSources?: readonly UsageSource[],
): SettingsSnapshot => {
  const snapshotInput: SettingsSnapshot = {
    customAgentRoles: config.customAgentRoles,
    theme: config.theme,
    system: config.system,
    git: config.git,
    general: config.general,
    appearance: config.appearance,
    chat: config.chat,
    reusablePrompts: config.reusablePrompts,
    kanban: config.kanban,
    autopilot: config.autopilot,
    notifications: config.notifications,
    agentRuntimes: config.agentRuntimes,
    agentModelFavorites: config.agentModelFavorites,
    workspaces: Object.fromEntries(
      Object.entries(config.workspaces).filter(
        ([, repoConfig]) => !repoConfig.closed && repoConfig.removal === undefined,
      ),
    ),
    globalPromptOverrides: config.globalPromptOverrides,
    globalPromptAppends: config.globalPromptAppends,
  };
  if (runtimeProfiles !== undefined) {
    snapshotInput.runtimeProfiles = [...runtimeProfiles];
  }
  if (usageSources !== undefined) {
    snapshotInput.usageSources = [...usageSources];
  }
  return settingsSnapshotSchema.parse(snapshotInput);
};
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
  rawRepoConfig: RepoConfigDraft,
  runnerId: string,
) =>
  Effect.gen(function* () {
    yield* Effect.try({
      try: () => normalizeRepoConfigInput(rawRepoConfig, runnerId),
      catch: (cause) =>
        new HostValidationError({
          message: cause instanceof Error ? cause.message : String(cause),
          cause,
        }),
    });
    const canonicalRepoPath = yield* validateGitRepoPath(filesystem, rawRepoConfig.repoPath);
    return yield* Effect.try({
      try: () =>
        normalizeRepoConfigInput({ ...rawRepoConfig, repoPath: canonicalRepoPath }, runnerId),
      catch: (cause) =>
        new HostValidationError({
          message: cause instanceof Error ? cause.message : String(cause),
          cause,
        }),
    });
  });
export const ensureRepoPathAvailable = (
  config: { workspaces: Record<string, Pick<RepoConfig, "checkouts">> },
  repoPath: string,
  currentWorkspaceId?: string,
  runnerId?: string,
): void => {
  const conflict = Object.entries(config.workspaces).find(
    ([workspaceId, workspace]) =>
      workspace.checkouts.some(
        (binding) =>
          (!runnerId || binding.runnerId === runnerId) && binding.checkout?.repoPath === repoPath,
      ) && workspaceId !== currentWorkspaceId,
  );
  if (conflict) {
    throw new HostValidationError({
      field: "repoPath",
      message: `Repository path is already registered to workspace ${conflict[0]}: ${repoPath}`,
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
  ensureRepoPathAvailable(
    {
      workspaces: Object.fromEntries(
        catalog.map((workspace) => [workspace.workspaceId, workspace]),
      ),
    },
    repoPath,
    undefined,
    runnerId,
  );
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
  bind?: import("@openducktor/contracts").RunnerWorkspaceRef,
) =>
  Effect.gen(function* () {
    const result = yield* settingsConfig.applyConfigChange(
      (current, catalog) => serverConfigSchema.parse(change(current, catalog)),
      [workspaceId],
      bind,
    );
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
