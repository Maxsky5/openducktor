import { openPullRequestSync } from "../sync/pull-request-sync-target";
import { testSyncTargets } from "../../../test-support/task-sync-targets";
import { createMachinePathsTestDouble } from "../../../test-support/worktree-bases";
import type { TaskWorkflowResolver } from "../../../ports/task-workflow-port";
import { builtinTaskWorkflows } from "../../../test-support/task-workflows";
import {
  createGitPortTestDouble,
  createSettingsConfigTestDouble,
  createWorkspaceSettingsServiceTestDouble,
  createWorktreeFilePortTestDouble,
} from "../../../test-support/service-test-doubles";
import {
  createTaskStoreTestDouble,
  type TaskStoreTestOverrides,
} from "../../../test-support/task-store-test-double";
import type {
  AgentSessionRecord,
  GitBranch,
  GitCurrentBranch,
  RepoCheckoutConfig,
  RepoConfig,
} from "@openducktor/contracts";
import {
  DEFAULT_BRANCH_AUTO_UPDATE,
  globalConfigSchema,
  RUNTIME_DESCRIPTORS_BY_KIND,
  type RuntimeInstanceSummary,
  runtimeKindSchema,
} from "@openducktor/contracts";
import { savedRepoSettingsReads } from "../../../test-support/repo-settings-test-doubles";
import { Effect } from "effect";
import { HostOperationError } from "../../../effect/host-errors";
import type { MachineGitPort } from "../../../ports/git-port";
import type { RuntimeRegistryPort } from "../../../ports/runtime-registry-port";
import type { SettingsConfigPort } from "../../../ports/settings-config-port";
import type { SystemCommandPort } from "../../../ports/system-command-port";
import type { TaskActivityGuardPort } from "../../../ports/task-activity-guard-port";
import type { TaskStorePort as RealTaskStorePort } from "../../../ports/task-repository-ports";
import type { MachineWorktreeFilePort } from "../../../ports/worktree-file-port";
import { createRuntimeDefinitionsService } from "../../runtimes/runtime-definitions-service";
import type { WorkspaceSettingsService } from "../../workspaces/workspace-settings-service";
import {
  type CreateTaskServiceInput,
  createTaskService as createRealTaskService,
  createTaskServiceWithMutationProgress as createRealTaskServiceWithMutationProgress,
} from "../../../test-support/test-task-service";
import type { TaskWorktreeService } from "../worktrees/task-worktree-service";
import { createDefaultGitProviderResolver } from "./git-provider-test-support";
import { repoConfigFixture } from "../../../test-support/repo-config-fixture";
import { workspaceRecordFixture } from "../../../test-support/workspace-record-fixture";
import { TEST_RUNNER_ID } from "../../../test-support/runner-id";
import { task as baseTask } from "./task-fixture";
import type { MachinePathsPort } from "../../../ports/machine-paths-port";

const task = (overrides: Parameters<typeof baseTask>[0] = {}) =>
  baseTask({ runnerId: TEST_RUNNER_ID, ...overrides });
const createAgentSessionRecord = (
  overrides: Partial<AgentSessionRecord> = {},
): AgentSessionRecord => ({
  externalSessionId: "session-1",
  role: "build",
  startedAt: "2026-05-10T10:00:00.000Z",
  runtimeKind: "opencode",
  workingDirectory: "/repo",
  selectedModel: null,
  runnerId: TEST_RUNNER_ID,
  ...overrides,
});
const pullRequest = () => ({
  providerId: "github",
  number: 12,
  url: "https://github.com/acme/repo/pull/12",
  state: "merged" as const,
  createdAt: "2026-05-10T10:00:00.000Z",
  updatedAt: "2026-05-10T11:00:00.000Z",
  mergedAt: "2026-05-10T11:00:00.000Z",
});
type TaskStorePort = TaskStoreTestOverrides;
const createSettingsConfigPort = (
  port: Partial<SettingsConfigPort & MachinePathsPort>,
): SettingsConfigPort & MachinePathsPort => ({
  ...createMachinePathsTestDouble(port),
  ...createSettingsConfigTestDouble(port),
});
const createSystemCommandPort = <Overrides extends Partial<SystemCommandPort>>(
  port: Overrides,
): SystemCommandPort => ({
  resolveCommandPath: (command: string) => Effect.succeed(command),
  versionCommand: () => Effect.succeed(null),
  runCommandAllowFailure: () => Effect.succeed({ ok: false, stdout: "", stderr: "" }),
  ...port,
});
const unexpectedRuntimeRegistryCall = (operation: string) =>
  Effect.fail(
    new HostOperationError({
      operation,
      message: `Unexpected runtime registry call: ${operation}`,
    }),
  );
