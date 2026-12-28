import { TEST_RUNNER_ID, testWorkspaceRecordCheckouts } from "./runner-fixture";
import { specPlanBuildWorkflow, SPEC_PLAN_BUILD_BOARD } from "@openducktor/workflows";
import {
  type ChatSettings,
  DEFAULT_AGENT_RUNTIMES,
  DEFAULT_APPEARANCE_SETTINGS,
  DEFAULT_CHAT_SETTINGS,
  DEFAULT_GENERAL_SETTINGS,
  DEFAULT_KANBAN_SETTINGS,
  GITHUB_PROVIDER_DESCRIPTOR,
  type HostMcpBridgeStatus,
  type HostRuntimeStatus,
  type PublicTaskSummaryTask,
  type RepoGitConfig,
  repositoryGitProviderContextSchema,
  type RepositoryGitProviderContext,
  settingsRepoConfigSchema,
  type SettingsRepoConfig,
  type SettingsSnapshot,
  type TaskCard as WireTaskCard,
  taskCardSchema,
  type TaskStoreCheck,
  type WorkspaceRecord,
} from "@openducktor/contracts";
import type {
  AgentModelCatalog,
  AgentRuntimeCatalog,
  AgentSkillCatalog,
  AgentSlashCommandCatalog,
  AgentSubagentCatalog,
} from "@openducktor/core";
import type { WorkspaceActivityObserver } from "../workspace-activity/workspace-activity-observer";
import {
  UNKNOWN_WORKSPACE_ACTIVITY,
  type WorkspaceActivityState,
  type WorkspaceSessionLiveState,
} from "../workspace-activity/workspace-activity-state";
import { type AgentSessionSummary, toAgentSessionSummary } from "../sessions/agent-sessions-store";
import { createSessionMessagesState } from "../sessions/agent-orchestrator/support/messages";
import { createSessionMessagesFixture } from "./session-message-test-helpers";
import type {
  AgentChatMessage,
  AgentSessionState,
  SessionMessagesState,
} from "../types/agent-orchestrator";
import type { HostRuntimeStatusMap, ObservedCheck } from "../types/diagnostics";
import type { HostRuntimeStatusContextValue, RepoSettingsInput } from "../types/session-slices";
import type { TasksStateContextValue } from "../types/state-slices";
import { toProfileById, toStatusByProfileId } from "../lib/runtime-profile-labels";
import { type ResolvedTaskCard as TaskCard } from "@openducktor/workflows";
import { createSpecPlanBuildNotificationSettings } from "@openducktor/workflows/test-support";

export type RuntimeCatalogFixtureSurfaces = {
  models?: AgentModelCatalog;
  slashCommands?: AgentSlashCommandCatalog;
  skills?: AgentSkillCatalog;
  subagents?: AgentSubagentCatalog;
};

export const createRuntimeCatalogFixture = ({
  models,
  slashCommands,
  skills,
  subagents,
}: RuntimeCatalogFixtureSurfaces = {}): AgentRuntimeCatalog => {
  const catalog: AgentRuntimeCatalog = {};
  if (models !== undefined) {
    catalog.models = { status: "available", catalog: models };
  }
  if (slashCommands !== undefined) {
    catalog.slashCommands = { status: "available", catalog: slashCommands };
  }
  if (skills !== undefined) {
    catalog.skills = { status: "available", catalog: skills };
  }
  if (subagents !== undefined) {
    catalog.subagents = { status: "available", catalog: subagents };
  }
  return catalog;
};

const BASE_TASK_STORE_CHECK_FIXTURE: TaskStoreCheck = {
  taskStoreOk: true,
  taskStorePath: "/repo/.openducktor/task-stores/workspace-1/database.sqlite",
  taskStoreError: null,
  repoStoreHealth: {
    category: "healthy",
    status: "ready",
    isReady: true,
    detail: "The host database is ready.",
    databasePath: "/repo/.openducktor/task-stores/workspace-1/database.sqlite",
  },
};

type RepoStoreHealthFixtureOverrides = Partial<TaskStoreCheck["repoStoreHealth"]>;

