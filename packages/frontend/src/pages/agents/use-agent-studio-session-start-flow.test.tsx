import { catalogModel } from "@openducktor/frontend-core/test-support/shared-test-fixtures";
import { toAgentSessionIdentity } from "@openducktor/frontend-core/lib/agent-session-identity";
import { createAgentSessionCollection } from "@openducktor/frontend-core/sessions/agent-session-collection";
import { effectiveRepoConfigFixture } from "@openducktor/frontend-core/test-support/repo-config-fixture";
import type { AgentStudioQueryUpdate } from "./query-sync/agent-studio-navigation";
import type { AgentStudioSessionQuickActionOption } from "@openducktor/frontend-core/sessions/start/agent-studio-quick-actions";
import { useSessionStartWorkflowRunner } from "@openducktor/frontend-core/sessions/start/use-session-start-workflow-runner";
import {
  createAgentStudioStartupTestHost,
  type AgentStudioWorkflowFixture,
} from "./agent-studio-startup-test-host";
import { describe, expect, mock, test } from "bun:test";
import type { RepoRuntimeRef } from "@openducktor/contracts";
import { CLAUDE_RUNTIME_DESCRIPTOR, OPENCODE_RUNTIME_DESCRIPTOR } from "@openducktor/contracts";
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
import { createRuntimeCatalogFixture } from "@/test-utils/shared-test-fixtures";
import {
  createAgentSessionFixture as createSession,
  createChecksStateContextValue,
  createHostRuntimeStatusContextValue,
  createRuntimeDefinitionsContextValue,
  createTaskCardFixture,
  createTaskStoreCheckFixture,
} from "./agent-studio-test-utils";
import { useAgentStudioSessionStartFlow as useSessionStartFlow } from "./session-start/use-agent-studio-session-start-flow";
import {
  testLaunchWorkspace,
  sessionIdentityFixture,
} from "@openducktor/frontend-core/test-support/runner-fixture";

type ProductionHookArgs = Parameters<typeof useSessionStartFlow>[0];
type HookArgs = Omit<ProductionHookArgs, "runSessionStartWorkflow"> & {
  /** The selected session, which the session store holds. */
  loadedSession?: ReturnType<typeof createSession>;
  workflow: AgentStudioWorkflowFixture;
  config?: Parameters<typeof effectiveRepoConfigFixture>[0];
};

const createTask = (overrides = {}) => createTaskCardFixture(overrides);

const summarizeSessions = (sessions: ReturnType<typeof createSession>[]) =>
  sessions.map(toAgentSessionSummary);

const createWorkflowFixture = (
  overrides: Partial<AgentStudioWorkflowFixture> = {},
): AgentStudioWorkflowFixture => ({
  workspaceId: "workspace-1",
  startAgentSession: async () => sessionIdentityFixture("session-new"),
  sendAgentMessage: async () => null,
  ...overrides,
});