export const createRuntimeRegistryPort = <Overrides extends Partial<RuntimeRegistryPort>>(
  port: Overrides,
): RuntimeRegistryPort => ({
  status: () => Effect.die(new Error("Unexpected runtime registry call: status")),
  statuses: () => Effect.succeed([]),
  profileEntries: () => Effect.succeed([]),
  configure: () => Effect.die(new Error("Unexpected runtime registry call: configure")),
  recordConfigurationFailure: () =>
    Effect.die(new Error("Unexpected runtime registry call: recordConfigurationFailure")),
  reserve: () => Effect.die(new Error("Unexpected runtime registry call: reserve")),
  requireReady: () => unexpectedRuntimeRegistryCall("runtimeRegistry.requireReady"),
  stopAllRuntimes: () => Effect.succeed([]),
  stopSession: () => unexpectedRuntimeRegistryCall("runtimeRegistry.stopSession"),
  probeSessionStatus: () => Effect.succeed({ supported: false, hasLiveSession: false }),
  ...port,
});
const createGitPort = (port: Partial<MachineGitPort>): MachineGitPort =>
  createGitPortTestDouble({
    canonicalizePath: (path: string) => Effect.succeed(path),
    ...port,
  });
const extendGitPort = (base: MachineGitPort, overrides: Partial<MachineGitPort>): MachineGitPort =>
  createGitPort({ ...base, ...overrides });
const extendSettingsConfigPort = (
  base: SettingsConfigPort & MachinePathsPort,
  overrides: Partial<SettingsConfigPort & MachinePathsPort>,
): SettingsConfigPort & MachinePathsPort => {
  const methods: Partial<SettingsConfigPort & MachinePathsPort> = { ...base };
  if (overrides.readConfig !== undefined) {
    delete methods.readGlobalConfig;
    delete methods.readRepoConfig;
    delete methods.readWorkspaceCatalogSnapshot;
    delete methods.readAutopilotSettings;
  }
  if (overrides.updateConfig !== undefined) delete methods.applyConfigChange;
  return createSettingsConfigPort({ ...methods, ...overrides });
};
type TaskServiceTestInput = Omit<
  CreateTaskServiceInput,
  "taskStore" | "taskWorkflows" | "settingsConfig"
> & {
  /** The settings of the server, with the paths of the test runner. */
  settingsConfig?: SettingsConfigPort & Partial<MachinePathsPort>;
  taskWorkflows?: TaskWorkflowResolver;
} & (
    | { taskStore: TaskStorePort; atomicTaskStore?: never }
    | { atomicTaskStore: RealTaskStorePort; taskStore?: never }
  );

const createTaskServiceInput = ({ taskStore, atomicTaskStore, ...rest }: TaskServiceTestInput) =>
  ({
    ...rest,
    paths: rest.paths ?? rest.settingsConfig ?? {},
    gitProviderResolver: rest.gitProviderResolver ?? createDefaultGitProviderResolver(),
    terminalService: rest.terminalService ?? {
      acquireTaskCleanup: () => Effect.succeed({ closedTerminalIds: [] }),
    },
    browserTabs: rest.browserTabs ?? { closeOwnerTabs: () => Effect.succeed(false) },
    taskStore: atomicTaskStore ?? createTaskStoreTestDouble(taskStore!),
    taskWorkflows: rest.taskWorkflows ?? builtinTaskWorkflows,
    workspaceSettingsService:
      rest.workspaceSettingsService ?? createWorkspaceSettingsServiceTestDouble({}),
  }) satisfies CreateTaskServiceInput;
