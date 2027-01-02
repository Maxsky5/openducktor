import type {
  AgentRuntimes,
  AutopilotSettings,
  GlobalConfig,
  RepoConfig,
  RepoCheckoutConfig,
  CheckoutBinding,
  MachineValues,
  LocalCheckoutValues,
  RunnerWorkspaceRef,
  WorkspaceSession,
} from "@openducktor/contracts";
import type { ServerAgentRuntimes } from "@openducktor/contracts/runner-link";
import type { Effect } from "effect";
import type { HostPreferences } from "../config/global-config";
import {
  HostInvariantError,
  HostOperationError,
  HostPathAccessError,
  HostValidationError,
  SettingsFileError,
  type ErrorOf,
} from "../effect/host-errors";

export const SETTINGS_CONFIG_ERRORS = [
  HostInvariantError,
  HostOperationError,
  HostPathAccessError,
  HostValidationError,
  SettingsFileError,
] as const;
export type SettingsConfigError = ErrorOf<typeof SETTINGS_CONFIG_ERRORS>;

/** The machine settings of a runtime kind that the runner keeps. */
type RunnerRuntimeKeys = "enabled" | "executablePath";

export type { ServerAgentRuntimes };
/** The settings of a workspace that the server keeps: all except its checkout on the runner. */
export type ServerRepoConfig = Omit<RepoConfig, "checkouts">;
/** The settings that the server keeps. The checkouts and the runtime machine values are not in it. */
export type ServerConfig = Omit<GlobalConfig, "workspaces" | "agentRuntimes"> & {
  agentRuntimes: ServerAgentRuntimes;
  workspaces: Record<string, ServerRepoConfig>;
};

/**
 * A change of the server settings. Its types refuse the values that the runner keeps, so a change
 * cannot write a checkout or a runtime machine value to the server.
 */
export type ServerConfigEdit = Omit<ServerConfig, "workspaces" | "agentRuntimes"> & {
  agentRuntimes: {
    [Kind in keyof AgentRuntimes]: Omit<AgentRuntimes[Kind], RunnerRuntimeKeys> & {
      readonly [Key in RunnerRuntimeKeys]?: never;
    };
  };
  workspaces: Record<string, ServerRepoConfig & { readonly checkouts?: never }>;
};

/** With workspaceIds, current.workspaces contains only those records. Workspace edits also receive the full identity catalog. */
export type SettingsConfigChange = (
  current: ServerConfigEdit,
  catalog: readonly ServerCatalogRepo[],
) => ServerConfigEdit;
/** The rows that save in the same transaction as a settings change. */
type SettingsConfigAdditions = {
  /** Binds a runner to a workspace of the change. */
  readonly binding?: RunnerWorkspaceRef | undefined;
  /** The first session of No project, which the change creates. */
  readonly firstSession?: WorkspaceSession | undefined;
};
export type SettingsConfigPersistence = {
  shared: "unchanged" | "saved";
  preferences: "unchanged" | "saved" | { message: string };
};
type SettingsConfigCommit = SettingsConfigPersistence & {
  config: ServerConfig;
  /**
   * The workspace catalog after the commit, when a commit observer read it in the same command.
   * A caller that needs the catalog uses it instead of a second read.
   */
  catalog?: ServerCatalogSnapshot;
};
export type GlobalSettings = Omit<ServerConfig, "workspaces">;
export type SharedRepoConfig = Omit<ServerRepoConfig, "agentStudioState">;
/** The identity of a workspace in the catalog of the server. */
export type ServerCatalogRepo = Pick<
  RepoConfig,
  "workspaceId" | "workspaceName" | "abbreviation" | "tileColor" | "closed" | "removal"
>;
/** A workspace of the catalog with its checkout on the runner. */
export type WorkspaceCatalogRepo = ServerCatalogRepo & Pick<RepoConfig, "checkouts">;
/** The checkout of a workspace on the runner, with the worktree bases that the runner resolved. */
export type WorkspaceCatalogCheckout = RepoCheckoutConfig & CheckoutWorktreeBases;
/** A workspace of a catalog snapshot, whose checkout has the worktree bases of the runner. */
export type ReportedCatalogRepo = ServerCatalogRepo & {
  checkouts: CheckoutBinding<Omit<WorkspaceCatalogCheckout, "runnerId">>[];
};
/** Settings observers need global values and workspace identities, not full workspace settings. */
export type SettingsConfigView = GlobalSettings & {
  workspaces: Record<string, ServerCatalogRepo>;
};
type SharedWorkspaceCatalogSnapshot = {
  catalogRevision: number;
  workspaces: ServerCatalogRepo[];
};
export type ServerCatalogSnapshot = SharedWorkspaceCatalogSnapshot &
  Pick<GlobalConfig, "workspaceOrder" | "activeWorkspace">;
/** The workspace catalog with the checkout of each workspace on the runner. */
export type WorkspaceCatalogSnapshot = Omit<ServerCatalogSnapshot, "workspaces"> & {
  workspaces: ReportedCatalogRepo[];
};

/**
 * The settings with the values of the runner: the checkout of each workspace and the machine
 * settings of each runtime kind. Each read is one server read and one read of the runner values.
 */
export type CheckoutSettingsReads = {
  readConfig(workspaceIds?: readonly string[]): Effect.Effect<GlobalConfig, SettingsConfigError>;
  readWorkspaceCatalogSnapshot(): Effect.Effect<WorkspaceCatalogSnapshot, SettingsConfigError>;
};