const createModalCatalog = (): AgentModelCatalog => ({
  runtime: OPENCODE_RUNTIME_DESCRIPTOR,
  models: [
    catalogModel("openai", "OpenAI", "gpt-5", "GPT-5", {
      variants: ["default", "high"],
      contextWindow: 200_000,
      outputLimit: 8_192,
    }),
    catalogModel("anthropic", "Anthropic", "claude-sonnet-4", "Claude Sonnet 4", {
      variants: ["thinking"],
      contextWindow: 200_000,
      outputLimit: 8_192,
    }),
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

const RUNTIMES = [OPENCODE_RUNTIME_DESCRIPTOR, CLAUDE_RUNTIME_DESCRIPTOR];

const createHookHarness = (args: HookArgs, holdPreparedPublication = false) => {
  const { loadedSession, ...withoutSession } = args;
  const initialProps: HookArgs = loadedSession
    ? { ...withoutSession, selectedSessionIdentity: toAgentSessionIdentity(loadedSession) }
    : withoutSession;
  let currentWorkflow = initialProps.workflow;
  const startupHost = createAgentStudioStartupTestHost(
    () => currentWorkflow,
    holdPreparedPublication,
    {
      gitGetBranches: async () => [],
      workspaceGetRepoConfig: async (workspaceId) =>
        effectiveRepoConfigFixture({ workspaceId, ...initialProps.config }),
    },
  );
  const { connection } = startupHost;
  if (loadedSession)
    startupHost.sessions.setSessionCollection(() => createAgentSessionCollection([loadedSession]));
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
                value: createRuntimeDefinitionsContextValue({
                  runtimeDefinitions: RUNTIMES,
                  availableRuntimeDefinitions: RUNTIMES,
                  refreshRuntimeDefinitions: async () => RUNTIMES,
                  loadRepoRuntimeCatalog: async (runtimeRef) =>
                    createModalCatalogForRuntime(runtimeRef),
                }),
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
      const workspace = useMemo(
        () => props.workspace && { ...props.workspace, workspaceName: "Workspace" },
        [props.workspace],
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

const MODEL_SELECTION = {
  runtimeKind: "opencode" as const,
  providerId: "openai",
  modelId: "gpt-5",
  variant: "default",
  profileId: "spec",
};

const createBaseArgs = (): HookArgs => ({
  workspaceId: "workspace-1",
  workspace: testLaunchWorkspace(),
  taskId: "task-1",
  role: "spec",
  launchActionId: "spec_initial",
  selectedSessionIdentity: null,
  sessionsForTask: [],
  selectedTask: createTask(),
  canStartRole: () => true,
  selectionForNewSession: {
    ...MODEL_SELECTION,
  },
  config: { defaultModel: { runtimeKind: "opencode", providerId: "openai", modelId: "gpt-5" } },
  workflow: createWorkflowFixture(),
  scheduleQueryUpdate: () => {},
});

const quickAction = (
  role: string,
  launchActionId: string,
  overrides: Partial<AgentStudioSessionQuickActionOption> = {},
): AgentStudioSessionQuickActionOption => ({
  kind: "session_start",
  id: `quick:${launchActionId}`,
  role,
  launchActionId,
  label: launchActionId,
  description: "Start the next workflow step.",
  postStartAction: "kickoff",
  disabled: false,
  ...overrides,
});

const waitForSessionStartModal = async (
  harness: ReturnType<typeof createHookHarness>,
): Promise<NonNullable<ReturnType<typeof harness.getLatest>["sessionStartModal"]>> => {
  await harness.waitFor(
    (state) =>
      state.sessionStartModal?.workspace != null &&
      !state.sessionStartModal.isKickoffPromptLoading &&
      !state.sessionStartModal.checkoutPending &&
      state.sessionStartModal.isSelectionCatalogLoading === false,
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
    const startAgentSession = mock(async () => sessionIdentityFixture("session-new"));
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

  test("keeps starting state while fresh creation replaces a loaded selection", async () => {
    const startDeferred = Promise.withResolvers<ReturnType<typeof sessionIdentityFixture>>();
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
    expect(harness.getLatest().isStarting).toBe(false);
    await confirmSessionStartModal({
      harness,
      profileId: "spec",
      modelId: "openai/gpt-5",
      variant: "default",
    });

    await harness.waitFor((state) => state.isStarting);
    expect(harness.getLatest().isStarting).toBe(true);

    await harness.run(() => {
      startDeferred.resolve(sessionIdentityFixture("session-new"));
    });
    await expect(startPromise).resolves.toMatchObject({ externalSessionId: "session-new" });
    await harness.waitFor((state) => !state.isStarting);

    await harness.unmount();
  });

  test("confirming a kickoff sends one message and selects the new session", async () => {
    const startAgentSession = mock<AgentStudioWorkflowFixture["startAgentSession"]>(async () =>
      sessionIdentityFixture("session-new"),
    );
    const sendAgentMessage = mock(async () => null);
    const scheduleQueryUpdate = mock((_updates: AgentStudioQueryUpdate) => {});
    const harness = createHookHarness({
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
        expect(sendAgentMessage).toHaveBeenCalledWith(sessionIdentityFixture("session-new"), [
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
    const startAgentSession = mock(async () => sessionIdentityFixture("session-new"));
    const sendAgentMessage = mock(async () => {
      throw new Error("kickoff failed");
    });
    const scheduleQueryUpdate = mock((_updates: AgentStudioQueryUpdate) => {});
    const harness = createHookHarness({
      ...createBaseArgs(),
      config: undefined,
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
            status: { phase: "failed" },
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

  test.each([
    {
      name: "role defaults across runtimes",
      currentSelection: MODEL_SELECTION,
      selectedSessionIdentity: sessionIdentityFixture("session-spec"),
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
        ...sessionIdentityFixture("session-spec"),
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
      selectedSessionIdentity: sessionIdentityFixture("session-spec"),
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
      const harness = createHookHarness({
        ...createBaseArgs(),
        selectionForNewSession: currentSelection,
        selectedSessionIdentity,
        config: {
          agentDefaults: {
            planner: plannerSelection,
          },
        },
      });

      await harness.mount();
      try {
        await harness.run((state) => {
          state.handleQuickAction(quickAction("planner", "planner_initial"));
        });

        const modal = await waitForSessionStartModal(harness);
        expect(modal.selectedRuntimeKind).toBe(plannerSelection.runtimeKind);
        expect(modal.selectedModelSelection).toEqual(plannerSelection);
      } finally {
        await harness.unmount();
      }
    },
  );

  test("handleQuickAction keeps the previous query when a fresh start fails", async () => {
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
      state.handleQuickAction(quickAction("planner", "planner_initial"));
    });
    await withMockedToast(async ({ toastErrorMock }) => {
      await confirmSessionStartModal({
        harness,
        profileId: "planner",
        modelId: "openai/gpt-5",
        variant: "default",
      });

      expect(startAgentSession).toHaveBeenCalledTimes(1);
      await harness.waitFor((state) => state.isStarting === false);

      expect(updateCalls).toEqual([]);
      expect(sendAgentMessage).not.toHaveBeenCalled();
      expect(toastErrorMock).not.toHaveBeenCalled();
      expect(harness.connection.startupAttempts.getSnapshot()).toMatchObject([
        {
          status: { phase: "failed" },
          ownership: { state: "not_saved" },
          error: expect.stringContaining("start failed"),
        },
      ]);
    });

    await harness.unmount();
  });

  test("keeps starting state while fresh session creation switches to the draft role", async () => {
    const startDeferred = Promise.withResolvers<ReturnType<typeof sessionIdentityFixture>>();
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
      state.handleQuickAction(quickAction("planner", "planner_initial"));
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
    });

    await harness.waitFor((state) => state.isStarting);
    expect(harness.getLatest().isStarting).toBe(true);

    await harness.run(async () => {
      startDeferred.resolve(sessionIdentityFixture("session-planner"));
    });
    await harness.waitFor((state) => !state.isStarting);
    await harness.unmount();
  });

  test("handleQuickAction can reuse an existing builder session without changing its model", async () => {
    const startAgentSession = mock(
      async (input: { startMode: string; sourceSession?: { externalSessionId: string } }) =>
        sessionIdentityFixture(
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
      state.handleQuickAction(quickAction("build", "build_after_qa_rejected"));
    });
    await confirmSessionStartModal({
      harness,
      profileId: "builder",
      modelId: "openai/gpt-5",
      variant: "default",
      startMode: "reuse",
      sourceExternalSessionId: "session-existing",
    });

    await harness.waitFor(() => startAgentSession.mock.calls.length > 0);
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
    expect(sendAgentMessage).toHaveBeenCalledWith(sessionIdentityFixture("session-existing"), [
      { kind: "text", text: expect.any(String) },
    ]);

    await harness.unmount();
  });

  test("startLaunchKickoff for human changes opens the feedback modal instead of starting immediately", async () => {
    const startAgentSession = mock(async () => sessionIdentityFixture("session-build-human"));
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
    const startAgentSession = mock(async () => sessionIdentityFixture("session-build-human"));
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
    const startAgentSession = mock(async () => sessionIdentityFixture("session-build-human"));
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
    await harness.run((state) => {
      state.handleQuickAction(
        quickAction("build", "build_after_human_request_changes", { requiresHumanFeedback: true }),
      );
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
    await harness.run((state) => {
      state.handleQuickAction(
        quickAction("build", "build_after_human_request_changes", { requiresHumanFeedback: true }),
      );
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