export type TaskStoreCheckFixtureOverrides = Omit<Partial<TaskStoreCheck>, "repoStoreHealth"> & {
  repoStoreHealth?: RepoStoreHealthFixtureOverrides;
};

export type ChatSettingsFixtureOverrides = Partial<ChatSettings>;

export type SettingsSnapshotFixtureOverrides = Omit<
  Partial<SettingsSnapshot>,
  "appearance" | "chat" | "general" | "git" | "kanban"
> & {
  appearance?: Partial<SettingsSnapshot["appearance"]>;
  chat?: ChatSettingsFixtureOverrides;
  general?: Partial<SettingsSnapshot["general"]>;
  git?: Partial<SettingsSnapshot["git"]>;
  kanban?: Partial<SettingsSnapshot["kanban"]>;
};

type TaskCardFixture = TaskCard & {
  agentWorkflows: Record<"spec" | "planner" | "build" | "qa", TaskCard["agentWorkflows"][string]>;
};

const BASE_TASK_CARD_FIXTURE: TaskCardFixture = {
  workflow: {
    id: specPlanBuildWorkflow.definition.id,
    revision: specPlanBuildWorkflow.definition.revision,
  },
  workflowSteps: [],
  taskWorkflow: specPlanBuildWorkflow,
  sharedState: SPEC_PLAN_BUILD_BOARD.states[0]!,
  runnerId: TEST_RUNNER_ID,
  pendingRunnerId: null,
  id: "task-1",
  title: "Task",
  description: "",
  status: "open",
  priority: 2,
  issueType: "task",
  removeWorktreeOnClose: null,
  availableActions: [],
  labels: [],
  pullRequest: undefined,
  artifactSummary: {
    spec: { present: false },
    plan: { present: false },
    qaReport: { present: false },
  },
  agentWorkflows: {
    spec: { required: false, canSkip: true, available: true, completed: false },
    planner: { required: false, canSkip: true, available: true, completed: false },
    build: { required: true, canSkip: false, available: true, completed: false },
    qa: { required: false, canSkip: true, available: false, completed: false },
  },
  updatedAt: "2026-02-22T08:00:00.000Z",
  createdAt: "2026-02-22T08:00:00.000Z",
};

export const TEST_EXTERNAL_SESSION_IDS = {
  default: "external-1",
  secondary: "external-2",
  chatDefault: "ext-1",
} as const;

const BASE_AGENT_SESSION_FIXTURE: AgentSessionState = {
  runnerId: TEST_RUNNER_ID,
  externalSessionId: TEST_EXTERNAL_SESSION_IDS.default,
  sessionAssociation: {
    kind: "workflow",
    workspaceId: "workspace-1",
    taskId: "task-1",
    role: "spec",
  },
  runtimeKind: "opencode",
  status: "idle",
  runtimeStatusMessage: null,
  startedAt: "2026-02-22T08:00:00.000Z",
  workingDirectory: "/tmp/repo/worktree",
  livePresence: "unobserved",
  historyLoadState: "loaded",
  messages: createSessionMessagesState(TEST_EXTERNAL_SESSION_IDS.default),
  contextUsage: null,
  pendingApprovals: [],
  pendingQuestions: [],
  selectedModel: null,
};

export const createGitProviderConfigFixture = ({
  owner = "example",
  name = "repo",
  enabled = true,
}: {
  owner?: string;
  name?: string;
  enabled?: boolean;
} = {}): NonNullable<RepoGitConfig["provider"]> => ({
  id: "github",
  enabled,
  autoDetected: false,
  repository: { host: "github.com", owner, name },
});

const BASE_GIT_PROVIDER_CONTEXT_FIXTURE = {
  descriptor: GITHUB_PROVIDER_DESCRIPTOR,
  config: createGitProviderConfigFixture(),
  health: {
    providerId: "github",
    enabled: true,
    available: true,
    executablePath: "gh",
    version: "gh version 2.95.0",
    authenticated: true,
    account: "octocat",
    repositoryMappingValid: true,
  },
} satisfies NonNullable<RepositoryGitProviderContext>;