const createTaskService = (input: TaskServiceTestInput) => {
  const dependencies = createTaskServiceInput(input);
  return {
    ...createRealTaskService(dependencies),
    /** Opens a pass with the provider and the settings of the service, as the server does. */
    openPullRequestPass: (workspaceId: string) =>
      openPullRequestSync(
        { workspaceId },
        { ...dependencies, syncTargets: dependencies.syncTargets ?? testSyncTargets },
      ),
  };
};
const createTaskServiceWithMutationProgress = (input: TaskServiceTestInput) =>
  createRealTaskServiceWithMutationProgress(createTaskServiceInput(input));
const createAgentSessionTaskStore = (calls: unknown[]): TaskStorePort => ({
  upsertAgentSession(input) {
    return Effect.sync(() => {
      calls.push(input);
      return true;
    });
  },
});
const testPaths: Partial<MachinePathsPort> = {
  defaultWorktreeBasePath: (workspaceId) => `/worktrees/${workspaceId}`,
  defaultRepoWorktreeBasePath: () => "/repo-default-worktrees/repo",
  resolveConfiguredPath: (rawPath) => rawPath,
  join: (...paths) => paths.join("/").replaceAll(/\/+/g, "/"),
};
const createAgentSessionSettingsConfig = (): SettingsConfigPort & MachinePathsPort =>
  createSettingsConfigPort(testPaths);
const createAgentSessionWorkspaceSettingsService = (workspace: {
  repoPath: string;
  effectiveWorktreeBasePath: string | null;
}): WorkspaceSettingsService => {
  const record = workspaceRecordFixture({
    iconDataUrl: null,
    checkouts: [
      {
        runnerId: TEST_RUNNER_ID,
        checkout: {
          repoPath: workspace.repoPath,
          hasConfig: true,
          configuredWorktreeBasePath: null,
          defaultWorktreeBasePath: "/worktrees/repo",
          effectiveWorktreeBasePath: workspace.effectiveWorktreeBasePath,
        },
      },
    ],
  });
  const config = repoConfigFixture({
    workspaceId: record.workspaceId,
    workspaceName: record.workspaceName,
    checkouts: [{ runnerId: TEST_RUNNER_ID, checkout: { repoPath: workspace.repoPath } }],
  });
  return createWorkspaceSettingsServiceTestDouble({
    ...savedRepoSettingsReads(config),
    getWorkspaceCatalog: () =>
      Effect.succeed({
        catalogRevision: 0,
        openWorkspaces: [record],
        closedWorkspaces: [],
        incompleteRemovals: [],
      }),
    listWorkspaces: () => Effect.succeed([record]),
  });
};
const createBuildSettingsConfig = (repoPath = "/repo"): SettingsConfigPort & MachinePathsPort =>
  createSettingsConfigPort({
    readConfig() {
      return Effect.succeed(
        globalConfigSchema.parse({
          version: 4,
          workspaces: {
            repo: repoConfigFixture({
              checkouts: [{ runnerId: TEST_RUNNER_ID, checkout: { repoPath } }],
              worktreeCopyPaths: [],
            }),
          },
        }),
      );
    },
    ...testPaths,
  });
