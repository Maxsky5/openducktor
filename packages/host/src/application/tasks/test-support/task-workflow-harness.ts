import type { TaskWorkflowAssignment } from "../../../ports/task-workflow-port";
import { BUILTIN_TASK_ASSIGNMENT } from "../task-workflows";
import { specPlanBuildReference } from "@openducktor/workflows/test-support";
import type { TaskWorkflowResolver } from "../../../ports/task-workflow-port";
import { builtinTaskWorkflows, testWorkspaceWorkflows } from "../../../test-support/task-workflows";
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
  CommitsAheadBehind,
  GitBranch,
  GitCurrentBranch,
  RepoConfig,
  TaskCard,
  WorkspaceRecord,
} from "@openducktor/contracts";
import {
  globalConfigSchema,
  RUNTIME_DESCRIPTORS_BY_KIND,
  type RuntimeInstanceSummary,
  runtimeKindSchema,
} from "@openducktor/contracts";
import { savedRepoSettingsReads } from "../../../test-support/repo-settings-test-doubles";
import { Effect } from "effect";
import { createToolDiscoveryAdapter } from "../../../adapters/system/tool-discovery";
import { HostOperationError } from "../../../effect/host-errors";
import type { GitPort } from "../../../ports/git-port";
import type { RuntimeRegistryPort } from "../../../ports/runtime-registry-port";
import type { SettingsConfigPort } from "../../../ports/settings-config-port";
import type { SystemCommandPort } from "../../../ports/system-command-port";
import type { TaskActivityGuardPort as RealTaskActivityGuardPort } from "../../../ports/task-activity-guard-port";
import type { TaskStorePort as RealTaskStorePort } from "../../../ports/task-repository-ports";
import type { WorktreeFilePort } from "../../../ports/worktree-file-port";
import {
  WorktreeActionExitError,
  type WorktreeActionRunner,
  WorktreeKeptForRunningActionsError,
} from "../../actions/worktree-action-runner";
import { createRuntimeDefinitionsService } from "../../runtimes/runtime-definitions-service";
import type { WorkspaceSettingsService } from "../../workspaces/workspace-settings-service";
import {
  type CreateTaskServiceInput,
  createTaskService as createRealTaskService,
  createTaskServiceWithMutationProgress as createRealTaskServiceWithMutationProgress,
} from "../task-service";
import type { TaskWorktreeService } from "../worktrees/task-worktree-service";
import { createDefaultGitProviderResolver } from "./git-provider-test-support";
import { repoConfigFixture } from "../../../test-support/repo-config-fixture";
import { workspaceRecordFixture } from "../../../test-support/workspace-record-fixture";