type GitProviderContextFixtureOptions = {
  available?: boolean;
  enabled?: boolean;
  supportsPullRequests?: boolean;
  supportsPullRequestReview?: boolean;
};

export const createGitProviderContextFixture = ({
  available = true,
  enabled = true,
  supportsPullRequests = true,
  supportsPullRequestReview = true,
}: GitProviderContextFixtureOptions = {}): NonNullable<RepositoryGitProviderContext> => {
  const context = {
    ...BASE_GIT_PROVIDER_CONTEXT_FIXTURE,
    descriptor: {
      ...BASE_GIT_PROVIDER_CONTEXT_FIXTURE.descriptor,
      capabilities: {
        supportsPullRequests,
        supportsPullRequestReview: supportsPullRequests && supportsPullRequestReview,
      },
    },
    config: {
      ...BASE_GIT_PROVIDER_CONTEXT_FIXTURE.config,
      enabled,
    },
    health: {
      ...BASE_GIT_PROVIDER_CONTEXT_FIXTURE.health,
      enabled,
      available,
      reason: available ? undefined : "Sign in to GitHub CLI.",
      authenticated: available,
      account: available ? "octocat" : null,
      repositoryMappingValid: available,
    },
  } satisfies NonNullable<RepositoryGitProviderContext>;

  return repositoryGitProviderContextSchema.unwrap().parse(context);
};

export const createChatSettingsFixture = (
  overrides: ChatSettingsFixtureOverrides = {},
): ChatSettings => structuredClone({ ...DEFAULT_CHAT_SETTINGS, ...overrides });

export const createSettingsSnapshotFixture = (
  overrides: SettingsSnapshotFixtureOverrides = {},
): SettingsSnapshot => {
  const { appearance, chat, general, git, kanban, notifications, ...snapshotOverrides } = overrides;
  const merged = {
    theme: "light",
    git: {
      defaultMergeMethod: "merge_commit",
      removeWorktreeOnClose: true,
      sessionPullRequestMergeAction: "keep",
      ...git,
    },
    system: {},
    general: {
      ...DEFAULT_GENERAL_SETTINGS,
      ...general,
    },
    appearance: {
      ...DEFAULT_APPEARANCE_SETTINGS,
      ...appearance,
    },
    chat: createChatSettingsFixture(chat),
    customAgentRoles: [],
    reusablePrompts: [],
    kanban: {
      ...DEFAULT_KANBAN_SETTINGS,
      ...kanban,
    },
    autopilot: {
      alwaysStartQaReviewsFresh: false,
      rules: [],
    },
    notifications: {
      ...createSpecPlanBuildNotificationSettings(),
      ...notifications,
      kinds: {
        ...createSpecPlanBuildNotificationSettings().kinds,
        ...notifications?.kinds,
      },
    },
    agentRuntimes: DEFAULT_AGENT_RUNTIMES,
    agentModelFavorites: [],
    workspaces: {},
    globalPromptOverrides: {},
    globalPromptAppends: {},
    ...snapshotOverrides,
  } satisfies SettingsSnapshot;

  return structuredClone(merged);
};

export const createRepoSettingsConfigFixture = (
  workspaceId: string,
  repoPath: string,
  provider?: RepoGitConfig["provider"],
): SettingsRepoConfig =>
  settingsRepoConfigSchema.parse({
    workspaceId,
    workspaceName: workspaceId,
    environment: {},
    checkouts: [{ runnerId: TEST_RUNNER_ID, checkout: { repoPath } }],
    defaultTargetBranch: { remote: "origin", branch: "main" },
    git: provider === undefined ? {} : { provider },
  });

export const createRepoSettingsInputFixture = (
  overrides: Partial<RepoSettingsInput> = {},
): RepoSettingsInput => ({
  worktreeBasePath: "",
  branchPrefix: "odt",
  defaultModel: null,
  defaultTargetBranch: { remote: "origin", branch: "main" },
  beforeWorktreeRemovalHooks: [],
  actions: { items: [], defaultActionId: null },
  worktreeCopyPaths: [],
  agentDefaults: { spec: null, planner: null, build: null, qa: null },
  ...overrides,
});