/** A workspace with its checkout folder `repoPath` and worktree override `worktreeBasePath`. */
const createBuildWorkspaceSettingsService = ({
  repoPath,
  worktreeBasePath,
  ...repoConfig
}: Partial<Omit<RepoConfig, "checkouts">> &
  Pick<RepoConfig, "workspaceId" | "hooks"> & {
    repoPath: string;
    worktreeBasePath?: string;
  }): WorkspaceSettingsService => {
  const checkout: Omit<RepoCheckoutConfig, "runnerId"> = { repoPath };
  if (worktreeBasePath !== undefined) checkout.worktreeBasePath = worktreeBasePath;
  const saved = {
    checkouts: [{ runnerId: TEST_RUNNER_ID, checkout }],
    environment: {},
    workspaceName: "Repo",
    branchPrefix: "odt",
    defaultTargetBranch: { remote: "origin", branch: "main" },
    branchAutoUpdate: DEFAULT_BRANCH_AUTO_UPDATE,
    git: {},
    actions: { items: [], defaultActionId: null },
    worktreeCopyPaths: [],
    promptOverrides: {},
    promptAppends: {},
    agentDefaults: {},
    agentStudioState: { openTaskIds: [] },
    ...repoConfig,
  } satisfies RepoConfig;
  return createWorkspaceSettingsServiceTestDouble({
    ...savedRepoSettingsReads(saved),
    getLocalRepoConfigByRepoPath: () => Effect.succeed(saved),
  });
};
/** The settings of the workspace "repo" with the GitHub repository openai/openducktor. */
const githubWorkspaceSettings = createBuildWorkspaceSettingsService({
  workspaceId: "repo",
  repoPath: "/repo",
  hooks: { beforeWorktreeRemoval: [] },
  git: {
    provider: {
      id: "github",
      enabled: true,
      repository: { host: "github.com", owner: "openai", name: "openducktor" },
      autoDetected: false,
    },
  },
});
const createBuildSystemCommands = (calls: unknown[], ok = true): SystemCommandPort =>
  createSystemCommandPort({
    versionCommand() {
      return Effect.die(new Error("unexpected version command"));
    },
    runCommandAllowFailure(command, args, options) {
      return Effect.sync(() => {
        calls.push({ command, args, options });
        return {
          ok,
          stdout: "",
          stderr: ok ? "" : "cleanup failed",
        };
      });
    },
  });
const createBuildStartWorktreeFiles = (calls: unknown[]): MachineWorktreeFilePort =>
  createWorktreeFilePortTestDouble({
    ensureDirectory(path) {
      return Effect.sync(() => {
        calls.push({ type: "ensureDirectory", path });
      });
    },
    copyConfiguredPaths(repoPath, worktreePath, relativePaths) {
      return Effect.sync(() => {
        calls.push({ type: "copyConfiguredPaths", repoPath, worktreePath, relativePaths });
      });
    },
    removePathIfPresent(path) {
      return Effect.sync(() => {
        calls.push({ type: "removePathIfPresent", path });
      });
    },
    resolveWorktreePath(repoPath, worktreePath) {
      return worktreePath.startsWith("/") ? worktreePath : `${repoPath}/${worktreePath}`;
    },
    resolvePathWithinRoot(root, candidate) {
      return Effect.succeed({
        canonicalPath: candidate,
        cleanupPath: candidate,
        isSymlink: false,
        kind:
          candidate !== root && candidate.startsWith(`${root}/`)
            ? ("descendant" as const)
            : ("outside" as const),
      });
    },
    pathIsWithinRoot: (root, candidate) =>
      Effect.succeed(candidate === root || candidate.startsWith(`${root}/`)),
  });
const createBuildStartRuntimeRegistry = (calls: unknown[]): RuntimeRegistryPort =>
  createRuntimeRegistryPort({
    requireReady(runtimeKind) {
      return Effect.sync(() => {
        calls.push({ type: "requireRuntime", runtimeKind });
        const kind = runtimeKindSchema.parse(runtimeKind);
        return {
          kind,
          runtimeId: "runtime-1",
          runtimeRoute: { type: "local_http", endpoint: "http://127.0.0.1:4096" },
          startedAt: "2026-05-10T10:00:00.000Z",
          descriptor: RUNTIME_DESCRIPTORS_BY_KIND[kind],
        } satisfies RuntimeInstanceSummary;
      });
    },
    stopSession() {
      return Effect.die(new Error("unexpected stop session"));
    },
  });
