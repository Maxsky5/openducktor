import type { AgentStudioQueryUpdate } from "./query-sync/agent-studio-navigation";
import { useSessionStartWorkflowRunner } from "@openducktor/frontend-core/sessions/start/use-session-start-workflow-runner";
import {
  createAgentStudioStartupTestHost,
  type AgentStudioWorkflowFixture,
} from "./agent-studio-startup-test-host";
import { describe, expect, mock, test } from "bun:test";
import type { RepoRuntimeRef } from "@openducktor/contracts";
import {
  CLAUDE_RUNTIME_DESCRIPTOR,
  DEFAULT_AGENT_RUNTIMES,
  OPENCODE_RUNTIME_DESCRIPTOR,
} from "@openducktor/contracts";
import type { AgentModelCatalog, AgentRuntimeCatalog } from "@openducktor/core";
import { createElement, type PropsWithChildren, type ReactElement, useMemo } from "react";
import { type SessionStartWorkflowResult } from "@openducktor/frontend-core/sessions/start/session-start-workflow";
import { QueryProvider } from "@/test-utils/query-provider";
import { toAgentSessionSummary } from "@openducktor/frontend-core/sessions/agent-sessions-store";
import { RuntimeDefinitionsContext } from "@openducktor/frontend-core/app-state/app-state-contexts";
import { ChecksOperationsContext, ChecksStateContext } from "@/state/app-state-contexts";
import { HostRuntimeStatusContext } from "@openducktor/frontend-core/sessions/session-contexts";
import { withMockedToast } from "@/test-utils/mock-toast";
import { createHookHarness as createCoreHookHarness } from "@openducktor/frontend-core/test-support/react-hook-harness";
import {
  type AgentSessionFixtureOverrides,
  createRuntimeCatalogFixture,
} from "@/test-utils/shared-test-fixtures";
import {
  createAgentSessionFixture,
  createChecksStateContextValue,
  createHostRuntimeStatusContextValue,
  createTaskCardFixture,
  createTaskStoreCheckFixture,
} from "./agent-studio-test-utils";
import { useAgentStudioSessionStartFlow as useSessionStartFlow } from "./session-start/use-agent-studio-session-start-flow";
import {
  TEST_RUNNER_ID,
  testWorkspaceCheckout,
  testWorkspaceRecordCheckout,
} from "@openducktor/frontend-core/test-support/runner-fixture";

type ProductionHookArgs = Parameters<typeof useSessionStartFlow>[0];
type HookArgs = Omit<ProductionHookArgs, "runSessionStartWorkflow"> & {
  workflow: AgentStudioWorkflowFixture;
};

const createTask = (overrides = {}) => createTaskCardFixture(overrides);

const createPromptTask = createTask;

const createSession = (overrides: AgentSessionFixtureOverrides = {}) =>
  createAgentSessionFixture(overrides);
const summarizeSessions = (sessions: ReturnType<typeof createSession>[]) =>
  sessions.map(toAgentSessionSummary);

const sessionIdentity = (externalSessionId: string) => ({
  runnerId: TEST_RUNNER_ID,
  externalSessionId,
  runtimeKind: "opencode" as const,
  workingDirectory: `/repo/worktrees/${externalSessionId}`,
});

const createWorkflowFixture = (
  overrides: Partial<AgentStudioWorkflowFixture> = {},
): AgentStudioWorkflowFixture => ({
  workspaceId: "workspace-1",
  startAgentSession: async () => sessionIdentity("session-new"),
  sendAgentMessage: async () => null,
  ...overrides,
});

const createModalCatalog = (): AgentModelCatalog => ({
  runtime: OPENCODE_RUNTIME_DESCRIPTOR,
  models: [
    {
      id: "openai/gpt-5",
      providerId: "openai",
      providerName: "OpenAI",
      modelId: "gpt-5",
      modelName: "GPT-5",
      variants: ["default", "high"],
      contextWindow: 200_000,
      outputLimit: 8_192,
    },
    {
      id: "anthropic/claude-sonnet-4",
      providerId: "anthropic",
      providerName: "Anthropic",
      modelId: "claude-sonnet-4",
      modelName: "Claude Sonnet 4",
      variants: ["thinking"],
      contextWindow: 200_000,
      outputLimit: 8_192,
    },
  ],
  defaultModelsByProvider: {
    openai: "gpt-5",
    anthropic: "claude-sonnet-4",
  },
  profiles: [
    {
      name: "planner",
      mode: "primary",
      hidden: false,
    },
    {
      name: "spec",
      mode: "primary",
      hidden: false,
    },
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
  ],
});

const createClaudeModalCatalog = (): AgentModelCatalog => ({
  runtime: CLAUDE_RUNTIME_DESCRIPTOR,
  models: [
    {
      id: "default",
      providerId: "claude",
      providerName: "Claude",
      modelId: "default",
      modelName: "Default (recommended)",
      variants: ["low", "medium", "high"],
      contextWindow: 200_000,
      outputLimit: 8_192,
    },
  ],
  defaultModelsByProvider: {
    claude: "default",
  },
  profiles: [],
});

const createModalCatalogForRuntime = (runtimeRef: RepoRuntimeRef): AgentRuntimeCatalog =>
  createRuntimeCatalogFixture({
    models: runtimeRef.runtimeKind === "claude" ? createClaudeModalCatalog() : createModalCatalog(),
  });