export const createTaskStoreCheckFixture = (
  defaults: TaskStoreCheckFixtureOverrides = {},
  overrides: TaskStoreCheckFixtureOverrides = {},
): TaskStoreCheck => {
  const merged = {
    ...BASE_TASK_STORE_CHECK_FIXTURE,
    ...defaults,
    ...overrides,
    repoStoreHealth: {
      ...BASE_TASK_STORE_CHECK_FIXTURE.repoStoreHealth,
      ...defaults.repoStoreHealth,
      ...overrides.repoStoreHealth,
    },
  } satisfies TaskStoreCheck;

  return structuredClone(merged);
};

export const createTaskCardFixture = (
  defaults: Partial<TaskCard> = {},
  overrides: Partial<TaskCard> = {},
): TaskCardFixture => {
  const merged: TaskCardFixture = {
    ...BASE_TASK_CARD_FIXTURE,
    ...defaults,
    ...overrides,
    artifactSummary: {
      ...BASE_TASK_CARD_FIXTURE.artifactSummary,
      ...defaults.artifactSummary,
      ...overrides.artifactSummary,
    },
    agentWorkflows: {
      ...BASE_TASK_CARD_FIXTURE.agentWorkflows,
      ...defaults.agentWorkflows,
      ...overrides.agentWorkflows,
      spec: {
        ...BASE_TASK_CARD_FIXTURE.agentWorkflows.spec,
        ...defaults.agentWorkflows?.spec,
        ...overrides.agentWorkflows?.spec,
      },
      planner: {
        ...BASE_TASK_CARD_FIXTURE.agentWorkflows.planner,
        ...defaults.agentWorkflows?.planner,
        ...overrides.agentWorkflows?.planner,
      },
      build: {
        ...BASE_TASK_CARD_FIXTURE.agentWorkflows.build,
        ...defaults.agentWorkflows?.build,
        ...overrides.agentWorkflows?.build,
      },
      qa: {
        ...BASE_TASK_CARD_FIXTURE.agentWorkflows.qa,
        ...defaults.agentWorkflows?.qa,
        ...overrides.agentWorkflows?.qa,
      },
    },
  } satisfies TaskCardFixture;

  merged.sharedState = SPEC_PLAN_BUILD_BOARD.states.find(({ id }) => id === merged.status)!;
  const flags = new Map(
    specPlanBuildWorkflow.project(merged).workflowSteps.map((step) => [step.id, step]),
  );
  merged.workflowSteps = specPlanBuildWorkflow.definition.steps.map((step) => {
    const projected = flags.get(step.id)!;
    const role = step.kind === "agent" ? merged.agentWorkflows[step.roleId] : undefined;
    const state = role ?? projected;
    const view = {
      id: step.id,
      label: step.label,
      inputs: [...step.inputs],
      outputs: [...step.outputs],
      required: state.required,
      available: state.available,
      completed: state.completed,
    };
    return step.kind === "agent"
      ? { ...view, kind: "agent" as const, roleId: step.roleId }
      : { ...view, kind: "human" as const };
  });

  // The compiled workflow holds functions, so only the card data is cloned.
  const { taskWorkflow, ...data } = merged;
  return { ...structuredClone(data), taskWorkflow };
};

/** The host wire card of a task card fixture: no compiled workflow, board state, or step views. */
export const toWireTaskCard = (card: TaskCard | WireTaskCard): WireTaskCard =>
  // The card schema strips the client-only fields.
  taskCardSchema.parse({
    ...card,
    workflowSteps: card.workflowSteps.map(({ id, required, available, completed }) => ({
      id,
      required,
      available,
      completed,
    })),
  });

/** A host wire card of the built-in workflow, as a host read or command returns it. */
export const createWireTaskCardFixture = (
  defaults: Partial<TaskCard> = {},
  overrides: Partial<TaskCard> = {},
): WireTaskCard => toWireTaskCard(createTaskCardFixture(defaults, overrides));

type AgentSessionFixtureMessages = SessionMessagesState | AgentChatMessage[];