const createBuildStartGitPort = ({ calls }: { calls: unknown[] }): MachineGitPort =>
  createGitPort({
    canonicalizePath(path) {
      return Effect.sync(() => {
        calls.push({ type: "canonicalizePath", path });
        return path;
      });
    },
    isGitRepository(path) {
      return Effect.sync(() => {
        calls.push({ type: "isGitRepository", path });
        return true;
      });
    },
    readCheckout(path) {
      return Effect.sync(() => {
        calls.push({ type: "readCheckout", path });
        return { root: path, commonDirectory: "/shared/.git" };
      });
    },
    isRegisteredWorktree(repoPath, worktreePath) {
      return Effect.sync(() => {
        calls.push({ type: "isRegisteredWorktree", repoPath, worktreePath });
        return true;
      });
    },
    fetchRemote(repoPath, remote) {
      return Effect.sync(() => {
        calls.push({ type: "fetchRemote", repoPath, remote });
        return `Fetched ${remote}`;
      });
    },
    referenceExists(workingDir, reference) {
      return Effect.sync(() => {
        calls.push({ type: "referenceExists", workingDir, reference });
        return reference === "refs/remotes/origin/main";
      });
    },
    listRemoteNames() {
      return Effect.succeed([]);
    },
    listRemotes: () => Effect.succeed([]),
    listBranches: () => Effect.succeed([]),
    getCurrentBranch(workingDir) {
      return Effect.sync(() => {
        calls.push({ type: "currentBranch", workingDir });
        return { name: "odt/task-1-task-1", detached: false };
      });
    },
    getStatus: () => Effect.succeed([]),
    createWorktree(repoPath, worktreePath, branch, createBranch, startPoint) {
      return Effect.sync(() => {
        calls.push({
          type: "createWorktree",
          repoPath,
          worktreePath,
          branch,
          createBranch,
          startPoint,
        });
      });
    },
    configureBranchUpstream(repoPath, worktreePath, branch, upstreamRemote) {
      return Effect.sync(() => {
        calls.push({
          type: "configureBranchUpstream",
          repoPath,
          worktreePath,
          branch,
          upstreamRemote,
        });
        return { ref: "refs/remotes/origin/odt/task-1-task-1", oid: "c0ffee" };
      });
    },
    deleteOwnedReference(repoPath, owned) {
      return Effect.sync(() => {
        calls.push({ type: "deleteOwnedReference", repoPath, ...owned });
      });
    },
    removeWorktree(repoPath, worktreePath, force) {
      return Effect.sync(() => {
        calls.push({ type: "removeWorktree", repoPath, worktreePath, force });
      });
    },
    deleteLocalBranch(repoPath, branch, force) {
      return Effect.sync(() => {
        calls.push({ type: "deleteLocalBranch", repoPath, branch, force });
      });
    },
    isMergeIncluded: () => Effect.succeed(true),
    isAncestor: () => Effect.succeed(true),
    listRefNames() {
      // No branch exists, as listBranches reports.
      return Effect.succeed([]);
    },
  });