const createInternalModalHookHarness = (
  initialProps: HookArgs,
  holdPreparedPublication = false,
) => {
  let currentWorkflow = initialProps.workflow;
  const startupHost = createAgentStudioStartupTestHost(
    () => currentWorkflow,
    holdPreparedPublication,
  );
  const { connection } = startupHost;
  const checksStateContextValue = createChecksStateContextValue();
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
        { connection },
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
                  runtimeDefinitions: [OPENCODE_RUNTIME_DESCRIPTOR, CLAUDE_RUNTIME_DESCRIPTOR],
                  availableRuntimeDefinitions: [
                    OPENCODE_RUNTIME_DESCRIPTOR,
                    CLAUDE_RUNTIME_DESCRIPTOR,
                  ],
                  agentRuntimes: DEFAULT_AGENT_RUNTIMES,
                  isLoadingRuntimeDefinitions: false,
                  runtimeDefinitionsError: null,
                  isLoadingRuntimeSettings: false,
                  runtimeSettingsError: null,
                  hasRuntimeSettingsSnapshot: true,
                  refreshRuntimeSettings: async () => {},
                  refreshRuntimeDefinitions: async () => [
                    OPENCODE_RUNTIME_DESCRIPTOR,
                    CLAUDE_RUNTIME_DESCRIPTOR,
                  ],
                  loadRepoRuntimeCatalog: async (runtimeRef) =>
                    createModalCatalogForRuntime(runtimeRef),
                  loadRepoRuntimeFileSearch: async () => [],
                },
              },
              createElement(startupHost.Providers, null, children),
            ),
          ),
        ),
      ),
    );

  const harness = createCoreHookHarness(
    (props: HookArgs) => {
      currentWorkflow = props.workflow;
      const { workspaceId, workspaceCheckout } = props;
      const workspace = useMemo(
        () =>
          workspaceId
            ? {
                workspaceId,
                workspaceName: "Workspace",
                checkout: workspaceCheckout
                  ? {
                      ...testWorkspaceRecordCheckout(workspaceCheckout.repoPath),
                      runnerId: workspaceCheckout.runnerId,
                    }
                  : null,
              }
            : null,
        [workspaceCheckout, workspaceId],
      );
      const runSessionStartWorkflow = useSessionStartWorkflowRunner({
        workspace,
        notifications: props.workflow.notifications,
      });
      return useSessionStartFlow({ ...props, runSessionStartWorkflow });
    },
    initialProps,
    { wrapper },
  );
  return {
    ...harness,
    connection,
    publishPrepared: startupHost.publishPrepared,
    unmount: async () => {
      await harness.unmount();
      await startupHost.dispose();
    },
  };
};

const createHookHarness = createInternalModalHookHarness;

const MODEL_SELECTION = {
  runtimeKind: "opencode" as const,
  providerId: "openai",
  modelId: "gpt-5",
  variant: "default",
  profileId: "spec",
};

const REPO_SETTINGS = {
  worktreeBasePath: "",
  branchPrefix: "codex/",
  defaultModel: {
    runtimeKind: "opencode",
    providerId: "openai",
    modelId: "gpt-5",
    variant: "",
    profileId: "",
  },
  defaultTargetBranch: { remote: "origin", branch: "main" },
  beforeWorktreeRemovalHooks: [],
  actions: { items: [], defaultActionId: null },
  worktreeCopyPaths: [],
  agentDefaults: {
    spec: null,
    planner: null,
    build: null,
    qa: null,
  },
} satisfies HookArgs["repoSettings"];

const createBaseArgs = (): HookArgs => ({
  workspaceId: "workspace-1",
  workspaceCheckout: testWorkspaceCheckout(),
  favoriteState: {
    favorites: [],
    isLoading: false,
    readError: null,
    isMutationPending: false,
    mutationError: null,
    canMutate: false,
    toggleFavorite: () => {},
    retryRead: () => {},
    retryMutation: () => {},
  },
  taskId: "task-1",
  role: "spec",
  launchActionId: "spec_initial",
  selectedSessionIdentity: null,
  loadedSession: null,
  sessionsForTask: [],
  selectedTask: createTask(),
  canStartRole: () => true,
  isSessionWorking: false,
  selectionForNewSession: {
    ...MODEL_SELECTION,
  },
  repoSettings: REPO_SETTINGS,
  workflow: createWorkflowFixture(),
  scheduleQueryUpdate: () => {},
});

const waitForSessionStartModal = async (
  harness: ReturnType<typeof createHookHarness>,
): Promise<NonNullable<ReturnType<typeof harness.getLatest>["sessionStartModal"]>> => {
  await harness.waitFor(
    (state) =>
      state.sessionStartModal !== null &&
      state.sessionStartModal.isSelectionCatalogLoading === false &&
      state.sessionStartModal.isKickoffPromptLoading === false,
  );
  const modal = harness.getLatest().sessionStartModal;
  expect(modal).not.toBeNull();
  if (!modal) {
    throw new Error("Expected session start modal to be available.");
  }
  return modal;
};

const confirmSessionStartModal = async ({
  harness,
  profileId,
  modelId,
  variant,
  startMode = "fresh",
  sourceExternalSessionId = null,
}: {
  harness: ReturnType<typeof createHookHarness>;
  profileId: string;
  modelId: string;
  variant: string;
  startMode?: "fresh" | "reuse" | "fork";
  sourceExternalSessionId?: string | null;
}): Promise<void> => {
  await waitForSessionStartModal(harness);

  if (startMode !== "reuse") {
    await harness.run((state) => {
      state.sessionStartModal?.onSelectRuntimeProfile(profileId);
    });
    await harness.run((state) => {
      const [providerId, selectedModelId] = modelId.split("/");
      state.sessionStartModal?.onSelectModelPair({
        runtimeKind: state.sessionStartModal.selectedRuntimeKind ?? "opencode",
        providerId: providerId ?? "",
        modelId: selectedModelId ?? "",
      });
    });
    await harness.run((state) => {
      state.sessionStartModal?.onSelectVariant(variant);
    });
  }

  if (startMode !== "fresh" && sourceExternalSessionId) {
    await harness.run((state) => {
      state.sessionStartModal?.onSelectSourceSessionValue(sourceExternalSessionId);
    });
  }

  await harness.waitFor((state) => {
    const modal = state.sessionStartModal;
    if (!modal) {
      return false;
    }
    if (startMode === "reuse") {
      if (!sourceExternalSessionId) {
        return true;
      }
      const selectedOption = modal.existingSessionOptions.find(
        (option) => option.value === modal.selectedSourceSessionValue,
      );
      return selectedOption?.sourceSession.externalSessionId === sourceExternalSessionId;
    }

    const selection = modal.selectedModelSelection;
    return (
      selection?.profileId === profileId &&
      selection.modelId === modelId.split("/")[1] &&
      (selection.variant ?? "") === variant
    );
  });

  await harness.run(async (state) => {
    const modal = state.sessionStartModal;
    state.sessionStartModal?.onConfirm({
      runInBackground: false,
      startMode,
      sourceSessionOptionValue:
        startMode === "fresh" ? null : (modal?.selectedSourceSessionValue ?? null),
    });
  });
};

