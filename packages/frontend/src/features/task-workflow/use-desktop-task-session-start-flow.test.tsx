import { catalogModel } from "@openducktor/frontend-core/test-support/shared-test-fixtures";
import {
  TEST_RUNNER_ID,
  testLaunchWorkspace,
  sessionIdentityFixture,
  testRunnersList,
} from "@openducktor/frontend-core/test-support/runner-fixture";
import {
  SPEC_PLAN_BUILD_BOARD,
  createTaskWorkflow,
  resolveWorkspaceBoard,
  taskWorkflowDescriptor,
} from "@openducktor/workflows";
import {
  createReviewTaskWorkflow,
  createWorkflowTaskCardFixture,
  reviewTaskDefinition,
  reviewTaskPromptTemplates,
  reviewTaskRoles,
  workflowRoleCatalog,
} from "@openducktor/workflows/test-support";
import { resolveTaskActionDestination } from "@openducktor/frontend-core/tasks/workflow/task-action-destination";
import { afterEach, beforeEach, describe, expect, mock, spyOn, test } from "bun:test";
import {
  DEFAULT_AGENT_RUNTIMES,
  OPENCODE_RUNTIME_DESCRIPTOR,
  type GitTargetBranch,
  type WorkflowLaunchRequest,
} from "@openducktor/contracts";
import type { AgentModelCatalog } from "@openducktor/core";
import { toast } from "sonner";
import { editTaskWorkflow } from "@/test-utils/edited-task-workflow";
import { sonnerFeedback } from "@/lib/sonner-feedback";
import type { HostClient } from "@openducktor/host-client";
import { createTestClientConnection } from "@openducktor/frontend-core/test-support/test-client-connection";
import {
  createRuntimeCatalogFixture,
  createSettingsSnapshotFixture,
  toWireTaskCard,
} from "@/test-utils/shared-test-fixtures";
import {
  createAgentSessionSummaryFixture,
  createTaskCardFixture,
  createRunSessionStartWorkflow,
  createWorkflowAssociationFixture,
  createChecksStateContextValue,
  createHostRuntimeStatusContextValue,
  createTaskStoreCheckFixture,
} from "@/pages/agents/agent-studio-test-utils";
import { useDesktopTaskSessionStartFlow } from "./use-desktop-task-session-start-flow";
import { effectiveRepoConfigFixture } from "@openducktor/frontend-core/test-support/repo-config-fixture";
import { createElement, type PropsWithChildren, type ReactElement } from "react";
import { QueryProvider } from "@/test-utils/query-provider";
import { RuntimeDefinitionsContext } from "@openducktor/frontend-core/app-state/app-state-contexts";
import { ChecksOperationsContext, ChecksStateContext } from "@/state/app-state-contexts";
import { HostRuntimeStatusContext } from "@openducktor/frontend-core/sessions/session-contexts";
import type { ClientConnection } from "@openducktor/frontend-core/connection/client-connection";
import { createHookHarness as createCoreHookHarness } from "@openducktor/frontend-core/test-support/react-hook-harness";

type HookArgs = Parameters<typeof useDesktopTaskSessionStartFlow>[0];

const agentStudioSessionUrl = (
  taskId: string,
  role: string,
  session: { externalSessionId: string },
): string => {
  const search = new URLSearchParams({
    workspace: "workspace-1",
    kind: "task",
    task: taskId,
    session: session.externalSessionId,
    agent: role,
  });
  return `/sessions?${search.toString()}`;
};

const createModalCatalog = (): AgentModelCatalog => ({
  runtime: OPENCODE_RUNTIME_DESCRIPTOR,
  models: [
    catalogModel("openai", "OpenAI", "gpt-5", "GPT-5", {
      variants: ["default", "high"],
      contextWindow: 200_000,
      outputLimit: 8_192,
    }),
  ],
  defaultModelsByProvider: {
    openai: "gpt-5",
  },
  profiles: [
    {
      name: "builder",
      mode: "primary",
      hidden: false,
    },
    {
      name: "qa",
      mode: "primary",
      hidden: false,
    },
    {
      name: "spec",
      mode: "primary",
      hidden: false,
    },
    {
      name: "planner",
      mode: "primary",
      hidden: false,
    },
  ],
});

// Host commands for the connection of the next mounted harness.
let hostClientFakes: Partial<HostClient> = {};

const createHookHarness = (initialProps: HookArgs) => {
  const checksStateContextValue = createChecksStateContextValue();
  // The connection opens at mount, so it gets the host commands that the test set up to then.
  let connection: ClientConnection | null = null;
  const connectHost = (): ClientConnection =>
    (connection ??= createTestClientConnection({
      client: hostClientFakes,
      feedback: sonnerFeedback,
    }));
  const wrapper = ({ children }: PropsWithChildren): ReactElement =>
    createElement(
      ChecksOperationsContext.Provider,
      {
        value: {
          refreshTaskStoreCheckForRepo: async () => createTaskStoreCheckFixture(),
        },
      },
      createElement(
        QueryProvider,
        { connection: connectHost() },
        createElement(
          HostRuntimeStatusContext.Provider,
          {
            value: createHostRuntimeStatusContextValue(),
          },
          createElement(
            ChecksStateContext.Provider,
            { value: checksStateContextValue },
            createElement(
              RuntimeDefinitionsContext.Provider,
              {
                value: {
                  runtimeDefinitions: [OPENCODE_RUNTIME_DESCRIPTOR],
                  availableRuntimeDefinitions: [OPENCODE_RUNTIME_DESCRIPTOR],
                  agentRuntimes: DEFAULT_AGENT_RUNTIMES,
                  isLoadingRuntimeDefinitions: false,
                  runtimeDefinitionsError: null,
                  isLoadingRuntimeSettings: false,
                  runtimeSettingsError: null,
                  hasRuntimeSettingsSnapshot: true,
                  refreshRuntimeSettings: async () => {},
                  refreshRuntimeDefinitions: async () => [OPENCODE_RUNTIME_DESCRIPTOR],
                  loadRepoRuntimeCatalog: async () =>
                    createRuntimeCatalogFixture({ models: createModalCatalog() }),
                  loadRepoRuntimeFileSearch: async () => [],
                },
              },
              children,
            ),
          ),
        ),
      ),
    );

  return createCoreHookHarness(useDesktopTaskSessionStartFlow, initialProps, { wrapper });
};