const createDirectMergeGitPort = ({
  calls,
  canonicalPaths = {},
  currentBranches = {},
  branches = {},
  ancestorResults = {},
  removeWorktreeErrors = {},
}: {
  calls: unknown[];
  canonicalPaths?: Record<string, string>;
  currentBranches?: Record<string, GitCurrentBranch>;
  branches?: Record<string, GitBranch[]>;
  ancestorResults?: Record<string, boolean>;
  removeWorktreeErrors?: Record<string, Error>;
}): MachineGitPort =>
  createGitPort({
    readPublicationTarget: (input) =>
      Effect.succeed({
        ...input,
        sourceOid: "a".repeat(40),
        endpoints: [{ identity: "origin", label: "/origin.git", url: "/origin.git" }],
      }),
    inspectPublication: (target) =>
      Effect.succeed(
        target.endpoints.map((endpoint) => ({
          destinationIdentity: endpoint.identity,
          oid: "a".repeat(40),
        })),
      ),
    pushBoundPublication: (_repoPath, { target, destinationIdentities }) =>
      destinationIdentities.length
        ? Effect.die(new Error("unexpected remote publication"))
        : Effect.succeed({
            sourceOid: target.sourceOid,
            targetRef: target.targetRef,
            destinations: target.endpoints.map(({ identity }) => ({
              identity,
              outcome: "not_issued" as const,
            })),
          }),
    canonicalizePath: (path) => Effect.succeed(canonicalPaths[path] ?? path),
    isGitRepository: () => Effect.succeed(true),
    readCheckout(path) {
      return Effect.succeed({ root: path, commonDirectory: "/shared/.git" });
    },
    isRegisteredWorktree() {
      return Effect.succeed(true);
    },
    referenceExists() {
      return Effect.succeed(true);
    },
    listRemoteNames() {
      return Effect.succeed([]);
    },
    listRemotes: () => Effect.succeed([]),
    listBranches(workingDir) {
      return Effect.sync(() => {
        calls.push({ type: "listBranches", workingDir });
        return branches[workingDir] ?? [];
      });
    },
    getCurrentBranch(workingDir) {
      return Effect.sync(() => {
        calls.push({ type: "currentBranch", workingDir });
        return currentBranches[workingDir] ?? { detached: true };
      });
    },
    getStatus: () => Effect.succeed([]),
    switchBranch: (_workingDir, name) => Effect.succeed({ name, detached: false }),
    fastForward: () => Effect.void,
    fetchRemoteTargetRef: (_repoPath, remote) =>
      Effect.succeed({ outcome: "fetched", output: `Fetched ${remote}` }),
    removeWorktree(repoPath, worktreePath, force) {
      calls.push({ type: "removeWorktree", repoPath, worktreePath, force });
      const error = removeWorktreeErrors[`${repoPath}|${worktreePath}|${String(force)}`];
      return error
        ? Effect.fail(
            new HostOperationError({
              operation: "test.removeWorktree",
              message: error.message,
              cause: error,
            }),
          )
        : Effect.void;
    },
    deleteLocalBranch(repoPath, branch, force) {
      return Effect.sync(() => {
        calls.push({ type: "deleteLocalBranch", repoPath, branch, force });
      });
    },
    isMergeIncluded: () => Effect.succeed(true),
    isAncestor(workingDir, ancestor, descendant) {
      return Effect.sync(() => {
        calls.push({ type: "isAncestor", workingDir, ancestor, descendant });
        return ancestorResults[`${workingDir}|${ancestor}|${descendant}`] ?? true;
      });
    },
    isBranchIncluded: () => Effect.succeed(true),
    restoreWorktreeToReference(workingDirectory, reference) {
      return Effect.sync(() => {
        calls.push({ type: "restoreWorktree", workingDirectory, reference });
        return true;
      });
    },
    listRefNames(workingDir) {
      return Effect.sync(() =>
        (branches[workingDir] ?? [])
          .filter((branch) => !branch.isRemote)
          .map((branch) => `refs/heads/${branch.name}`),
      );
    },
  });
const createDirectMergeTaskWorktreeService = (
  workingDirectory: string | null,
): TaskWorktreeService => ({
  getTaskWorktree: () => Effect.succeed(workingDirectory === null ? null : { workingDirectory }),
});
const createApprovalSystemCommands = (): SystemCommandPort =>
  createSystemCommandPort({
    resolveCommandPath(command) {
      return Effect.succeed(command === "gh" ? command : null);
    },
    versionCommand() {
      return Effect.die(new Error("unexpected version command"));
    },
    runCommandAllowFailure(command, args, options) {
      return Effect.sync(() => {
        if (args[0] === "api" && args[1] === "user") {
          return { ok: true, stdout: "octocat\n", stderr: "" };
        }
        return {
          ok: true,
          stdout: `Logged in to ${options?.env?.GH_PROMPT_DISABLED ? "github.com" : command} account octocat\n`,
          stderr: args.join(" "),
        };
      });
    },
  });