/**
 * The host-only trust of the shared files of a workspace. The host stores it with the workspace,
 * and no client reads it.
 */
export type SharedFilesTrustRecord = {
  /** The checkout path that the user trusted. Trust ends when the workspace path changes. */
  readonly repoPath: string;
  /** The digest of the shared commands that the user trusted. Null when none were trusted. */
  readonly commandsDigest: string | null;
};

/** The machine settings of one runtime kind on a runner: its default runtime profile. */
export type RunnerRuntimeValues = {
  readonly enabled: boolean;
  readonly executablePath: string;
};

/**
 * The settings values that the runner of the workspaces keeps: its ID, the checkout of each
 * workspace, and the machine settings of each runtime kind.
 */
export type RunnerSettingsValues = {
  readonly runnerId: string;
  readonly checkouts: ReadonlyMap<string, RunnerCheckoutValues>;
  readonly runtimes: ReadonlyMap<string, RunnerRuntimeValues>;
};

/** The worktree bases of a checkout, which only its runner resolves. */
type CheckoutWorktreeBases = {
  readonly defaultWorktreeBasePath: string;
  readonly effectiveWorktreeBasePath: string;
};

/** A checkout as its runner reports it to the server: its values and its worktree bases. */
export type RunnerCheckoutValues = {
  readonly trustDeclined?: boolean | undefined;
  readonly overrides?: MachineValues | undefined;
  readonly local?: LocalCheckoutValues | undefined;
  readonly repoPath: string;
  readonly worktreeBasePath: string | null;
};
export type ReportedCheckoutValues = RunnerCheckoutValues & CheckoutWorktreeBases;

/** The settings values of a runner, as it reports them to the server. */
export type ReportedRunnerSettingsValues = Omit<RunnerSettingsValues, "checkouts"> & {
  readonly checkouts: ReadonlyMap<string, ReportedCheckoutValues>;
};

/**
 * The shared settings of the server database. It holds only server values: the checkout of a
 * workspace and the machine settings of a runtime belong to the runner.
 */
/** Omit workspaceIds for all workspace configs; pass [] for global settings only. */
export type SharedSettingsDatabase = {
  withPreferenceWrite<A>(
    change: Effect.Effect<A, SettingsConfigError>,
  ): Effect.Effect<A, SettingsConfigError>;
  readGlobalConfig(): Effect.Effect<GlobalSettings, SettingsConfigError>;
  readAutopilotSettings(): Effect.Effect<AutopilotSettings, SettingsConfigError>;
  readRepoConfig(workspaceId: string): Effect.Effect<SharedRepoConfig | null, SettingsConfigError>;
  /** Tells clients that the workspace catalog changed, for example after a checkout moved. */
  bumpCatalogRevision(): Effect.Effect<void, SettingsConfigError>;
  readWorkspaceCatalogSnapshot(): Effect.Effect<
    SharedWorkspaceCatalogSnapshot,
    SettingsConfigError
  >;
  readConfig(workspaceIds?: readonly string[]): Effect.Effect<ServerConfig, SettingsConfigError>;
  updateConfig(
    change: SettingsConfigChange,
    workspaceIds?: readonly string[],
    additions?: SettingsConfigAdditions,
  ): Effect.Effect<
    {
      current: ServerConfig;
      next: ServerConfig;
      changed: boolean;
    },
    SettingsConfigError
  >;
};

/**
 * The settings of the server. It holds only server values. Code that needs a checkout or a runtime
 * machine value reads it from the runner where it needs it.
 */
/** Omit workspaceIds for all workspace configs; pass [] for global settings only. */
export type SettingsConfigPort = {
  readGlobalConfig(): Effect.Effect<GlobalSettings, SettingsConfigError>;
  /** Reads only the saved Autopilot settings, with one database statement. */
  readAutopilotSettings(): Effect.Effect<AutopilotSettings, SettingsConfigError>;
  readRepoConfig(workspaceId: string): Effect.Effect<ServerRepoConfig | null, SettingsConfigError>;
  /** A commit can reuse its saved preferences instead of reading config.json again. */
  readWorkspaceCatalogSnapshot(
    preferences?: Pick<GlobalConfig, "workspaceOrder" | "activeWorkspace">,
  ): Effect.Effect<ServerCatalogSnapshot, SettingsConfigError>;
  updateConfig(
    change: SettingsConfigChange,
    workspaceIds?: readonly string[],
  ): Effect.Effect<ServerConfig, SettingsConfigError>;
  applyConfigChange(
    change: SettingsConfigChange,
    workspaceIds?: readonly string[],
    additions?: SettingsConfigAdditions,
  ): Effect.Effect<SettingsConfigCommit, SettingsConfigError>;
  bumpCatalogRevision(): Effect.Effect<void, SettingsConfigError>;
  updatePreferences(
    change: (current: HostPreferences) => HostPreferences,
  ): Effect.Effect<HostPreferences, SettingsConfigError>;
  updateWorkspacePreferences(
    workspaceId: string,
    change: (current: ServerRepoConfig) => RepoConfig["agentStudioState"],
  ): Effect.Effect<ServerRepoConfig, SettingsConfigError>;
  readConfig(workspaceIds?: readonly string[]): Effect.Effect<ServerConfig, SettingsConfigError>;
};