export type AgentSessionFixtureOverrides = Partial<Omit<AgentSessionState, "messages">> & {
  messages?: AgentSessionFixtureMessages;
};

const toAgentSessionFixtureMessages = (
  externalSessionId: string,
  messages: AgentSessionFixtureMessages | undefined,
): SessionMessagesState => {
  return structuredClone(createSessionMessagesFixture(externalSessionId, messages));
};

const assertCanonicalAgentSessionFixtureInput = (input: AgentSessionFixtureOverrides): void => {
  for (const legacyField of ["taskId", "role"] as const) {
    if (Object.hasOwn(input, legacyField)) {
      throw new Error(
        `Agent session fixture overrides must declare sessionAssociation instead of ${legacyField}.`,
      );
    }
  }
};

export const createAgentSessionFixture = (
  defaults: AgentSessionFixtureOverrides = {},
  overrides: AgentSessionFixtureOverrides = {},
): AgentSessionState => {
  assertCanonicalAgentSessionFixtureInput(defaults);
  assertCanonicalAgentSessionFixtureInput(overrides);
  const { messages: defaultMessages, ...defaultSession } = defaults;
  const { messages: overrideMessages, ...overrideSession } = overrides;
  const externalSessionId =
    overrideSession.externalSessionId ??
    defaultSession.externalSessionId ??
    BASE_AGENT_SESSION_FIXTURE.externalSessionId;
  const merged: AgentSessionState = {
    ...BASE_AGENT_SESSION_FIXTURE,
    ...defaultSession,
    ...overrideSession,
    messages: toAgentSessionFixtureMessages(
      externalSessionId,
      overrideMessages ?? defaultMessages ?? BASE_AGENT_SESSION_FIXTURE.messages,
    ),
  };

  const { messages, ...cloneableSession } = merged;
  return {
    ...structuredClone(cloneableSession),
    messages,
  };
};

export const createAgentSessionSummaryFixture = (
  defaults: AgentSessionFixtureOverrides = {},
  overrides: AgentSessionFixtureOverrides = {},
): AgentSessionSummary => toAgentSessionSummary(createAgentSessionFixture(defaults, overrides));

export const createHostMcpBridgeStatusFixture = (
  overrides: Partial<HostMcpBridgeStatus> = {},
): HostMcpBridgeStatus => ({
  state: "ready",
  hostUrl: "http://127.0.0.1:4000",
  failure: null,
  updatedAt: "2026-10-03T10:00:00.000Z",
  revision: 1,
  ...overrides,
});

export const createHostRuntimeStatusFixture = (
  overrides: Partial<HostRuntimeStatus> = {},
): HostRuntimeStatus =>
  structuredClone({
    kind: "opencode",
    enabled: true,
    configuredExecutablePath: "",
    effectiveExecutablePath: null,
    version: null,
    state: "ready",
    trigger: "host_startup",
    runtimeId: `${overrides.kind ?? "opencode"}-runtime-1`,
    startedAt: "2026-02-22T08:00:00.000Z",
    updatedAt: "2026-02-22T08:00:00.000Z",
    failure: null,
    revision: 1,
    ...overrides,
  } satisfies HostRuntimeStatus);

/** Every known kind is ready unless `statusByKind` replaces the map. */
export const createHostRuntimeStatusContextValue = (
  overrides: Partial<HostRuntimeStatusContextValue> = {},
): HostRuntimeStatusContextValue => {
  const statusByKind: HostRuntimeStatusMap = overrides.statusByKind ?? {
    opencode: createHostRuntimeStatusFixture({ kind: "opencode" }),
    codex: createHostRuntimeStatusFixture({ kind: "codex" }),
    claude: createHostRuntimeStatusFixture({ kind: "claude" }),
  };
  const snapshot = overrides.snapshot ?? {
    hostInstanceId: "host-1",
    runtimes: Object.values(statusByKind).filter((status) => status !== undefined),
    mcpBridge: createHostMcpBridgeStatusFixture(),
  };
  const status: HostRuntimeStatusContextValue = {
    forRunner: () => status,
    snapshot,
    isCurrent: true,
    isLoading: false,
    readError: null,
    streamError: null,
    isRefreshing: false,
    refresh: async () => {},
    runtimeEvents: {
      subscribeEvents: () => () => {},
      getStreamHealth: () => ({ error: null, epoch: 0 }),
    },
    statusByProfileId: toStatusByProfileId(snapshot),
    profilesById: toProfileById(snapshot),
    ...overrides,
    statusByKind,
  };
  return status;
};