type GithubPullEntry = {
  number: number;
  state?: string;
  draft?: boolean;
  mergedAt?: string | null;
  updatedAt?: string;
};
const githubPull = (entry: GithubPullEntry) => ({
  number: entry.number,
  html_url: `https://github.com/openai/openducktor/pull/${entry.number}`,
  draft: entry.draft ?? false,
  state: entry.state ?? "open",
  created_at: "2026-05-10T09:00:00.000Z",
  updated_at: entry.updatedAt ?? "2026-05-10T10:00:00.000Z",
  merged_at: entry.mergedAt ?? null,
  closed_at: null,
  head: { ref: "odt/task-1", sha: "c".repeat(40) },
  base: { ref: "main" },
});
const githubPullListPayload = (entries: GithubPullEntry[]): string =>
  JSON.stringify(entries.map(githubPull));
const githubPullResponsePayload = (entry: GithubPullEntry): string =>
  JSON.stringify(githubPull(entry));
/** A signed-in `gh` that records its calls. `respond` gives the output of a pull request command. */
const createGhSystemCommands = ({
  calls,
  available = true,
  respond,
}: {
  calls: unknown[];
  available?: boolean;
  respond: (args: readonly string[]) => string | undefined;
}): SystemCommandPort =>
  createSystemCommandPort({
    resolveCommandPath(command) {
      calls.push({ type: "resolveCommand", command });
      return Effect.succeed(command === "gh" && available ? command : null);
    },
    versionCommand: () => Effect.succeed("gh version test"),
    runCommandAllowFailure(command, args, options) {
      calls.push({ type: "command", command, args, options });
      const stdout = args[0] === "api" && args[1] === "user" ? "octocat\n" : respond(args);
      return stdout === undefined
        ? Effect.fail(
            new HostOperationError({
              operation: "test.runCommandAllowFailure",
              message: `unexpected command args: ${args.join(" ")}`,
              details: { command, args, options },
            }),
          )
        : Effect.succeed({ ok: true, stdout, stderr: "" });
    },
  });
const createPullRequestDetectSystemCommands = ({
  calls,
  openPayload = "[]",
  allPayload = "[]",
}: {
  calls: unknown[];
  openPayload?: string;
  allPayload?: string;
}): SystemCommandPort =>
  createGhSystemCommands({
    calls,
    respond: (args) => {
      if (args.includes("state=open")) return openPayload;
      return args.includes("state=all") ? allPayload : undefined;
    },
  });
const createPullRequestUpsertSystemCommands = ({
  calls,
  payload,
}: {
  calls: unknown[];
  payload: string;
}): SystemCommandPort =>
  createGhSystemCommands({
    calls,
    respond: (args) =>
      args.includes("--method") && (args.includes("POST") || args.includes("PATCH"))
        ? payload
        : undefined,
  });
const createPullRequestSyncSystemCommands = ({
  payload,
  ...input
}: {
  calls: unknown[];
  available?: boolean;
  payload: string;
}): SystemCommandPort =>
  createGhSystemCommands({
    ...input,
    respond: (args) => (args.some((arg) => arg.includes("pulls/42")) ? payload : undefined),
  });

export type { TaskActivityGuardPort, TaskStorePort };
export {
  createAgentSessionRecord,
  createAgentSessionSettingsConfig,
  createAgentSessionTaskStore,
  createAgentSessionWorkspaceSettingsService,
  createApprovalSystemCommands,
  createBuildSettingsConfig,
  createBuildStartGitPort,
  createBuildStartRuntimeRegistry,
  createBuildStartWorktreeFiles,
  createBuildSystemCommands,
  createBuildWorkspaceSettingsService,
  createDirectMergeGitPort,
  createDirectMergeTaskWorktreeService,
  createPullRequestDetectSystemCommands,
  createPullRequestSyncSystemCommands,
  createPullRequestUpsertSystemCommands,
  createRuntimeDefinitionsService,
  createSystemCommandPort,
  createTaskService,
  createTaskServiceWithMutationProgress,
  extendGitPort,
  extendSettingsConfigPort,
  githubPullListPayload,
  githubPullResponsePayload,
  githubWorkspaceSettings,
  pullRequest,
  task,
};
