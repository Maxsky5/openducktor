import {
  agentRuntimesSchema,
  type AgentRuntimes,
  type GlobalConfig,
  type RepoConfig,
  type RepoCheckoutConfig,
  checkoutBinding,
  checkoutForRunner,
} from "@openducktor/contracts";
import type {
  ReportedCheckoutValues,
  RunnerRuntimeValues,
  RunnerSettingsValues,
  ServerAgentRuntimes,
  ServerCatalogRepo,
  ServerCatalogSnapshot,
  ServerConfig,
  ServerConfigEdit,
  ServerRepoConfig,
  WorkspaceCatalogCheckout,
  WorkspaceCatalogRepo,
  WorkspaceCatalogSnapshot,
} from "../ports/settings-config-port";
import type { WorkspaceCheckoutRecord } from "../ports/workspace-checkouts-port";

export {
  serverAgentRuntimesSchema,
  serverConfigSchema,
  serverRepoConfigSchema,
} from "@openducktor/contracts/runner-link";

// The server keeps the settings without the values of the runner: the checkout of each workspace
// and the machine settings of each runtime kind. A client reads the settings with these values, so
// the functions here join them in one place and remove them again before a server write.

const checkoutValuesOf = (
  runnerId: string,
  { repoPath, worktreeBasePath }: Pick<WorkspaceCheckoutRecord, "repoPath" | "worktreeBasePath">,
): RepoCheckoutConfig =>
  worktreeBasePath === null ? { runnerId, repoPath } : { runnerId, repoPath, worktreeBasePath };

/** The checkout of a workspace as its settings hold it. Null when the runner has no checkout. */
export const checkoutConfigOf = (
  runnerId: string,
  checkout: Pick<WorkspaceCheckoutRecord, "repoPath" | "worktreeBasePath"> | null | undefined,
): RepoCheckoutConfig | null => (checkout ? checkoutValuesOf(runnerId, checkout) : null);

/**
 * The checkout of a workspace with the worktree bases that the runner resolved for it. Null when
 * the runner has no checkout.
 */
export const catalogCheckoutOf = (
  runnerId: string,
  checkout: ReportedCheckoutValues | undefined,
): WorkspaceCatalogCheckout | null =>
  checkout
    ? {
        ...checkoutValuesOf(runnerId, checkout),
        defaultWorktreeBasePath: checkout.defaultWorktreeBasePath,
        effectiveWorktreeBasePath: checkout.effectiveWorktreeBasePath,
      }
    : null;

/** The settings of a workspace with its checkout on the runner. */
export const joinRepoConfig = <Repo extends Pick<ServerRepoConfig, "workspaceId">>(
  repo: Repo,
  checkout: RepoCheckoutConfig | null,
): Repo & Pick<RepoConfig, "checkouts"> => ({
  ...repo,
  checkouts: checkout ? [checkoutBinding(checkout)] : [],
});

/** The settings of the runtime kinds with the machine settings of the runner. */
export const joinAgentRuntimes = (
  policies: ServerAgentRuntimes,
  runtimes: ReadonlyMap<string, RunnerRuntimeValues>,
): AgentRuntimes =>
  agentRuntimesSchema.parse(
    Object.fromEntries(
      [...new Set([...Object.keys(policies), ...runtimes.keys()])].map((kind) => [
        kind,
        {
          enabled: runtimes.get(kind)?.enabled ?? false,
          executablePath: runtimes.get(kind)?.executablePath ?? "",
          ...policies[kind],
        },
      ]),
    ),
  );

/** The settings of the server with the checkouts and the runtime machine settings of the runner. */
export const joinServerConfig = (
  config: ServerConfig,
  runner: RunnerSettingsValues,
): GlobalConfig => ({
  ...config,
  agentRuntimes: joinAgentRuntimes(config.agentRuntimes, runner.runtimes),
  workspaces: Object.fromEntries(
    Object.entries(config.workspaces).map(([workspaceId, workspace]) => [
      workspaceId,
      joinRepoConfig(
        workspace,
        checkoutConfigOf(runner.runnerId, runner.checkouts.get(workspaceId)),
      ),
    ]),
  ),
});

type CheckoutsById = ReadonlyMap<
  string,
  Pick<WorkspaceCheckoutRecord, "repoPath" | "worktreeBasePath">
>;

/** The workspaces of the catalog with the checkout of each workspace on the runner. */
export const joinCatalogRepos = (
  workspaces: readonly ServerCatalogRepo[],
  runnerId: string,
  checkouts: CheckoutsById,
): WorkspaceCatalogRepo[] =>
  workspaces.map((workspace) =>
    joinRepoConfig(workspace, checkoutConfigOf(runnerId, checkouts.get(workspace.workspaceId))),
  );

/**
 * The workspace catalog of the server with the checkout of each workspace on the runner. Each
 * checkout has the worktree bases that the runner resolved for it.
 */
export const joinCatalogSnapshot = (
  snapshot: ServerCatalogSnapshot,
  runnerId: string,
  checkouts: ReadonlyMap<string, ReportedCheckoutValues>,
): WorkspaceCatalogSnapshot => ({
  ...snapshot,
  workspaces: snapshot.workspaces.map((workspace) => {
    const checkout = catalogCheckoutOf(runnerId, checkouts.get(workspace.workspaceId));
    return { ...workspace, checkouts: checkout ? [checkoutBinding(checkout)] : [] };
  }),
});

/** The values of the runner that whole settings hold: their checkouts and runtime machine values. */
export const runnerValuesOf = (config: GlobalConfig, runnerId: string): RunnerSettingsValues => ({
  runnerId,
  checkouts: new Map(
    Object.entries(config.workspaces).flatMap(([workspaceId, workspace]) => {
      const checkout = checkoutForRunner(workspace, runnerId);
      return checkout
        ? [
            [
              workspaceId,
              { repoPath: checkout.repoPath, worktreeBasePath: checkout.worktreeBasePath ?? null },
            ],
          ]
        : [];
    }),
  ),
  runtimes: new Map(
    Object.entries(config.agentRuntimes).map(([kind, { enabled, executablePath }]) => [
      kind,
      { enabled, executablePath },
    ]),
  ),
});

const policyOf = <Runtime extends RunnerRuntimeValues>({
  enabled: _enabled,
  executablePath: _executablePath,
  ...policy
}: Runtime): Omit<Runtime, keyof RunnerRuntimeValues> => policy;

/**
 * The runtime policies of the server, without the machine settings of the runner. A runtime kind
 * without a policy has only runner values, so the server keeps nothing for it.
 */
const runtimePoliciesOf = (runtimes: AgentRuntimes): ServerConfigEdit["agentRuntimes"] => ({
  ...Object.fromEntries(
    Object.entries(runtimes).flatMap(([kind, runtime]) => {
      const policy = policyOf(runtime);
      return Object.keys(policy).length > 0 ? [[kind, policy]] : [];
    }),
  ),
  opencode: policyOf(runtimes.opencode),
  codex: policyOf(runtimes.codex),
  claude: policyOf(runtimes.claude),
  antigravity: policyOf(runtimes.antigravity),
});

/** The settings that the server keeps, without the checkouts and the runtime machine settings. */
export const serverConfigOf = (config: GlobalConfig): ServerConfigEdit => ({
  ...config,
  agentRuntimes: runtimePoliciesOf(config.agentRuntimes),
  workspaces: Object.fromEntries(
    Object.entries(config.workspaces).map(
      ([workspaceId, { checkouts: _checkouts, ...workspace }]) => [workspaceId, workspace],
    ),
  ),
});