const BUILDER_MODEL = {
  runtimeKind: "opencode",
  providerId: "openai",
  modelId: "gpt-5",
  variant: "default",
  profileId: "builder",
} as const;

const createRepoConfigFixture = () =>
  effectiveRepoConfigFixture({
    workspaceId: "workspace-1",
    defaultModel: { runtimeKind: "opencode", providerId: "openai", modelId: "gpt-5" },
  });

const workflowHostFakes = (
  task: ReturnType<typeof createWorkflowTaskCardFixture>,
  board: typeof SPEC_PLAN_BUILD_BOARD,
): Partial<HostClient> => ({
  workflowCatalogGet: async () => ({
    hostInstanceId: "workflow-host",
    roles: [...workflowRoleCatalog([task.taskWorkflow])],
    workflows: [taskWorkflowDescriptor(task.taskWorkflow)],
  }),
  workspaceWorkflowGet: async () => ({
    hostInstanceId: "workflow-host",
    board,
    workflows: [task.workflow],
    newTaskWorkflows: [task.workflow],
    newTaskWorkflow: task.workflow,
  }),
});

const createBaseArgs = (): HookArgs => ({
  activeWorkspaceId: "workspace-1",
  workspace: testLaunchWorkspace("/repo"),
  tasks: [
    createTaskCardFixture({
      id: "TASK-1",
      status: "ai_review",
      agentWorkflows: { qa: { required: true, canSkip: false, available: true, completed: false } },
    }),
  ],
  sessions: [
    createAgentSessionSummaryFixture({
      externalSessionId: "builder-session-2",
      sessionAssociation: createWorkflowAssociationFixture("build", "TASK-1"),
      runtimeKind: "opencode",
      workingDirectory: "/repo/worktrees/builder-session-2",

      selectedModel: BUILDER_MODEL,
      startedAt: "2026-03-20T12:00:00.000Z",
    }),
    createAgentSessionSummaryFixture({
      externalSessionId: "builder-session-1",
      sessionAssociation: createWorkflowAssociationFixture("build", "TASK-1"),
      runtimeKind: "opencode",
      workingDirectory: "/repo/worktrees/builder-session-1",

      selectedModel: BUILDER_MODEL,
      startedAt: "2026-03-19T12:00:00.000Z",
    }),
  ],
  navigate: mock(() => {}),
  closeTaskDetails: mock(() => {}),
  runSessionStartWorkflow: createRunSessionStartWorkflow(),
});