const task = (
  overrides: Partial<TaskCard & TaskWorkflowAssignment> = {},
): TaskCard & TaskWorkflowAssignment => ({
  ...BUILTIN_TASK_ASSIGNMENT,
  id: "task-1",
  title: "Task 1",
  description: "",
  status: "open",
  priority: 2,
  issueType: "task",
  removeWorktreeOnClose: null,
  workflow: specPlanBuildReference(),
  workflowSteps: [],
  availableActions: [],
  labels: [],
  artifactSummary: {
    spec: { present: false },
    plan: { present: false },
    qaReport: { present: false },
  },
  agentWorkflows: {
    spec: { required: false, canSkip: true, available: false, completed: false },
    planner: { required: false, canSkip: true, available: false, completed: false },
    build: { required: true, canSkip: false, available: false, completed: false },
    qa: { required: true, canSkip: false, available: false, completed: false },
  },
  updatedAt: "2026-01-02T03:04:05Z",
  createdAt: "2026-01-01T03:04:05Z",
  ...overrides,
});
const createAgentSessionRecord = (
  overrides: Partial<AgentSessionRecord> = {},
): AgentSessionRecord => ({
  externalSessionId: "session-1",
  role: "build",
  startedAt: "2026-05-10T10:00:00.000Z",
  runtimeKind: "opencode",
  workingDirectory: "/repo",
  selectedModel: null,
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
type TaskActivityGuardPort = RealTaskActivityGuardPort;
const createSettingsConfigPort = <Overrides extends Partial<SettingsConfigPort>>(
  port: Overrides,
): SettingsConfigPort => createSettingsConfigTestDouble(port);
const createSystemCommandPort = <Overrides extends Partial<SystemCommandPort>>(
  port: Overrides,
): SystemCommandPort => ({
  resolveCommandPath: (command: string) => Effect.succeed(command),
  versionCommand: () => Effect.succeed(null),
  runCommandAllowFailure: () => Effect.succeed({ ok: false, stdout: "", stderr: "" }),
  ...port,
});
const defaultSystemCommands = createSystemCommandPort({});
const createWorktreeFilePort = (port: Partial<WorktreeFilePort>): WorktreeFilePort =>
  createWorktreeFilePortTestDouble(port);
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
const createGitPort = (port: Partial<GitPort>): GitPort =>
  createGitPortTestDouble({
    canonicalizePath: (path: string) => Effect.succeed(path),
    ...port,
  });
const createWorkspaceSettingsServicePort = (
  service: Partial<WorkspaceSettingsService> | undefined,
): WorkspaceSettingsService | undefined =>
  service ? createWorkspaceSettingsServiceTestDouble(service) : undefined;
const extendGitPort = (base: GitPort, overrides: Partial<GitPort>): GitPort =>
  createGitPort({ ...base, ...overrides });
const extendSettingsConfigPort = (
  base: SettingsConfigPort,
  overrides: Partial<SettingsConfigPort>,
): SettingsConfigPort => {
  const methods: Partial<SettingsConfigPort> = { ...base };
  if (overrides.readConfig !== undefined) {
    delete methods.readGlobalConfig;
    delete methods.readRepoConfig;
    delete methods.readRepoConfigByRepoPath;
    delete methods.readWorkspaceCatalogSnapshot;
    delete methods.readAutopilotSettings;
  }
  if (overrides.updateConfig !== undefined) delete methods.applyConfigChange;
  return createSettingsConfigPort({ ...methods, ...overrides });
};
const createTaskStorePort = (overrides: TaskStorePort): RealTaskStorePort =>
  createTaskStoreTestDouble(overrides);
type TaskServiceTestInput = Omit<
  CreateTaskServiceInput,
  "taskStore" | "taskActivityGuard" | "taskWorkflows"
> & {
  taskActivityGuard?: TaskActivityGuardPort;
  taskWorkflows?: TaskWorkflowResolver;
} & (
    | { taskStore: TaskStorePort; atomicTaskStore?: never }
    | { atomicTaskStore: RealTaskStorePort; taskStore?: never }
  );

const createTaskServiceInput = (input: TaskServiceTestInput): CreateTaskServiceInput => {
  const {
    taskActivityGuard,
    taskStore,
    atomicTaskStore,
    toolDiscovery,
    workspaceSettingsService: workspaceSettingsServiceInput,
    ...rest
  } = input;
  const workspaceSettingsService = createWorkspaceSettingsServicePort(
    workspaceSettingsServiceInput,
  );
  const systemCommands = rest.systemCommands ?? defaultSystemCommands;
  const resolvedToolDiscovery = toolDiscovery ?? createToolDiscoveryAdapter({ systemCommands });
  const taskServiceInput: CreateTaskServiceInput = {
    ...rest,
    gitProviderResolver: rest.gitProviderResolver ?? createDefaultGitProviderResolver(),
    terminalService:
      rest.terminalService ??
      ({
        acquireTaskCleanup: () => Effect.succeed({ closedTerminalIds: [] }),
      } satisfies NonNullable<CreateTaskServiceInput["terminalService"]>),
    browserTabs: rest.browserTabs ?? { closeOwnerTabs: () => Effect.succeed(false) },
    worktreeActions: rest.worktreeActions ?? createBuildWorktreeActions([]),
    toolDiscovery: resolvedToolDiscovery,
    taskStore: atomicTaskStore ?? createTaskStorePort(taskStore!),
    taskWorkflows: rest.taskWorkflows ?? builtinTaskWorkflows,
    workspaceWorkflows:
      rest.workspaceWorkflows ?? testWorkspaceWorkflows(rest.taskWorkflows ?? builtinTaskWorkflows),
  };
  if (workspaceSettingsService) {
    taskServiceInput.workspaceSettingsService = workspaceSettingsService;
  }
  if (taskActivityGuard) {
    taskServiceInput.taskActivityGuard = taskActivityGuard;
  }
  return taskServiceInput;
};
const createTaskService = (input: TaskServiceTestInput) =>
  createRealTaskService(createTaskServiceInput(input));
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
const createAgentSessionSettingsConfig = (existingPaths: Set<string>): SettingsConfigPort =>
  createSettingsConfigPort({
    readConfig() {
      return Effect.die(new Error("unexpected read config"));
    },
    updateConfig() {
      return Effect.die(new Error("unexpected write config"));
    },
    defaultWorktreeBasePath(workspaceId) {
      return `/worktrees/${workspaceId}`;
    },
    defaultRepoWorktreeBasePath() {
      return "/repo-default-worktrees/repo";
    },
    resolveConfiguredPath(rawPath) {
      return rawPath;
    },
    canonicalizePath(rawPath) {
      return existingPaths.has(rawPath)
        ? Effect.succeed(rawPath)
        : Effect.fail(
            new HostOperationError({
              operation: "test.canonicalizePath",
              message: `Path does not exist: ${rawPath}`,
              details: { rawPath },
            }),
          );
    },
    pathExists(path) {
      return Effect.succeed(existingPaths.has(path));
    },
    join(...paths) {
      return paths.join("/").replaceAll(/\/+/g, "/");
    },
  });
const createAgentSessionWorkspaceSettingsService = (
  workspace: Pick<WorkspaceRecord, "repoPath" | "effectiveWorktreeBasePath">,
): WorkspaceSettingsService => {
  const record = workspaceRecordFixture({
    repoPath: workspace.repoPath,
    iconDataUrl: null,
    defaultWorktreeBasePath: "/worktrees/repo",
    effectiveWorktreeBasePath: workspace.effectiveWorktreeBasePath,
  });
  const config = repoConfigFixture({
    ...record,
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
const createBuildSettingsConfig = (
  existingPaths: Set<string>,
  repoPath = "/repo",
): SettingsConfigPort =>
  createSettingsConfigPort({
    readConfig() {
      return Effect.succeed(
        globalConfigSchema.parse({
          version: 4,
          workspaces: {
            repo: repoConfigFixture({ repoPath, worktreeCopyPaths: [] }),
          },
        }),
      );
    },
    updateConfig() {
      return Effect.die(new Error("unexpected write config"));
    },
    defaultWorktreeBasePath(workspaceId) {
      return `/worktrees/${workspaceId}`;
    },
    defaultRepoWorktreeBasePath() {
      return "/repo-default-worktrees/repo";
    },
    resolveConfiguredPath(rawPath) {
      return rawPath;
    },
    canonicalizePath(rawPath) {
      return existingPaths.has(rawPath)
        ? Effect.succeed(rawPath)
        : Effect.fail(
            new HostOperationError({
              operation: "test.canonicalizePath",
              message: `Path does not exist: ${rawPath}`,
              details: { rawPath },
            }),
          );
    },
    pathExists(path) {
      return Effect.succeed(existingPaths.has(path));
    },
    join(...paths) {
      return paths.join("/").replaceAll(/\/+/g, "/");
    },
  });
const createBuildWorkspaceSettingsService = (
  repoConfig: Partial<RepoConfig> & Pick<RepoConfig, "workspaceId" | "repoPath" | "hooks">,
): WorkspaceSettingsService => {
  const saved = {
    workspaceName: "Repo",
    branchPrefix: "odt",
    defaultTargetBranch: { remote: "origin", branch: "main" },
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
/** Records each worktree action run and each terminal stop in `calls`. */
const createBuildWorktreeActions = (
  calls: unknown[],
  options: { failMessage?: string; stopFailMessage?: string } = {},
): WorktreeActionRunner => ({
  createRun: (target) => ({
    run(input) {
      return Effect.suspend(() => {
        calls.push({ type: "runWorktreeActions", worktreePath: target.worktreePath, ...input });
        if (options.failMessage === undefined) return Effect.void;
        return Effect.fail(
          new WorktreeActionExitError({
            actionName: "Install",
            exitCode: 1,
            signal: null,
            outputTail: [],
            message: options.failMessage,
          }),
        );
      });
    },
    stopTerminals: () =>
      Effect.suspend(() => {
        calls.push({ type: "stopWorktreeActionTerminals", ...target });
        return options.stopFailMessage === undefined
          ? Effect.void
          : Effect.fail(
              new WorktreeKeptForRunningActionsError({
                ...target,
                terminalIds: ["terminal-1"],
                message: options.stopFailMessage,
                cause: [],
              }),
            );
      }),
  }),
});
const createBuildStartWorktreeFiles = (calls: unknown[]): WorktreeFilePort =>
  createWorktreeFilePort({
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
    pathIsWithinRoot(root, candidate) {
      return Effect.sync(() => {
        return candidate === root || candidate.startsWith(`${root}/`);
      });
    },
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
const createBuildStartGitPort = ({
  calls,
  references = new Set(["origin/main"]),
}: {
  calls: unknown[];
  references?: Set<string>;
}): GitPort =>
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
    listWorktrees() {
      return Effect.die(new Error("unexpected list worktrees"));
    },
    referenceExists(workingDir, reference) {
      return Effect.sync(() => {
        calls.push({ type: "referenceExists", workingDir, reference });
        return references.has(reference);
      });
    },
    listRemoteNames() {
      return Effect.succeed([]);
    },
    listRemotes() {
      return Effect.sync(() => {
        return [];
      });
    },
    listBranches() {
      return Effect.sync(() => {
        return [];
      });
    },
    getCurrentBranch(workingDir) {
      return Effect.sync(() => {
        calls.push({ type: "currentBranch", workingDir });
        return { name: "odt/task-1-task-1", detached: false };
      });
    },
    getStatus() {
      return Effect.sync(() => {
        return [];
      });
    },
    getDiff() {
      return Effect.sync(() => {
        return [];
      });
    },
    getWorktreeStatusData() {
      return Effect.die(new Error("unexpected worktree status"));
    },
    getWorktreeStatusSummaryData() {
      return Effect.die(new Error("unexpected worktree status summary"));
    },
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
    isAncestor() {
      return Effect.sync(() => {
        return true;
      });
    },
    suggestedSquashCommitMessage() {
      return Effect.die(new Error("unexpected suggested squash commit message"));
    },
    mergeBranch() {
      return Effect.die(new Error("unexpected merge branch"));
    },
    switchBranch() {
      return Effect.die(new Error("unexpected switch branch"));
    },
    commitsAheadBehind() {
      return Effect.sync(() => {
        return { ahead: 0, behind: 0 };
      });
    },
    fetchRemote() {
      return Effect.die(new Error("unexpected fetch"));
    },
    listRefTips() {
      return Effect.die(new Error("unexpected ref tip list"));
    },
    listRefNames() {
      // No branch exists, as listBranches reports.
      return Effect.succeed([]);
    },
    resolveFetchRemotes() {
      return Effect.die(new Error("unexpected fetch remote resolution"));
    },
    countCommitsAhead() {
      return Effect.die(new Error("unexpected ahead count"));
    },
    mergeTreeOids() {
      return Effect.die(new Error("unexpected merge tree"));
    },
    readReflogs() {
      return Effect.die(new Error("unexpected reflog read"));
    },
    pullBranch() {
      return Effect.die(new Error("unexpected pull"));
    },
    commitAll() {
      return Effect.die(new Error("unexpected commit"));
    },
    pushBranch() {
      return Effect.die(new Error("unexpected push"));
    },
    rebaseBranch() {
      return Effect.die(new Error("unexpected rebase"));
    },
    rebaseAbort() {
      return Effect.die(new Error("unexpected rebase abort"));
    },
    abortConflict() {
      return Effect.die(new Error("unexpected conflict abort"));
    },
  });
const createDirectMergeGitPort = ({
  calls,
  canonicalPaths = {},
  currentBranches = {},
  branches = {},
  aheadBehind = {},
  ancestorResults = {},
  removeWorktreeErrors = {},
}: {
  calls: unknown[];
  canonicalPaths?: Record<string, string>;
  currentBranches?: Record<string, GitCurrentBranch>;
  branches?: Record<string, GitBranch[]>;
  aheadBehind?: Record<string, CommitsAheadBehind>;
  ancestorResults?: Record<string, boolean>;
  removeWorktreeErrors?: Record<string, Error>;
}): GitPort =>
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
    canonicalizePath(path) {
      return Effect.sync(() => {
        return canonicalPaths[path] ?? path;
      });
    },
    isGitRepository() {
      return Effect.sync(() => {
        return true;
      });
    },
    readCheckout(path) {
      return Effect.succeed({ root: path, commonDirectory: "/shared/.git" });
    },
    isRegisteredWorktree() {
      return Effect.succeed(true);
    },
    listWorktrees() {
      return Effect.die(new Error("unexpected list worktrees"));
    },
    referenceExists() {
      return Effect.succeed(true);
    },
    listRemoteNames() {
      return Effect.succeed([]);
    },
    listRemotes() {
      return Effect.sync(() => {
        return [];
      });
    },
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
    getStatus() {
      return Effect.sync(() => {
        return [];
      });
    },
    getDiff() {
      return Effect.sync(() => {
        return [];
      });
    },
    getWorktreeStatusData() {
      return Effect.die(new Error("unexpected worktree status"));
    },
    getWorktreeStatusSummaryData() {
      return Effect.die(new Error("unexpected worktree status summary"));
    },
    createWorktree() {
      return Effect.die(new Error("unexpected create worktree"));
    },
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
    suggestedSquashCommitMessage() {
      return Effect.die(new Error("unexpected suggested squash commit message"));
    },
    mergeBranch() {
      return Effect.die(new Error("unexpected merge branch"));
    },
    switchBranch() {
      return Effect.die(new Error("unexpected switch branch"));
    },
    restoreWorktreeToReference(workingDirectory, reference) {
      return Effect.sync(() => {
        calls.push({ type: "restoreWorktree", workingDirectory, reference });
        return true;
      });
    },
    commitsAheadBehind(workingDir, targetBranch) {
      return Effect.sync(() => {
        calls.push({ type: "aheadBehind", workingDir, targetBranch });
        return aheadBehind[`${workingDir}|${targetBranch}`] ?? { ahead: 0, behind: 0 };
      });
    },
    fetchRemote() {
      return Effect.die(new Error("unexpected fetch"));
    },
    listRefTips() {
      return Effect.die(new Error("unexpected ref tip list"));
    },
    listRefNames(workingDir) {
      return Effect.sync(() =>
        (branches[workingDir] ?? [])
          .filter((branch) => !branch.isRemote)
          .map((branch) => `refs/heads/${branch.name}`),
      );
    },
    resolveFetchRemotes() {
      return Effect.die(new Error("unexpected fetch remote resolution"));
    },
    countCommitsAhead() {
      return Effect.die(new Error("unexpected ahead count"));
    },
    mergeTreeOids() {
      return Effect.die(new Error("unexpected merge tree"));
    },
    readReflogs() {
      return Effect.die(new Error("unexpected reflog read"));
    },
    pullBranch() {
      return Effect.die(new Error("unexpected pull"));
    },
    commitAll() {
      return Effect.die(new Error("unexpected commit"));
    },
    pushBranch() {
      return Effect.die(new Error("unexpected push"));
    },
    rebaseBranch() {
      return Effect.die(new Error("unexpected rebase"));
    },
    rebaseAbort() {
      return Effect.die(new Error("unexpected rebase abort"));
    },
    abortConflict() {
      return Effect.die(new Error("unexpected conflict abort"));
    },
  });
const createDirectMergeTaskWorktreeService = (
  workingDirectory: string | null,
): TaskWorktreeService => ({
  getTaskWorktree: () => Effect.succeed(workingDirectory === null ? null : { workingDirectory }),
});
const createApprovalSystemCommands = (available = true): SystemCommandPort =>
  createSystemCommandPort({
    resolveCommandPath(command) {
      return Effect.succeed(command === "gh" && available ? command : null);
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
const githubPullListPayload = (
  entries: Array<{
    number: number;
    state?: string;
    draft?: boolean;
    mergedAt?: string | null;
    updatedAt?: string;
    head?: string;
    base?: string;
  }>,
): string =>
  JSON.stringify(
    entries.map((entry) => ({
      number: entry.number,
      html_url: `https://github.com/openai/openducktor/pull/${entry.number}`,
      draft: entry.draft ?? false,
      state: entry.state ?? "open",
      created_at: "2026-05-10T09:00:00.000Z",
      updated_at: entry.updatedAt ?? "2026-05-10T10:00:00.000Z",
      merged_at: entry.mergedAt ?? null,
      closed_at: null,
      head: { ref: entry.head ?? "odt/task-1" },
      base: { ref: entry.base ?? "main" },
    })),
  );
const githubPullResponsePayload = (entry: {
  number: number;
  state?: string;
  draft?: boolean;
  mergedAt?: string | null;
  updatedAt?: string;
  head?: string;
  base?: string;
}): string =>
  JSON.stringify({
    number: entry.number,
    html_url: `https://github.com/openai/openducktor/pull/${entry.number}`,
    draft: entry.draft ?? false,
    state: entry.state ?? "open",
    created_at: "2026-05-10T09:00:00.000Z",
    updated_at: entry.updatedAt ?? "2026-05-10T10:00:00.000Z",
    merged_at: entry.mergedAt ?? null,
    closed_at: null,
    head: { ref: entry.head ?? "odt/task-1" },
    base: { ref: entry.base ?? "main" },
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
  createSystemCommandPort({
    resolveCommandPath(command) {
      calls.push({ type: "resolveCommand", command });
      return Effect.succeed(command === "gh" ? command : null);
    },
    versionCommand() {
      return Effect.die(new Error("unexpected version command"));
    },
    runCommandAllowFailure(command, args, options) {
      calls.push({ type: "command", command, args, options });
      if (args[0] === "api" && args[1] === "user") {
        return Effect.succeed({
          ok: true,
          stdout: "octocat\n",
          stderr: "",
        });
      }
      if (args.includes("state=open")) {
        return Effect.succeed({ ok: true, stdout: openPayload, stderr: "" });
      }
      if (args.includes("state=all")) {
        return Effect.succeed({ ok: true, stdout: allPayload, stderr: "" });
      }
      return Effect.fail(
        new HostOperationError({
          operation: "test.runCommandAllowFailure",
          message: `unexpected command args: ${args.join(" ")}`,
          details: { command, args, options },
        }),
      );
    },
  });
const createPullRequestUpsertSystemCommands = ({
  calls,
  payload,
}: {
  calls: unknown[];
  payload: string;
}): SystemCommandPort =>
  createSystemCommandPort({
    resolveCommandPath(command) {
      calls.push({ type: "resolveCommand", command });
      return Effect.succeed(command === "gh" ? command : null);
    },
    versionCommand() {
      return Effect.succeed("gh version test");
    },
    runCommandAllowFailure(command, args, options) {
      calls.push({ type: "command", command, args, options });
      if (args[0] === "api" && args[1] === "user") {
        return Effect.succeed({
          ok: true,
          stdout: "octocat\n",
          stderr: "",
        });
      }
      if (args.includes("--method") && (args.includes("POST") || args.includes("PATCH"))) {
        return Effect.succeed({ ok: true, stdout: payload, stderr: "" });
      }
      return Effect.fail(
        new HostOperationError({
          operation: "test.runCommandAllowFailure",
          message: `unexpected command args: ${args.join(" ")}`,
          details: { command, args, options },
        }),
      );
    },
  });
const createPullRequestSyncSystemCommands = ({
  calls,
  available = true,
  payload,
}: {
  calls: unknown[];
  available?: boolean;
  payload: string;
}): SystemCommandPort =>
  createSystemCommandPort({
    resolveCommandPath(command) {
      calls.push({ type: "resolveCommand", command });
      return Effect.succeed(command === "gh" && available ? command : null);
    },
    versionCommand() {
      return Effect.succeed("gh version test");
    },
    runCommandAllowFailure(command, args, options) {
      calls.push({ type: "command", command, args, options });
      if (args[0] === "api" && args[1] === "user") {
        return Effect.succeed({ ok: true, stdout: "octocat\n", stderr: "" });
      }
      if (args.some((arg) => arg.includes("pulls/42"))) {
        return Effect.succeed({ ok: true, stdout: payload, stderr: "" });
      }
      return Effect.fail(
        new HostOperationError({
          operation: "test.runCommandAllowFailure",
          message: `unexpected command args: ${args.join(" ")}`,
          details: { command, args, options },
        }),
      );
    },
  });

export type { RuntimeRegistryPort, TaskActivityGuardPort, TaskStorePort, WorktreeFilePort };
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
  createBuildWorktreeActions,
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
  pullRequest,
  task,
};