/**
 * A workspace activity observer that reports fixed states. The live states belong to the test runner.
 *
 * The state objects are stable per workspace, which `useSyncExternalStore`
 * requires.
 */
export const createWorkspaceActivityObserverStub = (
  states: Readonly<Record<string, WorkspaceActivityState>> = {},
  liveStates: Readonly<Record<string, WorkspaceSessionLiveState>> = {},
): WorkspaceActivityObserver => {
  const liveSnapshot = {
    statesByWorkspaceId: new Map(
      Object.entries(liveStates).map(([workspaceId, live]) => [
        workspaceId,
        new Map([[TEST_RUNNER_ID, live]]),
      ]),
    ),
    sessionRecordsError: null,
  };
  return {
    syncWorkspaces: () => {},
    setSessionRecordsError: () => {},
    subscribe: () => () => {},
    getWorkspaceActivity: (workspaceId) => states[workspaceId] ?? UNKNOWN_WORKSPACE_ACTIVITY,
    getSessionLiveSnapshot: () => liveSnapshot,
    getProjection: () => null,
    dispose: () => {},
  };
};

export const createObservedCheckFixture = <T>(
  overrides: Partial<ObservedCheck<T>> = {},
): ObservedCheck<T> => ({
  data: null,
  error: null,
  failureKind: null,
  observedAt: null,
  ...overrides,
});

export const createWorkspaceRecordFixture = (
  overrides: Partial<WorkspaceRecord> = {},
): WorkspaceRecord => ({
  workspaceId: "workspace-1",
  workspaceName: "OpenDucktor",
  abbreviation: null,
  tileColor: null,
  iconDataUrl: undefined,
  isActive: true,
  checkouts: testWorkspaceRecordCheckouts("/repo"),
  ...overrides,
});

/** A task as the task tools of the MCP server return it. */
export const createPublicTaskSummaryFixture = (
  overrides: Partial<PublicTaskSummaryTask> = {},
): PublicTaskSummaryTask => ({
  id: "task-1",
  title: "Add task search shortcut",
  status: "open",
  priority: 2,
  issueType: "task",
  labels: [],
  createdAt: "2026-09-08T10:00:00.000Z",
  updatedAt: "2026-09-08T10:00:00.000Z",
  workflowArtifacts: {
    spec: { present: false },
    plan: { present: false },
    qaReport: { present: false },
  },
  ...overrides,
});

export const createTasksStateFixture = (
  overrides: Partial<TasksStateContextValue> = {},
): TasksStateContextValue => ({
  tasksAreCurrent: true,
  isForegroundLoadingTasks: false,
  isRefreshingTasksInBackground: false,
  isLoadingTasks: false,
  detectingPullRequestTaskIds: new Set<string>(),
  linkingMergedPullRequestTaskId: null,
  unlinkingPullRequestTaskIds: new Set<string>(),
  pendingMergedPullRequest: null,
  tasks: [],
  refreshTasks: async () => {},
  syncPullRequests: async () => {},
  linkMergedPullRequest: async () => {},
  cancelLinkMergedPullRequest: () => {},
  unlinkPullRequest: async () => {},
  createTask: async () => {},
  updateTask: async () => {},
  setTaskTargetBranch: async () => {},
  deleteTask: async () => {},
  closeTask: async (taskId: string) => createWireTaskCardFixture({ id: taskId, status: "closed" }),
  removeTaskWorktree: async () => {},
  resetTaskImplementation: async (taskId: string) => createWireTaskCardFixture({ id: taskId }),
  resetTask: async (taskId: string) => createWireTaskCardFixture({ id: taskId }),
  ...overrides,
});