describe("useDesktopTaskSessionStartFlow", () => {
  let repoConfig = createRepoConfigFixture();
  beforeEach(() => {
    repoConfig = createRepoConfigFixture();
    hostClientFakes = {
      taskWorktreeRecoveryRequired: async () => false,
      workspaceGetRepoConfig: async () => repoConfig,
      gitGetBranches: async () => [
        { name: "main", isCurrent: true, isRemote: false },
        { name: "origin/main", isCurrent: false, isRemote: true },
        { name: "origin/release/2026.04", isCurrent: false, isRemote: true },
      ],
      workspaceGetSettingsSnapshot: async () => createSettingsSnapshotFixture(),
      taskApplyEvent: async () =>
        toWireTaskCard(createTaskCardFixture({ id: "TASK-1", status: "in_progress" })),
      tasksList: async () => [
        toWireTaskCard(createTaskCardFixture({ id: "TASK-1", status: "in_progress" })),
      ],
      tasksListAll: async () => [
        toWireTaskCard(createTaskCardFixture({ id: "TASK-1", status: "in_progress" })),
      ],
    };
  });

  afterEach(() => {
    hostClientFakes = {};
  });

  test("blocks builder start when the persisted task target branch is invalid", async () => {
    const toastError = mock(() => "toast-id");
    const toastErrorSpy = spyOn(toast, "error").mockImplementation(toastError);

    const harness = createHookHarness({
      ...createBaseArgs(),
      tasks: [
        createTaskCardFixture({
          id: "TASK-1",
          status: "ready_for_dev",
          targetBranchError:
            "Invalid openducktor.targetBranch metadata: missing field `branch`. Fix the saved task metadata or choose a valid target branch again.",
        }),
      ],
    });

    try {
      await harness.mount();
      await harness.run(async (state) => {
        state.onLaunch("TASK-1", "build_implementation_start");
        await Promise.resolve();
      });

      expect(harness.getLatest().sessionStartModal).toBeNull();
      expect(toastError).toHaveBeenCalledWith("Could not start session", {
        description:
          "Invalid openducktor.targetBranch metadata: missing field `branch`. Fix the saved task metadata or choose a valid target branch again.",
      });
    } finally {
      toastErrorSpy.mockRestore();
      await harness.unmount();
    }
  });

  test.each([
    ["restores the only task branch", { kind: "local", branch: "odt/task", remote: null }],
    ["asks before a new branch", { kind: "target", branch: "main", remote: "origin" }],
  ] as const)("a QA start %s, then starts the session", async (_, source) => {
    const calls: string[] = [];
    Object.assign(hostClientFakes, {
      taskWorktreeRecoveryRequired: async () => true,
      taskWorktreeRestoreOptions: async () => [source],
      taskWorktreeRestore: async () => void calls.push("restore"),
    } satisfies Partial<HostClient>);
    const args = createBaseArgs();
    const start = args.runSessionStartWorkflow!;
    args.runSessionStartWorkflow = mock((...input: Parameters<typeof start>) => {
      calls.push("start");
      return start(...input);
    });
    const harness = createHookHarness(args);
    const confirm = () =>
      harness.run(({ sessionStartModal }) => {
        void sessionStartModal!.onConfirm({
          runInBackground: false,
          startMode: "fresh",
          sourceSessionOptionValue: null,
        });
      });
    try {
      await harness.mount();
      await harness.run((state) => {
        state.onLaunch("TASK-1", "qa_review");
      });
      await harness.waitFor(
        ({ sessionStartModal }) =>
          sessionStartModal?.selectedModelSelection != null &&
          !sessionStartModal.checkoutPending &&
          !sessionStartModal.isKickoffPromptLoading,
      );
      await confirm();
      if (source.kind === "target") {
        await harness.waitFor(({ sessionStartModal }) => !!sessionStartModal?.worktreeChoice);
        await harness.run(({ sessionStartModal }) =>
          sessionStartModal!.worktreeChoice!.answer(null),
        );
        await harness.waitFor(({ sessionStartModal }) => sessionStartModal?.isStarting === false);
        expect(calls).toEqual([]);

        await confirm();
        await harness.waitFor(({ sessionStartModal }) => !!sessionStartModal?.worktreeChoice);
        await harness.run(({ sessionStartModal }) =>
          sessionStartModal!.worktreeChoice!.answer(source),
        );
      }
      await harness.waitFor(() => calls.includes("start"));
      expect(calls).toEqual(["restore", "start"]);
    } finally {
      await harness.unmount();
    }
  });

  test("does not block QA start when a task has an invalid build target branch", async () => {
    const toastError = mock(() => "toast-id");
    const toastErrorSpy = spyOn(toast, "error").mockImplementation(toastError);

    const harness = createHookHarness({
      ...createBaseArgs(),
      tasks: [
        createTaskCardFixture({
          id: "TASK-1",
          status: "ai_review",
          agentWorkflows: {
            qa: { required: true, canSkip: false, available: true, completed: false },
          },
          targetBranchError:
            "Invalid openducktor.targetBranch metadata: missing field `branch`. Fix the saved task metadata or choose a valid target branch again.",
        }),
      ],
    });

    try {
      await harness.mount();
      await harness.run(async (state) => {
        state.onLaunch("TASK-1", "qa_review");
        await Promise.resolve();
      });

      expect(harness.getLatest().sessionStartModal?.title).toBe("Start QA session");
      expect(toastError).not.toHaveBeenCalled();
    } finally {
      toastErrorSpy.mockRestore();
      await harness.unmount();
    }
  });

  test("opens the shared session start modal for pull request generation with reuse as the default builder flow", async () => {
    const harness = createHookHarness(createBaseArgs());
    let startPromise: Promise<string | undefined> | undefined;

    await harness.mount();
    await harness.run((state) => {
      startPromise = state.onPullRequestGenerate("TASK-1");
    });

    const modal = harness.getLatest().sessionStartModal;
    expect(modal).not.toBeNull();
    expect(modal?.title).toBe("Start Builder session");
    expect(modal?.availableStartModes).toEqual(["reuse", "fork"]);
    expect(modal?.selectedStartMode).toBe("reuse");
    expect(modal?.selectedSourceSessionValue).toBe(modal?.existingSessionOptions[0]?.value);
    const latestBuilderDescription = `${new Date(
      "2026-03-20T12:00:00.000Z",
    ).toLocaleString()} · idle · builder-`;
    const olderBuilderDescription = `${new Date(
      "2026-03-19T12:00:00.000Z",
    ).toLocaleString()} · idle · builder-`;
    expect(modal?.existingSessionOptions).toEqual([
      expect.objectContaining({
        sourceSession: {
          runnerId: TEST_RUNNER_ID,
          externalSessionId: "builder-session-2",
          runtimeKind: "opencode",
          workingDirectory: "/repo/worktrees/builder-session-2",
        },
        label: "Builder #2",
        description: latestBuilderDescription,
        secondaryLabel: "Latest",
        selectedModel: expect.objectContaining({ profileId: "builder" }),
      }),
      expect.objectContaining({
        sourceSession: {
          runnerId: TEST_RUNNER_ID,
          externalSessionId: "builder-session-1",
          runtimeKind: "opencode",
          workingDirectory: "/repo/worktrees/builder-session-1",
        },
        label: "Builder #1",
        description: olderBuilderDescription,
        selectedModel: expect.objectContaining({ profileId: "builder" }),
      }),
    ]);

    await harness.run((state) => {
      state.sessionStartModal?.onOpenChange(false);
    });
    expect(await startPromise).toBeUndefined();
    expect(harness.getLatest().sessionStartModal).toBeNull();

    await harness.unmount();
  });

  test("pull request generation resolves with the started builder session id using reuse by default", async () => {
    const startAgentSession = mock(async () => sessionIdentityFixture("builder-session-pr"));
    const args = createBaseArgs();
    repoConfig.agentDefaults = { ...repoConfig.agentDefaults, build: BUILDER_MODEL };
    args.runSessionStartWorkflow = createRunSessionStartWorkflow({ startAgentSession });

    const harness = createHookHarness(args);

    await harness.mount();

    let startPromise: Promise<string | undefined> | undefined;
    await harness.run((state) => {
      startPromise = state.onPullRequestGenerate("TASK-1");
    });

    await harness.waitFor(
      (state) =>
        state.sessionStartModal?.workspace != null &&
        !state.sessionStartModal.checkoutPending &&
        !state.sessionStartModal.isKickoffPromptLoading,
      1_000,
    );
    const selectedSourceSessionValue =
      harness.getLatest().sessionStartModal?.selectedSourceSessionValue ?? null;

    await harness.run((state) => {
      state.sessionStartModal?.onSelectRuntimeProfile("builder");
      state.sessionStartModal?.onSelectModelPair({
        runtimeKind: "opencode",
        providerId: "openai",
        modelId: "gpt-5",
      });
    });

    await harness.run(async (state) => {
      await state.sessionStartModal?.onConfirm({
        runInBackground: false,
        startMode: "reuse",
        sourceSessionOptionValue: selectedSourceSessionValue,
      });
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(await startPromise).toBe("builder-session-pr");
    expect(startAgentSession).toHaveBeenCalledWith(
      expect.objectContaining({
        taskId: "TASK-1",
        role: "build",
        startMode: "reuse",
        sourceSession: {
          externalSessionId: "builder-session-2",
          runtimeKind: "opencode",
          workingDirectory: "/repo/worktrees/builder-session-2",
        },
      }),
    );

    await harness.unmount();
  });

  test("pull request generation starts from the selected builder session in fork mode", async () => {
    const startAgentSession = mock(async () => sessionIdentityFixture("builder-session-fork"));
    const args = createBaseArgs();
    args.runSessionStartWorkflow = createRunSessionStartWorkflow({ startAgentSession });
    const harness = createHookHarness(args);

    await harness.mount();

    let startPromise: Promise<string | undefined> | undefined;
    await harness.run((state) => {
      startPromise = state.onPullRequestGenerate("TASK-1");
    });
    await harness.waitFor(
      (state) =>
        state.sessionStartModal?.workspace != null &&
        !state.sessionStartModal.checkoutPending &&
        !state.sessionStartModal.isKickoffPromptLoading,
    );

    await harness.run((state) => {
      state.sessionStartModal?.onSelectStartMode("fork");
    });
    await harness.waitFor((state) => state.sessionStartModal?.selectedStartMode === "fork", 1_000);

    const modal = harness.getLatest().sessionStartModal;
    const selectedSourceSessionValue = modal?.selectedSourceSessionValue ?? null;
    await harness.run(async (state) => {
      await state.sessionStartModal?.onConfirm({
        runInBackground: false,
        startMode: "fork",
        sourceSessionOptionValue: selectedSourceSessionValue,
      });
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(await startPromise).toBe("builder-session-fork");
    expect(startAgentSession).toHaveBeenCalledWith(
      expect.objectContaining({
        taskId: "TASK-1",
        role: "build",
        startMode: "fork",
        sourceSession: {
          externalSessionId: "builder-session-2",
          runtimeKind: "opencode",
          workingDirectory: "/repo/worktrees/builder-session-2",
        },
      }),
    );

    await harness.unmount();
  });

  test("a background build uses the selected runner and branch and leaves task details open", async () => {
    const runners = testRunnersList();
    const runnerId = crypto.randomUUID();
    runners.runners.push({
      ...runners.runners[0]!,
      runnerId,
      kind: "remote",
      displayName: "Studio",
      instanceId: "studio",
    });
    hostClientFakes.runnersList = async () => runners;
    const workspace = testLaunchWorkspace("/repo");
    workspace.checkouts.push({ ...workspace.checkouts[0]!, runnerId });
    repoConfig.checkouts.push({ runnerId, checkout: { repoPath: "/repo" } });
    const args = createBaseArgs();
    args.workspace = workspace;
    args.sessions = [];
    args.tasks = [createTaskCardFixture({ id: "TASK-1", status: "ready_for_dev", runnerId: null })];
    const launches: {
      taskId: string;
      runnerId: string | undefined;
      targetBranch: GitTargetBranch | undefined;
    }[] = [];
    args.runSessionStartWorkflow = async ({ request, decision }) => {
      launches.push({
        taskId: request.taskId,
        runnerId: decision.runnerId,
        targetBranch: decision.targetBranch,
      });
      return { ...sessionIdentityFixture("builder"), runnerId, postStartActionError: null };
    };
    const harness = createHookHarness(args);
    try {
      await harness.mount();
      await harness.run((state) => state.onLaunch("TASK-1", "build_implementation_start"));
      await harness.waitFor(
        ({ sessionStartModal }) =>
          sessionStartModal?.runnerChoice?.options.some((row) => row.runnerId === runnerId) ===
          true,
      );
      await harness.run(({ sessionStartModal }) =>
        sessionStartModal!.runnerChoice!.select(runnerId),
      );
      await harness.waitFor(
        ({ sessionStartModal }) =>
          sessionStartModal?.runnerChoice?.runnerId === runnerId &&
          sessionStartModal.selectedModelSelection != null &&
          !sessionStartModal.checkoutPending &&
          !sessionStartModal.isKickoffPromptLoading,
      );
      await harness.run(({ sessionStartModal }) =>
        sessionStartModal!.onConfirm({
          runInBackground: true,
          startMode: "fresh",
          sourceSessionOptionValue: null,
          targetBranch: "refs/remotes/origin/release/2026.04",
        }),
      );

      expect(launches).toEqual([
        {
          taskId: "TASK-1",
          runnerId,
          targetBranch: { remote: "origin", branch: "release/2026.04" },
        },
      ]);
      expect(harness.getLatest().sessionStartModal).toBeNull();
      expect(args.navigate).not.toHaveBeenCalled();
      expect(args.closeTaskDetails).not.toHaveBeenCalled();
    } finally {
      await harness.unmount();
    }
  });

  test("closes the task details before a task view opens in their place", async () => {
    const calls: string[] = [];
    const args = createBaseArgs();
    args.navigate = mock(() => {
      calls.push("navigate");
    });
    args.closeTaskDetails = mock((taskId: string) => {
      calls.push(`close ${taskId}`);
    });
    const harness = createHookHarness(args);

    await harness.mount();
    await harness.run((state) => {
      state.onOpenSession("TASK-1", "build", {
        session: sessionIdentityFixture("builder-session-1"),
      });
    });

    expect(calls).toEqual(["close TASK-1", "navigate"]);
    await harness.unmount();
  });

  test("pull request generation rejects when no builder session is available to fork or reuse", async () => {
    const args = createBaseArgs();
    args.sessions = [];

    const harness = createHookHarness(args);

    await harness.mount();

    let startPromise: Promise<string | undefined> | undefined;
    await harness.run((state) => {
      startPromise = state.onPullRequestGenerate("TASK-1");
      void startPromise.catch(() => undefined);
    });

    await expect(startPromise).rejects.toThrow(
      'No session that can create the pull request is available to fork or reuse for task "TASK-1".',
    );
    expect(harness.getLatest().sessionStartModal).toBeNull();

    await harness.unmount();
  });

  test("reuse confirm starts directly from the source session when the reused session has no saved model", async () => {
    const startSessionDeferred = Promise.withResolvers<ReturnType<typeof sessionIdentityFixture>>();
    const startAgentSession = mock(() => startSessionDeferred.promise);
    const baseArgs = createBaseArgs();
    const harness = createHookHarness({
      ...baseArgs,
      tasks: [createTaskCardFixture({ id: "TASK-1", status: "human_review" })],
      sessions: baseArgs.sessions.map((session) => ({ ...session, selectedModel: null })),
      runSessionStartWorkflow: createRunSessionStartWorkflow({ startAgentSession }),
    });

    const checkWorktree = mock(async () => false);
    hostClientFakes.taskWorktreeRecoveryRequired = checkWorktree;

    try {
      await harness.mount();

      let startPromise: Promise<string | undefined> | undefined;
      await harness.run((state) => {
        startPromise = state.onPullRequestGenerate("TASK-1");
      });

      await harness.waitFor(
        (state) =>
          state.sessionStartModal?.workspace != null &&
          !state.sessionStartModal.checkoutPending &&
          state.sessionStartModal.isKickoffPromptLoading === false,
      );
      const modal = harness.getLatest().sessionStartModal;
      expect(modal).not.toBeNull();
      expect(modal?.selectedStartMode).toBe("reuse");
      expect(modal?.selectedModelSelection).toBeNull();
      const selectedSourceSessionValue = modal?.selectedSourceSessionValue ?? null;
      await harness.run(async () => {
        modal?.onConfirm({
          runInBackground: false,
          startMode: "reuse",
          sourceSessionOptionValue: selectedSourceSessionValue,
        });
        await Promise.resolve();
        await Promise.resolve();
      });

      await harness.waitFor(() => startAgentSession.mock.calls.length > 0);
      expect(checkWorktree).toHaveBeenCalledTimes(1);
      expect(checkWorktree).toHaveBeenCalledWith({
        workspaceId: "workspace-1",
        taskId: "TASK-1",
        sessionDirectory: "/repo/worktrees/builder-session-2",
      });
      expect(startAgentSession).toHaveBeenCalledWith(
        expect.objectContaining({
          taskId: "TASK-1",
          role: "build",
          startMode: "reuse",
          sourceSession: {
            externalSessionId: "builder-session-2",
            runtimeKind: "opencode",
            workingDirectory: "/repo/worktrees/builder-session-2",
          },
        }),
      );

      await harness.run(() => {
        startSessionDeferred.resolve(sessionIdentityFixture("session-new"));
      });
      await expect(startPromise).resolves.toBe("session-new");
    } finally {
      await harness.unmount();
    }
  });

  test.each([{ denied: false }, { denied: true }])(
    "applies a feedback event without a following session %j",
    async ({ denied }) => {
      const toastErrorMock = spyOn(toast, "error").mockImplementation(() => "feedback-error");
      const definition = reviewTaskDefinition();
      const workflow = createTaskWorkflow(definition, reviewTaskPromptTemplates, reviewTaskRoles);
      const board = resolveWorkspaceBoard([{ workflow, latest: true }]);
      const task = createWorkflowTaskCardFixture(workflow, board, {
        runnerId: null,
        id: "TASK-1",
        status: "approval",
      });
      const committed = createWorkflowTaskCardFixture(workflow, board, {
        runnerId: null,
        id: task.id,
        status: "writing",
      });
      const mutation = Promise.withResolvers<ReturnType<typeof toWireTaskCard>>();
      const taskApplyEvent = mock(() => mutation.promise);
      const tasksList = mock(async () => [toWireTaskCard(committed)]);
      hostClientFakes = {
        ...hostClientFakes,
        taskApplyEvent,
        tasksList,
        ...workflowHostFakes(task, board),
      };
      const runSessionStartWorkflow = mock(createRunSessionStartWorkflow());
      const harness = createHookHarness({
        ...createBaseArgs(),
        tasks: [task],
        sessions: [],
        runSessionStartWorkflow,
      });
      try {
        await harness.mount();
        // A feedback event without a continuation has no launch, so the form applies it alone.
        await harness.run((flow) => flow.onHumanFeedback(task.id, "request-rewrite"));
        expect(harness.getLatest().humanReviewFeedbackModal?.open).toBe(true);
        await harness.run((flow) =>
          flow.humanReviewFeedbackModal?.onMessageChange("  Rewrite the introduction.  "),
        );
        let submitted: Promise<void> | undefined;
        await harness.run((flow) => {
          submitted = flow.humanReviewFeedbackModal?.onConfirm();
        });
        expect(harness.getLatest().humanReviewFeedbackModal?.isSubmitting).toBe(true);
        expect(harness.getLatest().sessionStartModal).toBeNull();
        expect(taskApplyEvent).toHaveBeenCalledWith(
          { workspaceId: "workspace-1" },
          task.id,
          "request-rewrite",
        );
        await harness.run(async () => {
          if (denied) mutation.reject(new Error("The host denied this review."));
          else mutation.resolve(toWireTaskCard(committed));
          await submitted;
        });
        if (denied) {
          expect(harness.getLatest().humanReviewFeedbackModal?.message).toBe(
            "  Rewrite the introduction.  ",
          );
          expect(harness.getLatest().humanReviewFeedbackModal?.isSubmitting).toBe(false);
          expect(tasksList).not.toHaveBeenCalled();
          expect(toastErrorMock).toHaveBeenCalledWith("Could not send feedback", {
            description: "The host denied this review.",
          });
        } else {
          expect(harness.getLatest().humanReviewFeedbackModal).toBeNull();
          // The task stream updates the views, so the command reads no task list.
          expect(tasksList).not.toHaveBeenCalled();
        }
        expect(taskApplyEvent).toHaveBeenCalledTimes(1);
        expect(runSessionStartWorkflow).not.toHaveBeenCalled();
        expect(harness.getLatest().sessionStartModal).toBeNull();
      } finally {
        mutation.resolve(toWireTaskCard(committed));
        await harness.unmount();
        toastErrorMock.mockRestore();
      }
    },
  );

  test("a custom feedback event opens the form and commits its event with the session start", async () => {
    const workflow = createReviewTaskWorkflow();
    const board = resolveWorkspaceBoard([{ workflow, latest: true }]);
    const task = createWorkflowTaskCardFixture(workflow, board, {
      runnerId: null,
      id: "TASK-1",
      status: "approval",
    });
    const taskApplyEvent = mock(async () => toWireTaskCard(task));
    hostClientFakes = {
      ...hostClientFakes,
      taskApplyEvent,
      tasksList: async () => [toWireTaskCard(task)],
      tasksListAll: async () => [toWireTaskCard(task)],
      ...workflowHostFakes(task, board),
    };
    let submitted: WorkflowLaunchRequest | undefined;
    const args = createBaseArgs();
    args.tasks = [task];
    args.sessions = [];
    repoConfig.agentDefaults = {
      ...repoConfig.agentDefaults,
      writer: BUILDER_MODEL,
    };
    args.runSessionStartWorkflow = createRunSessionStartWorkflow({
      onRequest: (request) => {
        submitted = request;
      },
    });
    const harness = createHookHarness(args);
    try {
      await harness.mount();
      await harness.run((flow) => runFlowAction(flow, task, "request_rewrite"));
      expect(harness.getLatest().humanReviewFeedbackModal?.open).toBe(true);
      expect(harness.getLatest().humanReviewFeedbackModal?.roleLabel).toBe("Writer");
      await harness.run((flow) =>
        flow.humanReviewFeedbackModal?.onMessageChange("Rewrite the introduction."),
      );
      await harness.run((flow) => {
        void flow.humanReviewFeedbackModal?.onConfirm();
      });
      await harness.waitFor(
        (state) =>
          state.sessionStartModal?.selectedModelSelection != null &&
          !state.sessionStartModal.checkoutPending &&
          state.sessionStartModal.isKickoffPromptLoading === false,
      );
      await harness.run(async (state) => {
        await state.sessionStartModal?.onConfirm({
          runInBackground: false,
          startMode: "fresh",
          sourceSessionOptionValue: null,
        });
        await Promise.resolve();
        await Promise.resolve();
      });
      expect(submitted?.policy).toMatchObject({ actionId: "write_feedback" });
      expect(submitted?.beforeStartAction).toEqual({
        eventId: "request-rewrite",
      });
      // The host commits the event with the launch, so the client sends no separate event.
      expect(taskApplyEvent).not.toHaveBeenCalled();
    } finally {
      await harness.unmount();
    }
  });

  test("selects the Request Changes launch of the committed state and commits nothing when its start is canceled", async () => {
    const workflow = editTaskWorkflow(createBaseArgs().tasks[0]!.taskWorkflow, (definition) => {
      const action = definition.actions.find(({ id }) => id === "human_request_changes")!;
      if (action.kind !== "event") throw new Error("Expected event");
      action.launchActionIds = ["qa_review", "build_after_human_request_changes"];
      for (const step of definition.steps) {
        if (step.kind !== "agent") continue;
        for (const launch of step.launchActions) {
          if (launch.id === "qa_review") launch.selectWhen = { stateIn: ["human_review"] };
          if (launch.id === "build_after_human_request_changes")
            launch.selectWhen = { stateIn: ["in_progress"] };
        }
      }
    });
    const action = workflow.action("human_request_changes");
    const task = createWorkflowTaskCardFixture(workflow, SPEC_PLAN_BUILD_BOARD, {
      runnerId: null,
      id: "TASK-1",
      status: "human_review",
      availableActions: [action.id],
    });
    const committed = createWorkflowTaskCardFixture(workflow, SPEC_PLAN_BUILD_BOARD, {
      runnerId: null,
      id: task.id,
      status: "in_progress",
    });
    const requestChanges = mock(async () => toWireTaskCard(committed));
    hostClientFakes = {
      ...hostClientFakes,
      taskApplyEvent: requestChanges,
      tasksList: async () => [toWireTaskCard(committed)],
      tasksListAll: async () => [toWireTaskCard(committed)],
      ...workflowHostFakes(task, SPEC_PLAN_BUILD_BOARD),
    };
    const start = mock(createRunSessionStartWorkflow());
    const harness = createHookHarness({
      ...createBaseArgs(),
      tasks: [task],
      runSessionStartWorkflow: start,
    });
    try {
      await harness.mount();
      await harness.run((flow) => runFlowAction(flow, task, action.id));
      await harness.run((flow) =>
        flow.humanReviewFeedbackModal?.onMessageChange("Revise the draft"),
      );
      await harness.run((flow) => {
        void flow.humanReviewFeedbackModal?.onConfirm();
      });
      await harness.waitFor((flow) => flow.sessionStartModal !== null);
      expect(harness.getLatest().sessionStartModal?.title).toBe("Start Builder session");
      await harness.run((flow) => flow.sessionStartModal?.onOpenChange(false));
      await harness.waitFor((flow) => flow.humanReviewFeedbackModal?.isSubmitting === false);
      // The host commits Request Changes with the launch, so a canceled start changes nothing.
      expect(requestChanges).not.toHaveBeenCalled();
      expect(start).not.toHaveBeenCalled();
      expect(harness.getLatest().humanReviewFeedbackModal?.message).toBe("Revise the draft");
    } finally {
      await harness.unmount();
    }
  });

  test("human review feedback opens the shared start modal with reuse selected by default when builder sessions exist", async () => {
    const startAgentSession = mock(async () => sessionIdentityFixture("session-new"));
    const sendAgentMessage = mock(async () => null);
    const harness = createHookHarness({
      ...createBaseArgs(),
      runSessionStartWorkflow: createRunSessionStartWorkflow({
        startAgentSession,
        sendAgentMessage,
      }),
    });

    await harness.mount();
    await harness.run((state) => {
      state.onHumanFeedback("TASK-1", "human-request-changes", {
        workflow: createBaseArgs().tasks[0]!.workflow,
        launchActionIds: ["build_after_human_request_changes"],
      });
    });

    const feedbackModal = harness.getLatest().humanReviewFeedbackModal;
    expect(feedbackModal).not.toBeNull();
    expect(feedbackModal?.message).toBe("");

    await harness.run(async () => {
      feedbackModal?.onMessageChange("Use the latest builder session for these changes.");
    });

    await harness.run(() => {
      void harness.getLatest().humanReviewFeedbackModal?.onConfirm();
    });

    await harness.waitFor((state) => state.sessionStartModal !== null);
    const sessionStartModal = harness.getLatest().sessionStartModal;
    expect(sessionStartModal).not.toBeNull();
    expect(sessionStartModal?.open).toBe(true);
    expect(sessionStartModal?.selectedStartMode).toBe("reuse");
    expect(sessionStartModal?.selectedSourceSessionValue).toBe(
      sessionStartModal?.existingSessionOptions[0]?.value,
    );
    expect(sessionStartModal?.availableStartModes).toEqual(["fresh", "reuse"]);
    expect(sessionStartModal?.existingSessionOptions).toEqual([
      expect.objectContaining({
        sourceSession: expect.objectContaining({ externalSessionId: "builder-session-2" }),
      }),
      expect.objectContaining({
        sourceSession: expect.objectContaining({ externalSessionId: "builder-session-1" }),
      }),
    ]);
    expect(startAgentSession).not.toHaveBeenCalled();
    expect(sendAgentMessage).not.toHaveBeenCalled();

    await harness.unmount();
  });

  test("human review feedback opens the shared start modal in fresh mode when no builder session exists", async () => {
    const harness = createHookHarness({ ...createBaseArgs(), sessions: [] });

    await harness.mount();
    await harness.run((state) => {
      state.onHumanFeedback("TASK-1", "human-request-changes", {
        workflow: createBaseArgs().tasks[0]!.workflow,
        launchActionIds: ["build_after_human_request_changes"],
      });
    });

    expect(harness.getLatest().humanReviewFeedbackModal?.open).toBe(true);

    await harness.run(async (state) => {
      state.humanReviewFeedbackModal?.onMessageChange(
        "Use a fresh builder session for these changes.",
      );
    });

    await harness.run((state) => {
      void state.humanReviewFeedbackModal?.onConfirm();
    });

    await harness.waitFor((state) => state.sessionStartModal !== null);
    const sessionStartModal = harness.getLatest().sessionStartModal;
    expect(sessionStartModal).not.toBeNull();
    expect(sessionStartModal?.open).toBe(true);
    expect(sessionStartModal?.selectedStartMode).toBe("fresh");
    expect(sessionStartModal?.existingSessionOptions).toEqual([]);

    await harness.unmount();
  });

  test("onOpenSession uses explicit session identity when provided", async () => {
    const args = createBaseArgs();
    const harness = createHookHarness(args);

    await harness.mount();
    await harness.run((state) => {
      state.onOpenSession("TASK-1", "build", {
        session: sessionIdentityFixture("builder-session-1"),
      });
    });

    expect(args.navigate).toHaveBeenCalledWith(
      agentStudioSessionUrl("TASK-1", "build", sessionIdentityFixture("builder-session-1")),
      {
        state: {
          notificationTarget: {
            type: "agent_session",
            workspaceId: "workspace-1",
            taskId: "TASK-1",
            session: sessionIdentityFixture("builder-session-1"),
          },
        },
      },
    );

    await harness.unmount();
  });

  test("onOpenSession uses explicit session identity even when it is not currently loaded", async () => {
    const args = createBaseArgs();
    const startAgentSession = mock(async () => sessionIdentityFixture("unwanted-replacement"));
    args.runSessionStartWorkflow = createRunSessionStartWorkflow({ startAgentSession });
    const target = {
      ...sessionIdentityFixture("builder-session-2"),
      runtimeKind: "codex" as const,
      workingDirectory: "/repo/archived-build",
    };
    const harness = createHookHarness(args);

    await harness.mount();
    await harness.run((state) => {
      state.onOpenSession("TASK-1", "build", {
        session: target,
      });
    });

    expect(args.navigate).toHaveBeenCalledWith(agentStudioSessionUrl("TASK-1", "build", target), {
      state: {
        notificationTarget: {
          type: "agent_session",
          workspaceId: "workspace-1",
          taskId: "TASK-1",
          session: target,
        },
      },
    });
    expect(startAgentSession).not.toHaveBeenCalled();
    expect(harness.getLatest().sessionStartModal).toBeNull();

    await harness.unmount();
  });

  test("reports a navigation failure of an explicit session open and opens no other session", async () => {
    const args = createBaseArgs();
    args.navigate = mock(() => {
      throw new Error("The destination is unavailable.");
    });
    const toastErrorSpy = spyOn(toast, "error").mockImplementation(() => "toast-id");
    const harness = createHookHarness(args);
    try {
      await harness.mount();
      await harness.run((state) =>
        state.onOpenSession("TASK-1", "build", {
          session: sessionIdentityFixture("builder-session-archived"),
        }),
      );
      expect(toastErrorSpy).toHaveBeenCalledWith("Could not open session", {
        description: "The destination is unavailable.",
      });
      expect(args.navigate).toHaveBeenCalledTimes(1);
      expect(harness.getLatest().sessionStartModal).toBeNull();
    } finally {
      await harness.unmount();
      toastErrorSpy.mockRestore();
    }
  });

  test("onOpenSession uses latest role session when explicit id is absent", async () => {
    const args = createBaseArgs();
    const harness = createHookHarness(args);

    await harness.mount();
    await harness.run((state) => {
      state.onOpenSession("TASK-1", "build");
    });

    expect(args.navigate).toHaveBeenCalledWith(
      agentStudioSessionUrl("TASK-1", "build", sessionIdentityFixture("builder-session-2")),
    );

    await harness.unmount();
  });

  test("onOpenSession follows the updated session render snapshot", async () => {
    const args = createBaseArgs();
    args.sessions = [
      createAgentSessionSummaryFixture({
        externalSessionId: "builder-session-before-refresh",
        sessionAssociation: createWorkflowAssociationFixture("build", "TASK-1"),
        runtimeKind: "opencode",
        workingDirectory: "/repo/worktrees/builder-session-before-refresh",

        startedAt: "2026-03-19T12:00:00.000Z",
      }),
    ];
    const nextSession = createAgentSessionSummaryFixture({
      externalSessionId: "builder-session-after-refresh",
      sessionAssociation: createWorkflowAssociationFixture("build", "TASK-1"),
      runtimeKind: "opencode",
      workingDirectory: "/repo/worktrees/builder-session-after-refresh",

      startedAt: "2026-03-20T12:00:00.000Z",
    });
    const harness = createHookHarness(args);

    await harness.mount();
    await harness.update({
      ...args,
      sessions: [nextSession],
    });
    await harness.run((state) => {
      state.onOpenSession("TASK-1", "build");
    });

    expect(args.navigate).toHaveBeenCalledWith(
      agentStudioSessionUrl("TASK-1", "build", nextSession),
    );

    await harness.unmount();
  });

  test("onOpenSession prefers waiting-input session before latest-by-time fallback", async () => {
    const args = createBaseArgs();
    args.sessions = [
      createAgentSessionSummaryFixture({
        externalSessionId: "builder-session-new-running",
        sessionAssociation: createWorkflowAssociationFixture("build", "TASK-1"),
        runtimeKind: "opencode",
        workingDirectory: "/repo/worktrees/builder-session-new-running",

        status: "running",
        pendingApprovals: [],
        pendingQuestions: [],
        startedAt: "2026-03-20T12:00:00.000Z",
      }),
      createAgentSessionSummaryFixture({
        externalSessionId: "builder-session-old-waiting",
        sessionAssociation: createWorkflowAssociationFixture("build", "TASK-1"),
        runtimeKind: "opencode",
        workingDirectory: "/repo/worktrees/builder-session-old-waiting",

        status: "idle",
        pendingApprovals: [],
        pendingQuestions: [
          {
            requestId: "question-1",
            questions: [
              {
                header: "Question",
                question: "Need input",
                options: [{ label: "Continue", description: "Continue build" }],
              },
            ],
          },
        ],
        startedAt: "2026-03-19T12:00:00.000Z",
      }),
    ];
    const harness = createHookHarness(args);

    await harness.mount();
    await harness.run((state) => {
      state.onOpenSession("TASK-1", "build");
    });

    const waitingSession = args.sessions[1];
    if (!waitingSession) {
      throw new Error("Expected waiting-input fixture session");
    }
    expect(args.navigate).toHaveBeenCalledWith(
      agentStudioSessionUrl("TASK-1", "build", waitingSession),
    );

    await harness.unmount();
  });
});

/** Runs a workflow action through the flow handlers that the shared dispatcher calls. */
function runFlowAction(
  flow: Pick<ReturnType<typeof useDesktopTaskSessionStartFlow>, "onLaunch" | "onHumanFeedback">,
  task: Parameters<typeof resolveTaskActionDestination>[0],
  action: string,
): void {
  const destination = resolveTaskActionDestination(task, action);
  if (destination.kind === "launch") flow.onLaunch(task.id, destination.launchActionId);
  else if (destination.kind === "feedback")
    flow.onHumanFeedback(task.id, destination.eventId, destination.continuation);
  else throw new Error(`Action "${action}" does not start a session flow.`);
}