describe("useAgentStudioSessionStartFlow", () => {
  test("keeps foreground progress until the prepared session reaches the live source", async () => {
    const scheduleQueryUpdate = mock(() => {});
    const startAgentSession = mock(async () => sessionIdentity("session-new"));
    const harness = createHookHarness(
      {
        ...createBaseArgs(),
        workflow: createWorkflowFixture({ startAgentSession }),
        scheduleQueryUpdate,
      },
      true,
    );
    await harness.mount();
    let startPromise: Promise<SessionStartWorkflowResult | undefined> | undefined;
    await harness.run((state) => {
      startPromise = state.startSessionRequest({
        taskId: "task-1",
        role: "spec",
        launchActionId: "spec_initial",
        postStartAction: "none",
      });
    });
    await confirmSessionStartModal({
      harness,
      profileId: "spec",
      modelId: "openai/gpt-5",
      variant: "default",
    });
    await harness.waitFor(
      () =>
        harness.connection.startupAttempts.getSnapshot()[0]?.operations[0]?.phase === "completed",
    );
    expect(harness.getLatest().sessionStartModal?.phase?.kind).toBe("progress");
    expect(scheduleQueryUpdate).not.toHaveBeenCalled();
    await harness.run(async () => {
      harness.publishPrepared();
      await startPromise;
    });
    expect(scheduleQueryUpdate).toHaveBeenCalledWith({
      task: "task-1",
      session: "session-new",
      agent: "spec",
    });
    expect(startAgentSession).toHaveBeenCalledTimes(1);
    await harness.unmount();
  });

  test("startSessionRequest starts a fresh session even when another session is active", async () => {
    const updateCalls: AgentStudioQueryUpdate[] = [];
    const loadedSession = createSession({
      sessionAssociation: {
        kind: "workflow",
        workspaceId: "workspace-1",
        taskId: "task-1",
        role: "spec",
      },
      externalSessionId: "session-active",
    });

    const harness = createHookHarness({
      ...createBaseArgs(),
      loadedSession,
      scheduleQueryUpdate: (updates) => {
        updateCalls.push(updates);
      },
    });

    await harness.mount();
    let startPromise: Promise<SessionStartWorkflowResult | undefined> | undefined;
    await harness.run(async (state) => {
      startPromise = state.startSessionRequest({
        taskId: "task-1",
        role: "spec",
        launchActionId: "spec_initial",
        postStartAction: "none",
      });
    });
    await confirmSessionStartModal({
      harness,
      profileId: "spec",
      modelId: "openai/gpt-5",
      variant: "default",
    });
    await harness.run(async () => {
      const session = await startPromise;
      expect(session?.externalSessionId).toBe("session-new");
    });

    expect(updateCalls).toContainEqual({
      task: "task-1",
      session: "session-new",
      agent: "spec",
    });

    await harness.unmount();
  });

  test("keeps starting state while fresh creation replaces a loaded selection", async () => {
    const startDeferred = Promise.withResolvers<ReturnType<typeof sessionIdentity>>();
    const startAgentSession = mock(() => startDeferred.promise);
    const loadedSession = createSession({
      sessionAssociation: {
        kind: "workflow",
        workspaceId: "workspace-1",
        taskId: "task-1",
        role: "spec",
      },
      externalSessionId: "session-active",
    });

    const harness = createHookHarness({
      ...createBaseArgs(),
      selectedSessionIdentity: sessionIdentity("session-active"),
      loadedSession,
      workflow: createWorkflowFixture({
        startAgentSession,
      }),
    });

    await harness.mount();

    let startPromise: Promise<SessionStartWorkflowResult | undefined> | undefined;
    await harness.run((state) => {
      startPromise = state.startSessionRequest({
        taskId: "task-1",
        role: "spec",
        launchActionId: "spec_initial",
        postStartAction: "none",
      });
    });
    await confirmSessionStartModal({
      harness,
      profileId: "spec",
      modelId: "openai/gpt-5",
      variant: "default",
    });

    await harness.waitFor((state) => state.isStarting);
    expect(harness.getLatest().isStarting).toBe(true);

    await harness.run(async () => {
      startDeferred.resolve(sessionIdentity("session-new"));
      await startPromise;
    });
    await harness.waitFor((state) => !state.isStarting);

    await harness.unmount();
  });

  test("startSessionRequest uses the internal modal flow when no external request hook is provided", async () => {
    const startAgentSession = mock(async () => sessionIdentity("session-new"));
    const updateCalls: AgentStudioQueryUpdate[] = [];
    const harness = createInternalModalHookHarness({
      ...createBaseArgs(),
      role: "planner",
      selectionForNewSession: null,
      workflow: createWorkflowFixture({
        startAgentSession,
      }),
      scheduleQueryUpdate: (updates) => {
        updateCalls.push(updates);
      },
    });

    await harness.mount();

    let startPromise: Promise<SessionStartWorkflowResult | undefined> | undefined;
    await harness.run((state) => {
      startPromise = state.startSessionRequest({
        taskId: "task-1",
        role: "planner",
        launchActionId: "planner_initial",
        postStartAction: "none",
      });
    });
    expect(harness.getLatest().isStarting).toBe(false);
    await confirmSessionStartModal({
      harness,
      profileId: "planner",
      modelId: "openai/gpt-5",
      variant: "default",
    });

    await harness.run(async () => {
      await startPromise;
    });

    expect(startAgentSession).toHaveBeenCalledWith({
      taskId: "task-1",
      role: "planner",
      selectedModel: {
        runtimeKind: "opencode",
        providerId: "openai",
        modelId: "gpt-5",
        variant: "default",
        profileId: "planner",
      },
      startMode: "fresh",
    });
    expect(updateCalls).toContainEqual({
      task: "task-1",
      session: "session-new",
      agent: "planner",
    });
    expect(harness.getLatest().isStarting).toBe(false);

    await harness.unmount();
  });

  test("confirming a kickoff sends one message and selects the new session", async () => {
    const startAgentSession = mock<AgentStudioWorkflowFixture["startAgentSession"]>(async () =>
      sessionIdentity("session-new"),
    );
    const sendAgentMessage = mock(async () => null);
    const scheduleQueryUpdate = mock((_updates: AgentStudioQueryUpdate) => {});
    const harness = createInternalModalHookHarness({
      ...createBaseArgs(),
      role: "planner",
      launchActionId: "planner_initial",
      selectionForNewSession: null,
      workflow: createWorkflowFixture({
        startAgentSession,
        sendAgentMessage,
      }),
      scheduleQueryUpdate,
    });

    await harness.mount();
    try {
      await harness.run((state) => {
        void state.startLaunchKickoff();
      });
      await withMockedToast(async ({ toastErrorMock }) => {
        await confirmSessionStartModal({
          harness,
          profileId: "planner",
          modelId: "openai/gpt-5",
          variant: "default",
        });
        await harness.waitFor(() => scheduleQueryUpdate.mock.calls.length > 0);

        expect(startAgentSession.mock.calls).toEqual([
          [
            {
              taskId: "task-1",
              role: "planner",
              selectedModel: { ...MODEL_SELECTION, profileId: "planner" },
              startMode: "fresh",
            },
          ],
        ]);
        expect(sendAgentMessage).toHaveBeenCalledTimes(1);
        expect(sendAgentMessage).toHaveBeenCalledWith(sessionIdentity("session-new"), [
          { kind: "text", text: expect.any(String) },
        ]);
        expect(scheduleQueryUpdate.mock.calls).toEqual([
          [{ task: "task-1", session: "session-new", agent: "planner" }],
        ]);
        expect(toastErrorMock).not.toHaveBeenCalled();
      });
    } finally {
      await harness.unmount();
    }
  });

  test("a failed kickoff keeps the saved session and offers a retry without navigating", async () => {
    const startAgentSession = mock(async () => sessionIdentity("session-new"));
    const sendAgentMessage = mock(async () => {
      throw new Error("kickoff failed");
    });
    const scheduleQueryUpdate = mock((_updates: AgentStudioQueryUpdate) => {});
    const harness = createInternalModalHookHarness({
      ...createBaseArgs(),
      repoSettings: null,
      scheduleQueryUpdate,
      workflow: createWorkflowFixture({
        startAgentSession,
        sendAgentMessage,
        notifications: {
          publishSessionStarted: () => {},
          publishSessionError: async () => false,
          markInAppFeedbackHandled: () => {},
          reportFailure: () => {},
        },
      }),
    });

    await harness.mount();
    try {
      await harness.run((state) => {
        void state.startLaunchKickoff();
      });
      await harness.waitFor((state) => {
        const modal = state.sessionStartModal;
        return modal !== null && !modal.isKickoffPromptLoading && modal.kickoffPromptError === null;
      });
      await withMockedToast(async ({ toastErrorMock }) => {
        await confirmSessionStartModal({
          harness,
          profileId: "spec",
          modelId: "openai/gpt-5",
          variant: "default",
        });
        const attempts = harness.connection.startupAttempts;
        await harness.waitFor(() =>
          attempts.getSnapshot().some(({ status }) => status.phase === "failed"),
        );

        expect(startAgentSession).toHaveBeenCalledTimes(1);
        expect(sendAgentMessage).toHaveBeenCalledTimes(1);
        expect(scheduleQueryUpdate).not.toHaveBeenCalled();
        expect(attempts.getSnapshot()).toMatchObject([
          {
            status: { phase: "failed", confirmation: "current" },
            ownership: {
              state: "saved",
              target: { kind: "task", record: { externalSessionId: "session-new" } },
            },
            error: expect.stringContaining("kickoff failed"),
            recoveryActions: [{ kind: "retry_message" }],
          },
        ]);
        expect(toastErrorMock).not.toHaveBeenCalled();
      });
    } finally {
      await harness.unmount();
    }
  });

  test("handleCreateSession uses the internal modal flow when no external request hook is provided", async () => {
    const startAgentSession = mock(async () => sessionIdentity("session-plan"));
    const updateCalls: AgentStudioQueryUpdate[] = [];
    const harness = createInternalModalHookHarness({
      ...createBaseArgs(),
      role: "spec",
      loadedSession: createSession({
        externalSessionId: "session-spec",
        sessionAssociation: {
          kind: "workflow",
          workspaceId: "workspace-1",
          taskId: "task-1",
          role: "spec",
        },
      }),
      selectedTask: createPromptTask({
        agentWorkflows: {
          spec: {
            required: true,
            canSkip: false,
            available: true,
            completed: true,
          },
          planner: {
            required: true,
            canSkip: false,
            available: true,
            completed: false,
          },
          build: {
            required: true,
            canSkip: false,
            available: true,
            completed: false,
          },
          qa: {
            required: true,
            canSkip: false,
            available: false,
            completed: false,
          },
        },
      }),
      selectionForNewSession: null,
      workflow: createWorkflowFixture({
        startAgentSession,
      }),
      scheduleQueryUpdate: (updates) => {
        updateCalls.push(updates);
      },
    });

    await harness.mount();
    await harness.run((state) => {
      state.handleCreateSession({
        id: "planner:planner_initial:fresh",
        launchActionId: "planner_initial",
        role: "planner",
        label: "Planner · Start Planner",
        description: "Create a new planner session from scratch",
      });
    });
    await confirmSessionStartModal({
      harness,
      profileId: "planner",
      modelId: "openai/gpt-5",
      variant: "default",
    });

    await harness.waitFor(() => updateCalls.length > 0);
    expect(startAgentSession).toHaveBeenCalledWith({
      taskId: "task-1",
      role: "planner",
      selectedModel: {
        runtimeKind: "opencode",
        providerId: "openai",
        modelId: "gpt-5",
        variant: "default",
        profileId: "planner",
      },
      startMode: "fresh",
    });
    expect(updateCalls).toContainEqual({
      task: "task-1",
      session: "session-plan",
      agent: "planner",
    });

    await harness.unmount();
  });

  test.each([
    {
      name: "role defaults across runtimes",
      currentSelection: MODEL_SELECTION,
      selectedSessionIdentity: sessionIdentity("session-spec"),
      plannerSelection: {
        runtimeKind: "claude" as const,
        providerId: "claude",
        modelId: "default",
        variant: "high",
      },
    },
    {
      name: "role defaults when only the current session runtime is known",
      currentSelection: null,
      selectedSessionIdentity: {
        ...sessionIdentity("session-spec"),
        runtimeKind: "claude" as const,
      },
      plannerSelection: {
        runtimeKind: "opencode" as const,
        providerId: "openai",
        modelId: "gpt-5",
        variant: "high",
        profileId: "planner",
      },
    },
    {
      name: "model, effort, and profile defaults within one runtime",
      currentSelection: MODEL_SELECTION,
      selectedSessionIdentity: sessionIdentity("session-spec"),
      plannerSelection: {
        runtimeKind: "opencode" as const,
        providerId: "anthropic",
        modelId: "claude-sonnet-4",
        variant: "thinking",
        profileId: "planner",
      },
    },
  ])(
    "handleQuickAction selects $name",
    async ({ currentSelection, selectedSessionIdentity, plannerSelection }) => {
      const harness = createInternalModalHookHarness({
        ...createBaseArgs(),
        selectionForNewSession: currentSelection,
        selectedSessionIdentity,
        repoSettings: {
          ...REPO_SETTINGS,
          agentDefaults: {
            ...REPO_SETTINGS.agentDefaults,
            planner: { profileId: "", ...plannerSelection },
          },
        },
      });

      await harness.mount();
      try {
        await harness.run((state) => {
          state.handleQuickAction({
            kind: "session_start",
            id: "quick:planner_initial",
            role: "planner",
            launchActionId: "planner_initial",
            label: "Start Planner",
            description: "Start the next workflow step.",
            postStartAction: "kickoff",
            disabled: false,
          });
        });

        const modal = await waitForSessionStartModal(harness);
        expect(modal.selectedRuntimeKind).toBe(plannerSelection.runtimeKind);
        expect(modal.selectedModelSelection).toEqual(plannerSelection);
      } finally {
        await harness.unmount();
      }
    },
  );

  test("handleCreateSession uses the repository Default Model for another role", async () => {
    const currentSelection = {
      runtimeKind: "opencode" as const,
      providerId: "anthropic",
      modelId: "claude-sonnet-4",
      variant: "thinking",
      profileId: "spec",
    };
    const harness = createInternalModalHookHarness({
      ...createBaseArgs(),
      role: "spec",
      loadedSession: createSession({
        externalSessionId: "session-spec",
        sessionAssociation: {
          kind: "workflow",
          workspaceId: "workspace-1",
          taskId: "task-1",
          role: "spec",
        },
      }),
      selectedTask: createPromptTask({
        agentWorkflows: {
          spec: {
            required: true,
            canSkip: false,
            available: true,
            completed: true,
          },
          planner: {
            required: true,
            canSkip: false,
            available: true,
            completed: false,
          },
          build: {
            required: true,
            canSkip: false,
            available: true,
            completed: false,
          },
          qa: {
            required: true,
            canSkip: false,
            available: false,
            completed: false,
          },
        },
      }),
      selectionForNewSession: currentSelection,
    });

    await harness.mount();
    await harness.run((state) => {
      state.handleCreateSession({
        id: "planner:planner_initial:fresh",
        launchActionId: "planner_initial",
        role: "planner",
        label: "Planner · Start Planner",
        description: "Create a new planner session from scratch",
      });
    });

    const modal = await waitForSessionStartModal(harness);
    expect(modal.selectedRuntimeKind).toBe("opencode");
    expect(modal.selectedModelSelection).toEqual({
      runtimeKind: "opencode",
      providerId: "openai",
      modelId: "gpt-5",
      variant: "default",
    });

    await harness.unmount();
  });

  test("handleCreateSession uses the repository default runtime for another role", async () => {
    const harness = createInternalModalHookHarness({
      ...createBaseArgs(),
      role: "planner",
      selectedSessionIdentity: {
        runnerId: TEST_RUNNER_ID,
        externalSessionId: "session-plan",
        runtimeKind: "claude",
        workingDirectory: "/repo/worktrees/session-plan",
      },
      loadedSession: createSession({
        externalSessionId: "session-plan",
        sessionAssociation: {
          kind: "workflow",
          workspaceId: "workspace-1",
          taskId: "task-1",
          role: "planner",
        },
        runtimeKind: "claude",
        selectedModel: null,
      }),
      selectedTask: createPromptTask({
        agentWorkflows: {
          spec: {
            required: true,
            canSkip: false,
            available: true,
            completed: true,
          },
          planner: {
            required: true,
            canSkip: false,
            available: true,
            completed: true,
          },
          build: {
            required: true,
            canSkip: false,
            available: true,
            completed: false,
          },
          qa: {
            required: true,
            canSkip: false,
            available: false,
            completed: false,
          },
        },
      }),
      selectionForNewSession: null,
    });

    await harness.mount();
    await harness.run((state) => {
      state.handleCreateSession({
        id: "build:build_implementation_start:fresh",
        launchActionId: "build_implementation_start",
        role: "build",
        label: "Builder · Start Implementation",
        description: "Create a new builder session from scratch",
      });
    });

    const modal = await waitForSessionStartModal(harness);
    expect(modal.selectedRuntimeKind).toBe("opencode");
    expect(modal.selectedModelSelection).toEqual({
      runtimeKind: "opencode",
      providerId: "openai",
      modelId: "gpt-5",
      variant: "default",
    });

    await harness.unmount();
  });

  test("handleCreateSession does not start a second session while the selected session is working before hydration", async () => {
    const startAgentSession = mock(async () => sessionIdentity("session-new"));
    const harness = createHookHarness({
      ...createBaseArgs(),
      selectedSessionIdentity: sessionIdentity("session-selected"),
      loadedSession: null,
      isSessionWorking: true,
      workflow: createWorkflowFixture({
        startAgentSession,
      }),
    });

    await harness.mount();
    await harness.run((state) => {
      state.handleCreateSession({
        id: "planner:planner_initial:fresh",
        launchActionId: "planner_initial",
        role: "planner",
        label: "Planner · Start Planner",
        description: "Create a new planner session from scratch",
      });
    });

    expect(startAgentSession).not.toHaveBeenCalled();
    expect(harness.getLatest().sessionStartModal).toBeNull();

    await harness.unmount();
  });

  test("handleCreateSession keeps the previous query when fresh start fails", async () => {
    const startAgentSession = mock(async () => {
      throw new Error("start failed");
    });
    const sendAgentMessage = mock(async () => null);
    const updateCalls: AgentStudioQueryUpdate[] = [];

    const harness = createHookHarness({
      ...createBaseArgs(),
      loadedSession: createSession({
        sessionAssociation: {
          kind: "workflow",
          workspaceId: "workspace-1",
          taskId: "task-1",
          role: "spec",
        },
        externalSessionId: "session-spec",
      }),
      workflow: createWorkflowFixture({
        startAgentSession,
        sendAgentMessage,
      }),
      scheduleQueryUpdate: (updates) => {
        updateCalls.push(updates);
      },
    });

    await harness.mount();
    await harness.run((state) => {
      state.handleCreateSession({
        id: "planner:planner_initial:fresh",
        launchActionId: "planner_initial",
        role: "planner",
        label: "Planner · Start Planner",
        description: "Create a new planner session from scratch",
      });
    });
    await withMockedToast(async ({ toastErrorMock }) => {
      await confirmSessionStartModal({
        harness,
        profileId: "planner",
        modelId: "openai/gpt-5",
        variant: "default",
      });

      await harness.waitFor(() =>
        harness.connection.startupAttempts
          .getSnapshot()
          .some((attempt) => attempt.status.phase === "failed"),
      );
      expect(startAgentSession).toHaveBeenCalledTimes(1);
      await harness.waitFor((state) => state.isStarting === false);

      expect(updateCalls).toEqual([]);
      expect(sendAgentMessage).not.toHaveBeenCalled();
      expect(toastErrorMock).not.toHaveBeenCalled();
      expect(harness.connection.startupAttempts.getSnapshot()).toMatchObject([
        {
          status: { phase: "failed", confirmation: "current" },
          ownership: { state: "not_saved" },
          error: expect.stringContaining("start failed"),
        },
      ]);
    });

    await harness.unmount();
  });

  test("keeps starting state while fresh session creation switches to the draft role", async () => {
    const startDeferred = Promise.withResolvers<ReturnType<typeof sessionIdentity>>();
    const startAgentSession = mock(() => startDeferred.promise);
    const sendAgentMessage = mock(async () => null);

    const harness = createHookHarness({
      ...createBaseArgs(),
      workflow: createWorkflowFixture({
        startAgentSession,
        sendAgentMessage,
      }),
    });

    await harness.mount();

    await harness.run((state) => {
      state.handleCreateSession({
        id: "planner:planner_initial:fresh",
        launchActionId: "planner_initial",
        role: "planner",
        label: "Planner · New Session",
        description: "Create a fresh planner session",
      });
    });
    await confirmSessionStartModal({
      harness,
      profileId: "planner",
      modelId: "openai/gpt-5",
      variant: "default",
    });

    await harness.update({
      ...createBaseArgs(),
      role: "planner",
      workflow: createWorkflowFixture({
        startAgentSession,
        sendAgentMessage,
      }),
      loadedSession: null,
    });

    await harness.waitFor((state) => state.isStarting);
    expect(harness.getLatest().isStarting).toBe(true);

    await harness.run(async () => {
      startDeferred.resolve(sessionIdentity("session-planner"));
      await Promise.resolve();
      await Promise.resolve();
    });
    await harness.waitFor((state) => !state.isStarting);
    await harness.unmount();
  });

  test("handleCreateSession for qa rejection starts a fresh builder session in the existing worktree", async () => {
    const startAgentSession = mock(async () => sessionIdentity("session-build-rework"));
    const sendAgentMessage = mock(async () => null);
    const updateCalls: AgentStudioQueryUpdate[] = [];

    const harness = createHookHarness({
      ...createBaseArgs(),
      role: "qa",
      loadedSession: createSession({
        sessionAssociation: {
          kind: "workflow",
          workspaceId: "workspace-1",
          taskId: "task-1",
          role: "qa",
        },
        externalSessionId: "session-qa",
      }),
      selectedTask: createTask({
        status: "in_progress",
        artifactSummary: {
          spec: { present: false, updatedAt: undefined },
          plan: { present: false, updatedAt: undefined },
          qaReport: { present: true, updatedAt: "2026-02-22T10:00:00.000Z", verdict: "rejected" },
        },
        agentWorkflows: {
          spec: {
            required: true,
            canSkip: false,
            available: true,
            completed: true,
          },
          planner: {
            required: true,
            canSkip: false,
            available: true,
            completed: true,
          },
          build: {
            required: true,
            canSkip: false,
            available: true,
            completed: false,
          },
          qa: {
            required: true,
            canSkip: false,
            available: false,
            completed: false,
          },
        },
      }),
      workflow: createWorkflowFixture({
        startAgentSession,
        sendAgentMessage,
      }),
      scheduleQueryUpdate: (updates) => {
        updateCalls.push(updates);
      },
    });

    await harness.mount();
    await harness.waitFor((state) => state !== null);
    await harness.run(async (state) => {
      state.handleCreateSession({
        id: "build:build_after_qa_rejected:fresh",
        launchActionId: "build_after_qa_rejected",
        role: "build",
        label: "Builder · Fix QA Rejection",
        description: "Create a new builder session in the existing worktree",
      });
      await Promise.resolve();
      await Promise.resolve();
    });
    await confirmSessionStartModal({
      harness,
      profileId: "builder",
      modelId: "openai/gpt-5",
      variant: "default",
    });
    await harness.waitFor(() => updateCalls.length > 0);
    expect(startAgentSession).toHaveBeenCalledWith({
      taskId: "task-1",
      role: "build",
      selectedModel: {
        ...MODEL_SELECTION,
        profileId: "builder",
      },
      startMode: "fresh" as const,
    });
    expect(updateCalls).toContainEqual({
      task: "task-1",
      session: "session-build-rework",
      agent: "build",
    });

    await harness.unmount();
  });

  test("handleCreateSession can reuse an existing builder session without changing its model", async () => {
    const startAgentSession = mock(
      async (input: { startMode: string; sourceSession?: { externalSessionId: string } }) =>
        sessionIdentity(
          input.startMode === "reuse"
            ? (input.sourceSession?.externalSessionId ?? "session-existing")
            : "session-new",
        ),
    );
    const sendAgentMessage = mock(async () => null);
    const updateCalls: AgentStudioQueryUpdate[] = [];
    const existingSession = createSession({
      externalSessionId: "session-existing",
      sessionAssociation: {
        kind: "workflow",
        workspaceId: "workspace-1",
        taskId: "task-1",
        role: "build",
      },

      startedAt: "2026-02-22T12:00:00.000Z",
      workingDirectory: "/repo/worktrees/session-existing",
    });

    const harness = createHookHarness({
      ...createBaseArgs(),
      role: "qa",
      loadedSession: createSession({
        sessionAssociation: {
          kind: "workflow",
          workspaceId: "workspace-1",
          taskId: "task-1",
          role: "qa",
        },
        externalSessionId: "session-qa",
      }),
      selectedTask: createTask({
        status: "in_progress",
        artifactSummary: {
          spec: { present: false, updatedAt: undefined },
          plan: { present: false, updatedAt: undefined },
          qaReport: { present: true, updatedAt: "2026-02-22T10:00:00.000Z", verdict: "rejected" },
        },
      }),
      sessionsForTask: summarizeSessions([existingSession]),
      workflow: createWorkflowFixture({
        startAgentSession,
        sendAgentMessage,
      }),
      scheduleQueryUpdate: (updates) => {
        updateCalls.push(updates);
      },
    });

    await harness.mount();
    await harness.run((state) => {
      state.handleCreateSession({
        id: "build:build_after_qa_rejected:reuse",
        launchActionId: "build_after_qa_rejected",
        role: "build",
        label: "Builder · Continue",
        description: "Reuse latest builder session",
      });
    });
    await confirmSessionStartModal({
      harness,
      profileId: "builder",
      modelId: "openai/gpt-5",
      variant: "default",
      startMode: "reuse",
      sourceExternalSessionId: "session-existing",
    });

    await harness.waitFor(() => updateCalls.length > 0);
    expect(startAgentSession).toHaveBeenCalledWith(
      expect.objectContaining({
        taskId: "task-1",
        role: "build",
        startMode: "reuse",
        sourceSession: {
          externalSessionId: "session-existing",
          runtimeKind: "opencode",
          workingDirectory: "/repo/worktrees/session-existing",
        },
      }),
    );
    expect(startAgentSession).not.toHaveBeenCalledWith(
      expect.objectContaining({
        selectedModel: expect.anything(),
      }),
    );
    expect(updateCalls).toContainEqual({
      task: "task-1",
      session: "session-existing",
      agent: "build",
    });
    await harness.waitFor(() => sendAgentMessage.mock.calls.length > 0);
    expect(sendAgentMessage).toHaveBeenCalledWith(sessionIdentity("session-existing"), [
      { kind: "text", text: expect.any(String) },
    ]);

    await harness.unmount();
  });

  test("handleCreateSession keeps the previous query when reuse start fails", async () => {
    const startAgentSession = mock(async () => {
      throw new Error("start failed");
    });
    const updateCalls: AgentStudioQueryUpdate[] = [];

    const harness = createHookHarness({
      ...createBaseArgs(),
      role: "qa",
      loadedSession: createSession({
        sessionAssociation: {
          kind: "workflow",
          workspaceId: "workspace-1",
          taskId: "task-1",
          role: "qa",
        },
        externalSessionId: "session-qa",
      }),
      selectedTask: createTask({
        status: "in_progress",
        artifactSummary: {
          spec: { present: false, updatedAt: undefined },
          plan: { present: false, updatedAt: undefined },
          qaReport: { present: true, updatedAt: "2026-02-22T10:00:00.000Z", verdict: "rejected" },
        },
      }),
      sessionsForTask: summarizeSessions([
        createSession({
          externalSessionId: "session-existing",
          sessionAssociation: {
            kind: "workflow",
            workspaceId: "workspace-1",
            taskId: "task-1",
            role: "build",
          },

          startedAt: "2026-02-22T12:00:00.000Z",
          workingDirectory: "/repo/worktrees/session-existing",
        }),
      ]),
      workflow: createWorkflowFixture({
        startAgentSession,
      }),
      scheduleQueryUpdate: (updates) => {
        updateCalls.push(updates);
      },
    });

    await harness.mount();
    await harness.run((state) => {
      state.handleCreateSession({
        id: "build:build_after_qa_rejected:reuse",
        launchActionId: "build_after_qa_rejected",
        role: "build",
        label: "Builder · Continue",
        description: "Reuse latest builder session",
      });
    });
    await withMockedToast(async ({ toastErrorMock }) => {
      await confirmSessionStartModal({
        harness,
        profileId: "builder",
        modelId: "openai/gpt-5",
        variant: "default",
        startMode: "reuse",
        sourceExternalSessionId: "session-existing",
      });

      await harness.waitFor(() =>
        harness.connection.startupAttempts
          .getSnapshot()
          .some((attempt) => attempt.status.phase === "failed"),
      );
      expect(updateCalls).toEqual([]);
      expect(toastErrorMock).not.toHaveBeenCalled();
    });

    await harness.unmount();
  });

  test("handleCreateSession for human changes opens the feedback modal before model selection", async () => {
    const startAgentSession = mock(
      async (input: { startMode: string; sourceSession?: { externalSessionId: string } }) =>
        sessionIdentity(
          input.startMode === "reuse"
            ? (input.sourceSession?.externalSessionId ?? "session-build-latest")
            : "session-build-human",
        ),
    );
    const harness = createHookHarness({
      ...createBaseArgs(),
      role: "spec",
      workflow: createWorkflowFixture({
        startAgentSession,
      }),
      selectedTask: createTask({ status: "human_review" }),
      sessionsForTask: summarizeSessions([
        createSession({
          externalSessionId: "session-build-latest",
          sessionAssociation: {
            kind: "workflow",
            workspaceId: "workspace-1",
            taskId: "task-1",
            role: "build",
          },
          startedAt: "2026-02-22T12:00:00.000Z",
        }),
      ]),
    });

    await harness.mount();
    await harness.waitFor((state) => state !== null);
    await harness.run(async (state) => {
      state.handleCreateSession({
        id: "build:build_after_human_request_changes:fresh",
        launchActionId: "build_after_human_request_changes",
        role: "build",
        label: "Builder · Apply Human Changes",
        description: "Create a new builder session after human review",
      });
      await Promise.resolve();
      await Promise.resolve();
    });

    await harness.waitFor((state) => state.humanReviewFeedbackModal !== null);

    expect(harness.getLatest().humanReviewFeedbackModal?.open).toBe(true);
    expect(startAgentSession).not.toHaveBeenCalled();

    await harness.unmount();
  });

  test("handleCreateSession for human changes waits for parent start policy before opening feedback", async () => {
    const startAgentSession = mock(async () => sessionIdentity("session-build-human"));

    const harness = createHookHarness({
      ...createBaseArgs(),
      canStartRole: () => false,
      workflow: createWorkflowFixture({
        startAgentSession,
      }),
      selectedTask: createTask({ status: "human_review" }),
      sessionsForTask: summarizeSessions([
        createSession({
          externalSessionId: "session-build-existing",
          sessionAssociation: {
            kind: "workflow",
            workspaceId: "workspace-1",
            taskId: "task-1",
            role: "build",
          },
          startedAt: "2026-02-22T12:00:00.000Z",
        }),
      ]),
    });

    await harness.mount();
    await harness.waitFor((state) => state !== null);
    await harness.run((state) => {
      state.handleCreateSession({
        id: "build:build_after_human_request_changes:fresh",
        launchActionId: "build_after_human_request_changes",
        role: "build",
        label: "Builder · Apply Human Changes",
        description: "Create a new builder session after human review",
      });
    });
    await Promise.resolve();
    await Promise.resolve();

    expect(harness.getLatest().humanReviewFeedbackModal).toBeNull();
    expect(harness.getLatest().sessionStartModal).toBeNull();
    expect(startAgentSession).not.toHaveBeenCalled();

    await harness.unmount();
  });

  test("startLaunchKickoff for human changes opens the feedback modal instead of starting immediately", async () => {
    const startAgentSession = mock(async () => sessionIdentity("session-build-human"));
    const sendAgentMessage = mock(async () => null);
    const harness = createHookHarness({
      ...createBaseArgs(),
      role: "build",
      launchActionId: "build_after_human_request_changes",
      workflow: createWorkflowFixture({
        startAgentSession,
        sendAgentMessage,
      }),
      selectedTask: createTask({ status: "human_review" }),
      sessionsForTask: summarizeSessions([
        createSession({
          externalSessionId: "session-build-existing",
          sessionAssociation: {
            kind: "workflow",
            workspaceId: "workspace-1",
            taskId: "task-1",
            role: "build",
          },
          startedAt: "2026-02-22T12:00:00.000Z",
        }),
      ]),
    });

    await harness.mount();
    await harness.run(async (state) => {
      await state.startLaunchKickoff();
    });

    await harness.waitFor((state) => state.humanReviewFeedbackModal !== null);

    expect(harness.getLatest().humanReviewFeedbackModal?.open).toBe(true);
    expect(startAgentSession).not.toHaveBeenCalled();
    expect(sendAgentMessage).not.toHaveBeenCalled();

    await harness.unmount();
  });

  test("startLaunchKickoff for human changes waits for parent start policy", async () => {
    const startAgentSession = mock(async () => sessionIdentity("session-build-human"));
    const sendAgentMessage = mock(async () => null);

    const harness = createHookHarness({
      ...createBaseArgs(),
      role: "build",
      launchActionId: "build_after_human_request_changes",
      canStartRole: () => false,
      workflow: createWorkflowFixture({
        startAgentSession,
        sendAgentMessage,
      }),
      selectedTask: createTask({ status: "human_review" }),
      sessionsForTask: summarizeSessions([
        createSession({
          externalSessionId: "session-build-existing",
          sessionAssociation: {
            kind: "workflow",
            workspaceId: "workspace-1",
            taskId: "task-1",
            role: "build",
          },
          startedAt: "2026-02-22T12:00:00.000Z",
        }),
      ]),
    });

    await harness.mount();
    await harness.run(async (state) => {
      await state.startLaunchKickoff();
    });

    expect(harness.getLatest().humanReviewFeedbackModal).toBeNull();
    expect(harness.getLatest().sessionStartModal).toBeNull();
    expect(startAgentSession).not.toHaveBeenCalled();
    expect(sendAgentMessage).not.toHaveBeenCalled();

    await harness.unmount();
  });

  test("human changes feedback hands off to the shared session-start modal with reuse selected by default", async () => {
    const startAgentSession = mock(async () => sessionIdentity("session-build-human"));
    const harness = createHookHarness({
      ...createBaseArgs(),
      role: "spec",
      workflow: createWorkflowFixture({
        startAgentSession,
      }),
      selectedTask: createTask({ status: "human_review" }),
      sessionsForTask: summarizeSessions([
        createSession({
          externalSessionId: "session-build-latest",
          sessionAssociation: {
            kind: "workflow",
            workspaceId: "workspace-1",
            taskId: "task-1",
            role: "build",
          },
          startedAt: "2026-02-22T12:00:00.000Z",
        }),
        createSession({
          externalSessionId: "session-build-older",
          sessionAssociation: {
            kind: "workflow",
            workspaceId: "workspace-1",
            taskId: "task-1",
            role: "build",
          },
          startedAt: "2026-02-22T11:00:00.000Z",
        }),
      ]),
    });

    await harness.mount();
    await harness.waitFor((state) => state !== null);
    await harness.run((state) => {
      state.handleCreateSession({
        id: "build:build_after_human_request_changes:fresh",
        launchActionId: "build_after_human_request_changes",
        role: "build",
        label: "Builder · Apply Human Changes",
        description: "Create a new builder session after human review",
      });
    });
    await harness.waitFor((state) => state.humanReviewFeedbackModal !== null);

    await harness.run((state) => {
      state.humanReviewFeedbackModal?.onMessageChange("Apply the requested human changes.");
    });
    await harness.run((state) => {
      void state.humanReviewFeedbackModal?.onConfirm();
    });

    const modal = await waitForSessionStartModal(harness);
    expect(modal.open).toBe(true);
    expect(modal.selectedStartMode).toBe("reuse");
    const selectedSourceOption = modal.existingSessionOptions[0];
    if (!selectedSourceOption) {
      throw new Error("Expected a reusable builder session option.");
    }
    expect(modal.selectedSourceSessionValue).toBe(selectedSourceOption.value);
    expect(modal.existingSessionOptions).toEqual([
      expect.objectContaining({
        sourceSession: expect.objectContaining({
          externalSessionId: "session-build-latest",
        }),
      }),
      expect.objectContaining({
        sourceSession: expect.objectContaining({
          externalSessionId: "session-build-older",
        }),
      }),
    ]);
    expect(startAgentSession).not.toHaveBeenCalled();

    await harness.unmount();
  });

  test("canceling request-changes session selection preserves the human changes feedback draft", async () => {
    const harness = createHookHarness({
      ...createBaseArgs(),
      role: "spec",
      selectedTask: createTask({ status: "human_review" }),
      sessionsForTask: summarizeSessions([
        createSession({
          externalSessionId: "session-build-latest",
          sessionAssociation: {
            kind: "workflow",
            workspaceId: "workspace-1",
            taskId: "task-1",
            role: "build",
          },
          startedAt: "2026-02-22T12:00:00.000Z",
        }),
      ]),
    });

    await harness.mount();
    await harness.waitFor((state) => state !== null);
    await harness.run((state) => {
      state.handleCreateSession({
        id: "build:build_after_human_request_changes:fresh",
        launchActionId: "build_after_human_request_changes",
        role: "build",
        label: "Builder · Apply Human Changes",
        description: "Create a new builder session after human review",
      });
    });
    await harness.waitFor((state) => state.humanReviewFeedbackModal !== null);

    await harness.run((state) => {
      state.humanReviewFeedbackModal?.onMessageChange("Keep this draft when I cancel.");
    });
    await harness.run((state) => {
      void state.humanReviewFeedbackModal?.onConfirm();
    });
    await waitForSessionStartModal(harness);

    await harness.run((state) => {
      state.sessionStartModal?.onOpenChange(false);
    });

    await harness.waitFor(
      (state) =>
        state.sessionStartModal === null &&
        state.humanReviewFeedbackModal?.open === true &&
        state.humanReviewFeedbackModal.message === "Keep this draft when I cancel.",
    );

    await harness.unmount();
  });
});
