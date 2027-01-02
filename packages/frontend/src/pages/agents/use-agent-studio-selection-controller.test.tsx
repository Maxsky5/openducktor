import { beforeEach, describe, expect, mock, test } from "bun:test";
import { CODEX_RUNTIME_DESCRIPTOR, OPENCODE_RUNTIME_DESCRIPTOR } from "@openducktor/contracts";
import { act, type PropsWithChildren, type ReactElement } from "react";
import { agentSessionIdentityKey } from "@openducktor/frontend-core/lib/agent-session-identity";
import { createAgentSessionCollection } from "@openducktor/frontend-core/sessions/agent-session-collection";
import {
  type AgentSessionSummary,
  createAgentSessionsStore,
  toAgentSessionSummary,
} from "@openducktor/frontend-core/sessions/agent-sessions-store";
import {
  AgentOperationsContext,
  AgentSessionHistoryLoadContext,
  AgentSessionReadModelStateContext,
  AgentSessionsContext,
} from "@openducktor/frontend-core/sessions/session-contexts";
import { createSessionMessagesState } from "@openducktor/frontend-core/sessions/agent-orchestrator/support/messages";
import {
  type AgentSessionFixtureOverrides,
  createHostRuntimeStatusFixture,
  createRepoSettingsInputFixture,
} from "@/test-utils/shared-test-fixtures";
import type {
  AgentSessionIdentity,
  AgentSessionState,
} from "@openducktor/frontend-core/types/agent-orchestrator";
import {
  type AgentSessionReadModelLoadState,
  failedAgentSessionReadModelLoadState,
  loadingAgentSessionReadModelLoadState,
  readyAgentSessionReadModelLoadState,
  unavailableAgentSessionReadModelLoadState,
} from "@openducktor/frontend-core/types/agent-session-read-model";
import type { AgentSessionTransientFault } from "@openducktor/frontend-core/types/agent-session-transient-fault";
import type {
  AgentOperationsContextValue,
  AgentSessionHistoryLoadContextValue,
} from "@/types/state-slices";
import {
  createAgentSessionFixture,
  createChecksStateContextValue,
  createHostRuntimeStatusContextValue,
  createRuntimeDefinitionsContextValue,
  createHookHarness as createSharedHookHarness,
  createTaskCardFixture,
  taskSelectionFixture,
  createWorkflowAssociationFixture,
} from "./agent-studio-test-utils";
import {
  createAgentStudioRouteSelectionState,
  toAgentStudioSessionlessRoleSelection,
  toAgentStudioSessionSelection,
} from "./shell/agent-studio-selection-state";
import { useAgentStudioSelectionController } from "./use-agent-studio-selection-controller";
import { createAgentOperationsFixture } from "@openducktor/frontend-core/test-support/agent-operations-fixture";
import {
  TEST_RUNNER_ID,
  seedTestRunner,
} from "@openducktor/frontend-core/test-support/runner-fixture";
import { createTestClientConnection } from "@openducktor/frontend-core/test-support/test-client-connection";
import {
  taskWorktreeQueryKeys,
  taskWorktreeRecoveryQueryOptions,
} from "@openducktor/frontend-core/queries/build-runtime";

const createdSessionStateByKey = new Map<string, AgentSessionState>();
let sessionStore = createAgentSessionsStore(null);

type HookArgs = Parameters<typeof useAgentStudioSelectionController>[0];
type TestContextOverrides = {
  worktreeExists?: () => boolean;
  sessionReadModelLoadState?: AgentSessionReadModelLoadState;
  loadAgentSessionHistory?: AgentSessionHistoryLoadContextValue["loadAgentSessionHistory"];
  readSessionTodos?: AgentOperationsContextValue["readSessionTodos"];
  loadAgentSessionContext?: AgentOperationsContextValue["loadAgentSessionContext"];
  getSessionFault?: (session: AgentSessionIdentity | null) => AgentSessionTransientFault | null;
  runtimeDefinitionsContext?: Partial<ReturnType<typeof createRuntimeDefinitionsContextValue>>;
  checksStateContext?: Partial<ReturnType<typeof createChecksStateContextValue>>;
  hostRuntimeStatusContext?: Partial<ReturnType<typeof createHostRuntimeStatusContextValue>>;
};
const emptyCatalog = {
  models: {
    status: "available" as const,
    catalog: {
      providers: [],
      models: [],
      variants: [],
      profiles: [],
      defaultModelsByProvider: {},
    },
  },
};

const createTask = (id: string) => createTaskCardFixture({ id, title: id });

const activeWorkspaceId = "workspace-1";
const repoSettings = createRepoSettingsInputFixture({
  defaultModel: {
    runtimeKind: "opencode",
    providerId: "openai",
    modelId: "gpt-5",
    variant: "",
    profileId: "",
  },
});

const createSession = (
  taskId: string,
  externalSessionId: string,
  overrides: AgentSessionFixtureOverrides = {},
): AgentSessionSummary => {
  const session = createAgentSessionFixture({
    externalSessionId,
    sessionAssociation: createWorkflowAssociationFixture("spec", taskId),
    ...overrides,
  });
  createdSessionStateByKey.set(agentSessionIdentityKey(session), session);
  return toAgentSessionSummary(session);
};

const syncSessionLookup = (sessions: HookArgs["sessions"]): void => {
  sessionStore.setSessionCollection(() =>
    createAgentSessionCollection(
      sessions.flatMap(
        (session) => createdSessionStateByKey.get(agentSessionIdentityKey(session)) ?? [],
      ),
    ),
  );
};

const defaultSessionReadModelLoadState = (
  workspaceId: string | null,
): AgentSessionReadModelLoadState =>
  workspaceId
    ? readyAgentSessionReadModelLoadState(workspaceId)
    : unavailableAgentSessionReadModelLoadState;

/** The context values of one render, with a default for each value that the test does not set. */
const resolveTestContext = (hookArgs: HookArgs, overrides: TestContextOverrides) => ({
  sessionReadModelLoadState: defaultSessionReadModelLoadState(hookArgs.activeWorkspaceId),
  loadAgentSessionHistory: async () => null,
  readSessionTodos: async () => [],
  loadAgentSessionContext: async () => undefined,
  getSessionFault: () => null,
  ...overrides,
});

const createHookHarness = (initialProps: HookArgs, contextOverrides: TestContextOverrides = {}) => {
  let testContext = resolveTestContext(initialProps, contextOverrides);
  syncSessionLookup(initialProps.sessions);
  const runtimeDefinitionsContextRef = {
    current: createRuntimeDefinitionsContextValue(contextOverrides.runtimeDefinitionsContext),
  };
  const checksStateContextRef = {
    current: createChecksStateContextValue(contextOverrides.checksStateContext),
  };
  const hostRuntimeStatusContextRef = {
    current: createHostRuntimeStatusContextValue(contextOverrides.hostRuntimeStatusContext),
  };
  const agentOperationsValue = () =>
    createAgentOperationsFixture({
      readSessionTodos: testContext.readSessionTodos,
      loadAgentSessionContext: testContext.loadAgentSessionContext,
    });
  const agentSessionHistoryLoadValue = (): AgentSessionHistoryLoadContextValue => ({
    loadAgentSessionHistory: testContext.loadAgentSessionHistory,
  });
  const wrapper = ({ children }: PropsWithChildren): ReactElement => (
    <AgentOperationsContext.Provider value={agentOperationsValue()}>
      <AgentSessionHistoryLoadContext.Provider value={agentSessionHistoryLoadValue()}>
        <AgentSessionsContext.Provider value={sessionStore}>
          <AgentSessionReadModelStateContext.Provider
            value={{
              sessionReadModelLoadState: testContext.sessionReadModelLoadState,
              reloadSessionReadModel: () => undefined,
              getSessionFault: testContext.getSessionFault,
              workspaceSessionRecordsError: null,
            }}
          >
            {children}
          </AgentSessionReadModelStateContext.Provider>
        </AgentSessionsContext.Provider>
      </AgentSessionHistoryLoadContext.Provider>
    </AgentOperationsContext.Provider>
  );
  const reattached: string[] = [];
  const connection = createTestClientConnection({
    client: {
      taskWorktreeRecoveryRequired: async () => testContext.worktreeExists?.() === false,
      agentSessionControlResume: async (input) => {
        reattached.push(input.externalSessionId);
        return {
          ...input,
          status: "idle",
          startedAt: "2026-02-22T09:00:00.000Z",
          sessionAssociation: input.sessionScope,
        };
      },
    },
  });
  seedTestRunner(connection.queryClient);
  const harness = createSharedHookHarness(useAgentStudioSelectionController, initialProps, {
    connection,
    wrapper,
    runtimeDefinitionsContextRef,
    checksStateContextRef,
    hostRuntimeStatusContextRef,
  });

  return {
    ...harness,
    reattached,
    queryClient: connection.queryClient,
    update: async (nextProps: HookArgs, nextContextOverrides: TestContextOverrides = {}) => {
      testContext = resolveTestContext(nextProps, nextContextOverrides);
      if ("runtimeDefinitionsContext" in nextContextOverrides) {
        runtimeDefinitionsContextRef.current = createRuntimeDefinitionsContextValue(
          nextContextOverrides.runtimeDefinitionsContext,
        );
      }
      if ("checksStateContext" in nextContextOverrides) {
        checksStateContextRef.current = createChecksStateContextValue(
          nextContextOverrides.checksStateContext,
        );
      }
      if ("hostRuntimeStatusContext" in nextContextOverrides) {
        hostRuntimeStatusContextRef.current = createHostRuntimeStatusContextValue(
          nextContextOverrides.hostRuntimeStatusContext,
        );
      }
      syncSessionLookup(nextProps.sessions);
      await harness.update(nextProps);
    },
  };
};

const createBaseArgs = (overrides: Partial<HookArgs> = {}): HookArgs => {
  const { selectionState, ...argOverrides } = overrides;
  const baseArgs: Omit<HookArgs, "selectionState"> = {
    activeWorkspaceId: null,
    isWorkspaceRestorePending: false,
    tasks: [createTask("task-1"), createTask("task-2")],
    isLoadingTasks: false,
    sessions: [],
    taskIdParam: "task-1",
    sessionExternalIdParam: null,
    roleFromQuery: null,
    repoSettings,
    isLoadingRepoSettings: false,
    ...argOverrides,
  };
  return {
    ...baseArgs,
    selectionState:
      selectionState ??
      createAgentStudioRouteSelectionState({
        isWorkspaceRestorePending: baseArgs.isWorkspaceRestorePending,
        taskIdParam: baseArgs.taskIdParam,
        sessionExternalIdParam: baseArgs.sessionExternalIdParam,
        roleFromQuery: baseArgs.roleFromQuery,
      }),
  };
};

describe("useAgentStudioSelectionController", () => {
  beforeEach(() => {
    createdSessionStateByKey.clear();
    sessionStore = createAgentSessionsStore(activeWorkspaceId);
  });

  test("drops a found route session that a reset deletes, without reporting it missing", async () => {
    const session = createSession("task-1", "session-1");
    const args = (sessions: AgentSessionSummary[]) =>
      createBaseArgs({
        activeWorkspaceId: "workspace-1",
        sessions,
        sessionExternalIdParam: session.externalSessionId,
        roleFromQuery: "spec",
      });
    const harness = createHookHarness(args([session]));
    try {
      await harness.mount();
      expect(harness.getLatest().routeSessionResolution.kind).toBe("found");

      await act(async () => {
        await harness.update(args([]));
      });

      const latest = harness.getLatest();
      expect(latest.routeSessionResolution).toEqual({ kind: "none" });
      expect(latest.queryUpdate).toEqual({ session: undefined, keepSessionless: true });
      expect(latest.view.selectedSession.transcriptState.kind).not.toBe("failed");
    } finally {
      await harness.unmount();
    }
  });

  test("does not resolve a session without its task route context", async () => {
    const session = createSession("task-2", "session-2");
    const harness = createHookHarness(
      createBaseArgs({
        sessions: [session],
        taskIdParam: "",
        sessionExternalIdParam: session.externalSessionId,
      }),
    );

    try {
      await harness.mount();

      const latest = harness.getLatest();
      expect(latest.routeSessionResolution).toEqual({
        kind: "pending",
        sessionExternalId: "session-2",
      });
      expect(latest.view.taskId).toBe("");
      expect(latest.view.selectedTask).toBeNull();
      expect(latest.view.selectedSession.loadedSession).toBeNull();
    } finally {
      await harness.unmount();
    }
  });

  test.each([false, true])(
    "reattaches a saved session only after its worktree returns (cached path: %p)",
    async (cached) => {
      const session = createSession("task-1", "saved", {
        contextUsage: null,
        workingDirectory: "/repo/task-1",
      });
      let present = false;
      const loadAgentSessionContext = mock(async () => undefined);
      const loadRepoRuntimeCatalog = mock(async () => emptyCatalog);
      const args = createBaseArgs({
        activeWorkspaceId,
        sessions: [session],
        taskIdParam: "task-1",
        sessionExternalIdParam: session.externalSessionId,
      });
      const worktreeExists = mock(() => present);
      const harness = createHookHarness(args, {
        worktreeExists,
        loadAgentSessionContext,
        runtimeDefinitionsContext: { loadRepoRuntimeCatalog },
      });
      if (cached) {
        harness.queryClient.setQueryData(
          taskWorktreeRecoveryQueryOptions({
            workspaceId: activeWorkspaceId,
            taskId: "task-1",
            sessionDirectory: session.workingDirectory,
          }).queryKey,
          false,
        );
      }
      try {
        await harness.mount();
        await harness.waitFor(({ view }) => view.selectedSession.worktreeUnavailable === "missing");
        expect(harness.getLatest().view.selectedSession.loadedSession?.externalSessionId).toBe(
          "saved",
        );
        expect(harness.reattached).toEqual([]);
        expect(loadAgentSessionContext).not.toHaveBeenCalled();
        expect(loadRepoRuntimeCatalog).not.toHaveBeenCalled();
        present = true;
        await act(async () => {
          await harness.queryClient.invalidateQueries({
            queryKey: taskWorktreeQueryKeys.taskWorktree({
              workspaceId: activeWorkspaceId,
              taskId: "task-1",
            }),
          });
        });
        await harness.waitFor(({ view }) => view.selectedSession.preparation.ready);
        await harness.update({
          ...args,
          tasks: [{ ...createTask("task-1"), updatedAt: "2026-03-01T10:00:00Z" }],
        });
        expect(worktreeExists).toHaveBeenCalledTimes(2);
        expect(harness.reattached).toEqual(["saved"]);
        expect(loadAgentSessionContext).toHaveBeenCalledTimes(1);
      } finally {
        await harness.unmount();
      }
    },
  );

  test("surfaces context recovery failure without hiding pending input", async () => {
    const selectedSession = createSession("task-1", "session-with-approval", {
      contextUsage: null,
      pendingApprovals: [
        {
          requestId: "approval-1",
          requestType: "command_execution",
          title: "Run command",
        },
      ],
    });
    const harness = createHookHarness(
      createBaseArgs({
        activeWorkspaceId,
        sessions: [selectedSession],
        taskIdParam: "task-1",
        sessionExternalIdParam: selectedSession.externalSessionId,
      }),
      {
        loadAgentSessionContext: async () => {
          throw new Error("context recovery unavailable");
        },
        runtimeDefinitionsContext: {
          loadRepoRuntimeCatalog: async () => emptyCatalog,
        },
      },
    );

    try {
      await harness.mount();
      await harness.waitFor(
        (state) => state.view.selectedSession.runtimeData.contextError !== null,
      );

      const latest = harness.getLatest().view.selectedSession;
      expect(latest.runtimeData.contextError).toBe(
        'Failed to load context usage for session "session-with-approval": context recovery unavailable',
      );
      expect(latest.loadedSession?.pendingApprovals).toEqual([
        expect.objectContaining({ requestId: "approval-1" }),
      ]);
    } finally {
      await harness.unmount();
    }
  });

  test("marks selected task session read model loading until a session summary is available", async () => {
    const harness = createHookHarness(
      createBaseArgs({
        activeWorkspaceId,
        tasks: [createTask("task-1"), createTask("task-2")],
        sessions: [],
        taskIdParam: "task-1",
      }),
      {
        sessionReadModelLoadState: loadingAgentSessionReadModelLoadState(activeWorkspaceId),
      },
    );

    try {
      await harness.mount();

      expect(harness.getLatest().view.selectedSession.transcriptState).toEqual({
        kind: "session_loading",
        reason: "preparing",
      });
      expect(harness.getLatest().view.selectedSession.loadedSession).toBeNull();

      const loadedSession = createSession("task-1", "session-reloaded", {
        runtimeProfileId: "work",
        sessionAssociation: createWorkflowAssociationFixture("build"),
        startedAt: "2026-02-22T10:00:00.000Z",
        status: "running",
      });
      await harness.update(
        createBaseArgs({
          activeWorkspaceId,
          tasks: [createTask("task-1"), createTask("task-2")],
          sessions: [loadedSession],
          taskIdParam: "task-1",
        }),
      );

      expect(harness.getLatest().view.selectedSession.transcriptState).toEqual({
        kind: "visible",
      });
      expect(harness.getLatest().view.selectedSession.runtimeProfileId).toBe("work");
      expect(harness.getLatest().view.selectedSession.loadedSession?.externalSessionId).toBe(
        "session-reloaded",
      );
    } finally {
      await harness.unmount();
    }
  });

  test("does not probe runtime readiness while explicit session metadata is pending", async () => {
    const harness = createHookHarness(
      createBaseArgs({
        activeWorkspaceId,
        sessions: [],
        taskIdParam: "task-1",
        sessionExternalIdParam: "session-reloaded",
        roleFromQuery: "build",
      }),
      {
        sessionReadModelLoadState: loadingAgentSessionReadModelLoadState(activeWorkspaceId),
        hostRuntimeStatusContext: {
          statusByKind: {
            opencode: createHostRuntimeStatusFixture({ kind: "opencode", state: "starting" }),
          },
        },
      },
    );

    try {
      await harness.mount();

      const latest = harness.getLatest();
      expect(latest.view.selectedSession.transcriptState).toEqual({
        kind: "session_loading",
        reason: "preparing",
      });
      expect(latest.view.selectedSession.loadedSession).toBeNull();
    } finally {
      await harness.unmount();
    }
  });

  test("scopes selected-session readiness to the selected runtime kind", async () => {
    const codexSession = createSession("task-1", "codex-session", {
      runtimeKind: "codex",
      sessionAssociation: createWorkflowAssociationFixture("build"),
      historyLoadState: "not_requested",
      messages: createSessionMessagesState("codex-session"),
    });
    const harness = createHookHarness(
      createBaseArgs({
        activeWorkspaceId,
        sessions: [codexSession],
        taskIdParam: "task-1",
        sessionExternalIdParam: codexSession.externalSessionId,
        roleFromQuery: "build",
      }),
      {
        runtimeDefinitionsContext: {
          runtimeDefinitions: [OPENCODE_RUNTIME_DESCRIPTOR, CODEX_RUNTIME_DESCRIPTOR],
          availableRuntimeDefinitions: [OPENCODE_RUNTIME_DESCRIPTOR, CODEX_RUNTIME_DESCRIPTOR],
        },
        hostRuntimeStatusContext: {
          statusByKind: {
            opencode: createHostRuntimeStatusFixture({ kind: "opencode" }),
            codex: createHostRuntimeStatusFixture({ kind: "codex", state: "starting" }),
          },
        },
      },
    );

    try {
      await harness.mount();

      const latest = harness.getLatest();
      expect(latest.view.selectedSession.loadedSession?.runtimeKind).toBe("codex");
      expect(latest.view.selectedSession.runtimeReadiness.state).toBe("checking");
      expect(latest.view.selectedSession.transcriptState).toEqual({
        kind: "runtime_waiting",
      });
    } finally {
      await harness.unmount();
    }
  });

  test("keeps selected-session runtime descriptors separate from new-session availability", async () => {
    const codexSession = createSession("task-1", "codex-session", {
      runtimeKind: "codex",
      sessionAssociation: createWorkflowAssociationFixture("build"),
      historyLoadState: "not_requested",
      messages: createSessionMessagesState("codex-session"),
    });
    const harness = createHookHarness(
      createBaseArgs({
        activeWorkspaceId,
        sessions: [codexSession],
        taskIdParam: "task-1",
        sessionExternalIdParam: codexSession.externalSessionId,
        roleFromQuery: "build",
      }),
      {
        runtimeDefinitionsContext: {
          runtimeDefinitions: [OPENCODE_RUNTIME_DESCRIPTOR, CODEX_RUNTIME_DESCRIPTOR],
          availableRuntimeDefinitions: [OPENCODE_RUNTIME_DESCRIPTOR],
        },
        hostRuntimeStatusContext: {
          statusByKind: {
            opencode: createHostRuntimeStatusFixture({ kind: "opencode" }),
            codex: createHostRuntimeStatusFixture({
              kind: "codex",
              enabled: false,
              state: "disabled",
              runtimeId: null,
            }),
          },
        },
      },
    );

    try {
      await harness.mount();

      const latest = harness.getLatest();
      expect(latest.view.selectedSession.loadedSession?.runtimeKind).toBe("codex");
      expect(latest.view.selectedSession.runtimeReadiness.state).toBe("blocked");
      expect(latest.view.selectedSession.runtimeReadiness.message).toBe(
        "Codex runtime is disabled. Enable it in Settings > Runtimes.",
      );
      expect(latest.view.selectedSession.transcriptState).toEqual({
        kind: "runtime_waiting",
      });
    } finally {
      await harness.unmount();
    }
  });

  test("keeps sessionless selection loading while the configured runtime is starting", async () => {
    const harness = createHookHarness(
      createBaseArgs({
        activeWorkspaceId,
        sessions: [],
        taskIdParam: "task-1",
        sessionExternalIdParam: null,
        roleFromQuery: "build",
      }),
      {
        runtimeDefinitionsContext: {
          runtimeDefinitions: [OPENCODE_RUNTIME_DESCRIPTOR, CODEX_RUNTIME_DESCRIPTOR],
        },
        hostRuntimeStatusContext: {
          statusByKind: {
            opencode: createHostRuntimeStatusFixture({ kind: "opencode", state: "starting" }),
            codex: createHostRuntimeStatusFixture({ kind: "codex" }),
          },
        },
      },
    );

    try {
      await harness.mount();

      const latest = harness.getLatest();
      expect(latest.view.selectedSession.loadedSession).toBeNull();
      expect(latest.view.selectedSession.runtimeReadiness).toMatchObject({
        state: "checking",
        message: "OpenCode runtime is starting. Wait until it is ready.",
      });
      expect(latest.view.selectedSession.transcriptState).toEqual({
        kind: "runtime_waiting",
      });
    } finally {
      await harness.unmount();
    }
  });

  test("does not fall back to another ready runtime when the configured runtime is unavailable", async () => {
    const harness = createHookHarness(
      createBaseArgs({
        activeWorkspaceId,
        repoSettings: {
          ...repoSettings,
          defaultModel: {
            runtimeKind: "codex",
            providerId: "openai",
            modelId: "gpt-5",
            variant: "",
            profileId: "",
          },
        },
        sessions: [],
        taskIdParam: "task-1",
        sessionExternalIdParam: null,
        roleFromQuery: "build",
      }),
      {
        runtimeDefinitionsContext: {
          runtimeDefinitions: [OPENCODE_RUNTIME_DESCRIPTOR],
        },
      },
    );

    try {
      await harness.mount();

      const latest = harness.getLatest();
      expect(latest.view.selectedSession.loadedSession).toBeNull();
      expect(latest.view.selectedSession.runtimeReadiness.state).toBe("blocked");
      expect(latest.view.selectedSession.runtimeReadiness.message).toBe(
        "Runtime 'codex' is not available for agent sessions.",
      );
      expect(latest.view.selectedSession.transcriptState).toEqual({
        kind: "runtime_waiting",
      });
    } finally {
      await harness.unmount();
    }
  });

  test("keeps sessionless selection waiting while repo runtime settings load", async () => {
    const harness = createHookHarness(
      createBaseArgs({
        activeWorkspaceId,
        repoSettings: null,
        isLoadingRepoSettings: true,
        sessions: [],
        taskIdParam: "task-1",
        sessionExternalIdParam: null,
        roleFromQuery: "build",
      }),
      {
        runtimeDefinitionsContext: {
          runtimeDefinitions: [OPENCODE_RUNTIME_DESCRIPTOR, CODEX_RUNTIME_DESCRIPTOR],
        },
        hostRuntimeStatusContext: {
          statusByKind: {
            opencode: createHostRuntimeStatusFixture({ kind: "opencode" }),
            codex: createHostRuntimeStatusFixture({ kind: "codex" }),
          },
        },
      },
    );

    try {
      await harness.mount();

      const latest = harness.getLatest();
      expect(latest.view.selectedSession.loadedSession).toBeNull();
      expect(latest.view.selectedSession.runtimeReadiness.state).toBe("checking");
      expect(latest.view.selectedSession.transcriptState).toEqual({
        kind: "runtime_waiting",
      });
    } finally {
      await harness.unmount();
    }
  });

  test("keeps an unresolved explicit session actionable when the read model fails", async () => {
    const harness = createHookHarness(
      createBaseArgs({
        activeWorkspaceId,
        sessions: [],
        taskIdParam: "task-1",
        sessionExternalIdParam: "session-reloaded",
        roleFromQuery: "build",
      }),
      {
        sessionReadModelLoadState: failedAgentSessionReadModelLoadState(
          activeWorkspaceId,
          "Failed to load agent session read model",
          "live-stream",
        ),
      },
    );

    try {
      await harness.mount();

      const latest = harness.getLatest();
      expect(latest.routeSessionResolution).toEqual({
        kind: "failed",
        sessionExternalId: "session-reloaded",
        message: "Failed to load agent session read model",
      });
      expect(latest.view.selectedSession.transcriptState).toEqual({
        kind: "failed",
        message: "Failed to load agent session read model",
      });
      expect(latest.view.selectedSession.loadedSession).toBeNull();
    } finally {
      await harness.unmount();
    }
  });

  test("keeps a known session visible and exposes an unscoped read-model failure as auxiliary error", async () => {
    const session = createSession("task-1", "session-known", { historyLoadState: "loaded" });
    const harness = createHookHarness(
      createBaseArgs({
        activeWorkspaceId,
        sessions: [session],
        taskIdParam: "task-1",
        sessionExternalIdParam: session.externalSessionId,
      }),
      {
        sessionReadModelLoadState: failedAgentSessionReadModelLoadState(
          activeWorkspaceId,
          "The session catalog is unavailable.",
          "live-stream",
        ),
      },
    );

    try {
      await harness.mount();

      const latest = harness.getLatest();
      expect(latest.routeSessionResolution).toEqual({ kind: "found", session });
      expect(latest.view.selectedSession.loadedSession?.externalSessionId).toBe("session-known");
      expect(latest.view.selectedSession.transcriptState).toEqual({ kind: "visible" });
      expect(latest.view.selectedSession.sessionAuxiliaryError).toBe(
        "The session catalog is unavailable.",
      );
    } finally {
      await harness.unmount();
    }
  });

  test("keeps task one selected when only task two has an exact session fault", async () => {
    const taskOneSession = createSession("task-1", "session-task-one", {
      historyLoadState: "loaded",
    });
    const taskTwoSession = createSession("task-2", "session-task-two", {
      historyLoadState: "loaded",
    });
    const harness = createHookHarness(
      createBaseArgs({
        activeWorkspaceId,
        sessions: [taskOneSession, taskTwoSession],
        taskIdParam: "task-1",
        sessionExternalIdParam: taskOneSession.externalSessionId,
      }),
      {
        getSessionFault: (identity) =>
          identity && agentSessionIdentityKey(identity) === agentSessionIdentityKey(taskTwoSession)
            ? { message: "Task two runtime disconnected." }
            : null,
      },
    );

    try {
      await harness.mount();

      const selectedSession = harness.getLatest().view.selectedSession;
      expect(selectedSession.loadedSession?.externalSessionId).toBe("session-task-one");
      expect(selectedSession.transcriptState).toEqual({ kind: "visible" });
      expect(selectedSession.sessionAuxiliaryError).toBeNull();
    } finally {
      await harness.unmount();
    }
  });

  test("loads selected session history after reload without rendering the partial live tail", async () => {
    const loadSessionHistory = mock(async () => null);
    const session = createSession("task-1", "session-live", {
      historyLoadState: "not_requested",
      messages: createSessionMessagesState("session-live", [
        {
          id: "live-message",
          role: "assistant",
          content: "live tail",
          timestamp: "2026-02-22T08:00:03.000Z",
        },
      ]),
    });
    const harness = createHookHarness(
      createBaseArgs({
        activeWorkspaceId,
        sessions: [session],
        taskIdParam: "task-1",
        sessionExternalIdParam: session.externalSessionId,
      }),
      { loadAgentSessionHistory: loadSessionHistory },
    );

    try {
      await harness.mount();

      expect(harness.getLatest().view.selectedSession.transcriptState).toEqual({
        kind: "session_loading",
        reason: "history",
      });
      expect(loadSessionHistory).toHaveBeenCalledWith({
        runnerId: session.runnerId,
        externalSessionId: session.externalSessionId,
        runtimeKind: session.runtimeKind,
        workingDirectory: session.workingDirectory,
      });
    } finally {
      await harness.unmount();
    }
  });

  test("waits for runtime readiness before loading a selected session", async () => {
    const loadSessionHistory = mock(async () => null);
    const loadSessionContext = mock(async () => undefined);
    const session = createSession("task-1", "session-other-repo", {
      workingDirectory: "/other/repo/worktree",
      contextUsage: null,
      historyLoadState: "not_requested",
    });
    const harness = createHookHarness(
      createBaseArgs({
        activeWorkspaceId,
        sessions: [session],
        taskIdParam: "task-1",
        sessionExternalIdParam: session.externalSessionId,
      }),
      {
        loadAgentSessionHistory: loadSessionHistory,
        loadAgentSessionContext: loadSessionContext,
        hostRuntimeStatusContext: {
          statusByKind: {
            opencode: createHostRuntimeStatusFixture({ kind: "opencode", state: "starting" }),
          },
        },
      },
    );

    try {
      await harness.mount();

      expect(harness.getLatest().view.selectedSession.transcriptState).toEqual({
        kind: "runtime_waiting",
      });
      expect(loadSessionHistory).not.toHaveBeenCalled();
      expect(loadSessionContext).not.toHaveBeenCalled();
    } finally {
      await harness.unmount();
    }
  });

  test("prefers immediate selection state over stale query role and session", async () => {
    const specSession = createSession("task-1", "session-spec", {
      sessionAssociation: createWorkflowAssociationFixture("spec"),
      startedAt: "2026-02-22T10:00:00.000Z",
      status: "idle",
    });
    const plannerSession = createSession("task-1", "session-planner", {
      sessionAssociation: createWorkflowAssociationFixture("planner"),
      startedAt: "2026-02-22T11:00:00.000Z",
      status: "idle",
    });
    const harness = createHookHarness(
      createBaseArgs({
        activeWorkspaceId,
        sessions: [specSession, plannerSession],
        taskIdParam: "task-1",
        sessionExternalIdParam: specSession.externalSessionId,
        roleFromQuery: "spec",
        selectionState: toAgentStudioSessionSelection(plannerSession),
      }),
    );

    try {
      await harness.mount();

      const latest = harness.getLatest();
      expect(latest.view.role).toBe("planner");
      expect(latest.view.launchActionId).toBe("planner_initial");
      expect(latest.view.selectedSession.loadedSession?.externalSessionId).toBe("session-planner");
      expect(latest.routeSessionResolution).toEqual({
        kind: "found",
        session: specSession,
      });
    } finally {
      await harness.unmount();
    }
  });

  test("keeps prepare-session role selection sessionless despite existing role sessions", async () => {
    const buildSession = createSession("task-1", "session-build", {
      sessionAssociation: createWorkflowAssociationFixture("build"),
      startedAt: "2026-02-22T11:00:00.000Z",
      status: "idle",
    });
    const harness = createHookHarness(
      createBaseArgs({
        activeWorkspaceId,
        sessions: [buildSession],
        taskIdParam: "task-1",
        sessionExternalIdParam: null,
        selectionState: toAgentStudioSessionlessRoleSelection({
          taskId: "task-1",
          role: "build",
        }),
      }),
    );

    try {
      await harness.mount();

      const latest = harness.getLatest();
      expect(latest.view.selectedSession.identity).toBeNull();
      expect(latest.view.role).toBe("build");
      expect(latest.view.launchActionId).toBe("build_implementation_start");
    } finally {
      await harness.unmount();
    }
  });

  test("keeps an external route session id pending without starting runtime operations", async () => {
    const staleSessionIdentity: AgentSessionIdentity = {
      runnerId: TEST_RUNNER_ID,
      externalSessionId: "deleted-session",
      runtimeKind: "opencode",
      workingDirectory: "/repo/worktrees/deleted-session",
    };
    const loadSessionHistory = mock(async () => null);
    const readSessionTodos = mock(async () => []);
    const loadAgentSessionContext = mock(async () => undefined);
    const loadRepoRuntimeCatalog = mock(async () => emptyCatalog);
    const harness = createHookHarness(
      createBaseArgs({
        activeWorkspaceId,
        tasks: [createTask("task-1")],
        sessions: [],
        taskIdParam: "task-1",
        sessionExternalIdParam: staleSessionIdentity.externalSessionId,
        roleFromQuery: "build",
      }),
      {
        sessionReadModelLoadState: loadingAgentSessionReadModelLoadState(activeWorkspaceId),
        loadAgentSessionHistory: loadSessionHistory,
        readSessionTodos,
        loadAgentSessionContext,
        runtimeDefinitionsContext: { loadRepoRuntimeCatalog },
      },
    );

    try {
      await harness.mount();

      const latest = harness.getLatest();
      expect(latest.routeSessionResolution).toEqual({
        kind: "pending",
        sessionExternalId: staleSessionIdentity.externalSessionId,
      });
      expect(latest.view.selectedSession.identity).toBeNull();
      expect(latest.view.selectedSession.transcriptState).toEqual({
        kind: "session_loading",
        reason: "preparing",
      });
      expect(loadSessionHistory).not.toHaveBeenCalled();
      expect(readSessionTodos).not.toHaveBeenCalled();
      expect(loadAgentSessionContext).not.toHaveBeenCalled();
      expect(loadRepoRuntimeCatalog).not.toHaveBeenCalled();
    } finally {
      await harness.unmount();
    }
  });

  test("surfaces a missing external route session without default fallback", async () => {
    const staleSessionIdentity: AgentSessionIdentity = {
      runnerId: TEST_RUNNER_ID,
      externalSessionId: "deleted-session",
      runtimeKind: "opencode",
      workingDirectory: "/repo/worktrees/deleted-session",
    };
    const harness = createHookHarness(
      createBaseArgs({
        activeWorkspaceId,
        tasks: [createTask("task-1")],
        sessions: [],
        taskIdParam: "task-1",
        sessionExternalIdParam: staleSessionIdentity.externalSessionId,
        roleFromQuery: "build",
      }),
    );

    try {
      await harness.mount();

      const latest = harness.getLatest();
      expect(latest.routeSessionResolution).toEqual({
        kind: "missing",
        sessionExternalId: staleSessionIdentity.externalSessionId,
      });
      expect(latest.view.taskId).toBe("task-1");
      expect(latest.view.selectedTask?.id).toBe("task-1");
      expect(latest.view.selectedSession.identity).toBeNull();
      expect(latest.view.selectedSession.loadedSession).toBeNull();
      expect(latest.view.selectedSession.transcriptState).toEqual({
        kind: "failed",
        message: 'Agent session "deleted-session" was not found for task "task-1".',
      });
    } finally {
      await harness.unmount();
    }
  });

  test("keeps selected-session runtime data while the full session hydrates", async () => {
    const loadRepoRuntimeCatalog = mock(async () => emptyCatalog);
    const readSessionTodos = mock(async () => []);
    const buildSession = toAgentSessionSummary(
      createAgentSessionFixture({
        externalSessionId: "session-build",
        sessionAssociation: createWorkflowAssociationFixture("build"),
        runtimeKind: "opencode",
        workingDirectory: "/repo",
        status: "running",
      }),
    );
    const harness = createHookHarness(
      createBaseArgs({
        activeWorkspaceId,
        sessions: [buildSession],
        taskIdParam: "task-1",
        sessionExternalIdParam: buildSession.externalSessionId,
        roleFromQuery: "build",
      }),
      {
        readSessionTodos,
        runtimeDefinitionsContext: { loadRepoRuntimeCatalog },
      },
    );

    try {
      await harness.mount();
      await harness.waitFor(
        (latest) => latest.view.selectedSession.runtimeData.modelCatalog !== null,
      );

      const selectedSession = harness.getLatest().view.selectedSession;
      expect(selectedSession.loadedSession).toBeNull();
      expect(loadRepoRuntimeCatalog).toHaveBeenCalledWith({
        runnerId: TEST_RUNNER_ID,
        workspaceId: activeWorkspaceId,
        runtimeKind: "opencode",
        workingDirectory: "/repo",
      });
      expect(readSessionTodos).not.toHaveBeenCalled();
      expect(selectedSession.runtimeData.todos).toEqual([]);
    } finally {
      await harness.unmount();
    }
  });

  test("loads runtime data only for the committed conversation after navigation", async () => {
    const loadRepoRuntimeCatalog = mock(
      async ({ workingDirectory }: { workingDirectory?: string | undefined }) => ({
        models: {
          ...emptyCatalog.models,
          catalog: {
            ...emptyCatalog.models.catalog,
            defaultModelsByProvider: { selected: workingDirectory ?? "no folder" },
          },
        },
      }),
    );
    const readSessionTodos = mock(async () => []);
    const activeSession = createSession("task-1", "session-build", {
      sessionAssociation: createWorkflowAssociationFixture("build"),
      runtimeKind: "opencode",
      workingDirectory: "/repo/task-1",
      status: "running",
    });
    const viewSession = createSession("task-2", "session-qa", {
      sessionAssociation: createWorkflowAssociationFixture("qa", "task-2"),
      runtimeKind: "opencode",
      workingDirectory: "/repo/task-2",
      status: "running",
    });
    const harness = createHookHarness(
      createBaseArgs({
        activeWorkspaceId,
        sessions: [activeSession, viewSession],
        taskIdParam: "task-1",
        sessionExternalIdParam: activeSession.externalSessionId,
        roleFromQuery: "build",
      }),
      { readSessionTodos, runtimeDefinitionsContext: { loadRepoRuntimeCatalog } },
    );

    try {
      await harness.mount();
      await harness.waitFor(
        (latest) =>
          latest.view.selectedSession.runtimeData.modelCatalog?.defaultModelsByProvider.selected ===
          "/repo/task-1",
      );
      expect(loadRepoRuntimeCatalog).toHaveBeenCalledTimes(1);
      expect(loadRepoRuntimeCatalog).toHaveBeenCalledWith({
        runnerId: TEST_RUNNER_ID,
        workspaceId: activeWorkspaceId,
        runtimeKind: "opencode",
        workingDirectory: "/repo/task-1",
      });
      expect(readSessionTodos).not.toHaveBeenCalled();
      loadRepoRuntimeCatalog.mockClear();

      await harness.update(
        createBaseArgs({
          activeWorkspaceId,
          sessions: [activeSession, viewSession],
          taskIdParam: "task-1",
          sessionExternalIdParam: activeSession.externalSessionId,
          roleFromQuery: "build",
          selectionState: taskSelectionFixture("task-2"),
        }),
        { readSessionTodos, runtimeDefinitionsContext: { loadRepoRuntimeCatalog } },
      );
      await harness.waitFor(
        (latest) =>
          latest.view.selectedSession.runtimeData.modelCatalog?.defaultModelsByProvider.selected ===
          "/repo/task-2",
      );

      expect(loadRepoRuntimeCatalog).toHaveBeenCalledTimes(1);
      expect(loadRepoRuntimeCatalog).toHaveBeenCalledWith({
        runnerId: TEST_RUNNER_ID,
        workspaceId: activeWorkspaceId,
        runtimeKind: "opencode",
        workingDirectory: "/repo/task-2",
      });
      expect(readSessionTodos).not.toHaveBeenCalled();
    } finally {
      await harness.unmount();
    }
  });

  test("hides stale query state while workspace restore is pending", async () => {
    const loadRepoRuntimeCatalog = mock(async () => emptyCatalog);
    const readSessionTodos = mock(async () => []);
    const staleSession = createSession("task-1", "session-1", {
      runtimeKind: "opencode",
      workingDirectory: "/repo-a",
      sessionAssociation: createWorkflowAssociationFixture("build"),
      status: "running",
    });
    const harness = createHookHarness(
      createBaseArgs({
        isWorkspaceRestorePending: true,
        sessions: [staleSession],
        taskIdParam: "task-1",
        sessionExternalIdParam: staleSession.externalSessionId,
        roleFromQuery: "build",
      }),
      {
        readSessionTodos,
        runtimeDefinitionsContext: {
          loadRepoRuntimeCatalog,
        },
      },
    );

    try {
      await harness.mount();

      const latest = harness.getLatest();
      expect(latest.routeSessionResolution).toEqual({ kind: "none" });
      expect(latest.view.taskId).toBe("");
      expect(latest.view.selectedTask).toBeNull();
      expect(latest.view.selectedSession.loadedSession).toBeNull();
      expect(loadRepoRuntimeCatalog).toHaveBeenCalledTimes(0);
      expect(readSessionTodos).toHaveBeenCalledTimes(0);
    } finally {
      await harness.unmount();
    }
  });

  test("resolves the conversation from the committed task selection", async () => {
    const sessionTaskOne = createSession("task-1", "session-1", {
      sessionAssociation: createWorkflowAssociationFixture("planner"),
      startedAt: "2026-02-22T12:00:00.000Z",
      status: "running",
    });
    const sessionTaskTwo = createSession("task-2", "session-2", {
      sessionAssociation: createWorkflowAssociationFixture("qa", "task-2"),
      startedAt: "2026-02-22T13:00:00.000Z",
      status: "running",
    });

    const harness = createHookHarness(
      createBaseArgs({
        activeWorkspaceId,
        sessions: [sessionTaskOne, sessionTaskTwo],
        taskIdParam: "task-1",
      }),
    );

    try {
      await harness.mount();
      expect(harness.getLatest().view.selectedSession.loadedSession?.externalSessionId).toBe(
        "session-1",
      );

      await harness.update(
        createBaseArgs({
          activeWorkspaceId,
          sessions: [sessionTaskOne, sessionTaskTwo],
          taskIdParam: "task-1",
          selectionState: taskSelectionFixture("task-2"),
        }),
      );

      const latest = harness.getLatest();
      expect(latest.view.taskId).toBe("task-2");
      expect(latest.view.selectedSession.loadedSession?.externalSessionId).toBe("session-2");
      expect(latest.view.role).toBe("qa");
      expect(latest.view.launchActionId).toBe("qa_review");
    } finally {
      await harness.unmount();
    }
  });

  test("defaults to build role for open task even when only optional-role session exists", async () => {
    // The default task is open, with an optional spec step and a required build step.
    const specSession = createSession("task-1", "session-spec", {
      sessionAssociation: createWorkflowAssociationFixture("spec"),
      startedAt: "2026-02-22T11:00:00.000Z",
      status: "idle",
    });

    const harness = createHookHarness(
      createBaseArgs({
        activeWorkspaceId,
        sessions: [specSession],
        taskIdParam: "task-1",
      }),
    );

    try {
      await harness.mount();
      const latest = harness.getLatest();

      expect(latest.view.selectedSession.identity).toBeNull();
      expect(latest.view.role).toBe("build");
      expect(latest.view.launchActionId).toBe("build_implementation_start");
    } finally {
      await harness.unmount();
    }
  });

  test("keeps build selected after session navigation settles on a human_review task", async () => {
    const taskOne = createTask("task-1");
    const humanReviewTask = createTaskCardFixture({
      id: "task-2",
      title: "task-2",
      status: "human_review",
    });
    const buildSession = createSession("task-2", "session-build", {
      sessionAssociation: createWorkflowAssociationFixture("build", "task-2"),
      startedAt: "2026-02-22T10:00:00.000Z",
      status: "idle",
    });
    const qaSession = createSession("task-2", "session-qa", {
      sessionAssociation: createWorkflowAssociationFixture("qa", "task-2"),
      startedAt: "2026-02-22T11:00:00.000Z",
      status: "idle",
    });

    const harness = createHookHarness(
      createBaseArgs({
        activeWorkspaceId,
        tasks: [taskOne, humanReviewTask],
        sessions: [buildSession, qaSession],
        taskIdParam: "task-1",
        sessionExternalIdParam: null,
      }),
    );

    try {
      await harness.mount();

      await harness.update(
        createBaseArgs({
          activeWorkspaceId,
          tasks: [taskOne, humanReviewTask],
          sessions: [buildSession, qaSession],
          taskIdParam: "task-1",
          sessionExternalIdParam: null,
          selectionState: taskSelectionFixture("task-2"),
        }),
      );

      expect(harness.getLatest().view.taskId).toBe("task-2");
      expect(harness.getLatest().view.selectedSession.loadedSession?.externalSessionId).toBe(
        "session-build",
      );
      expect(harness.getLatest().view.role).toBe("build");

      await harness.update(
        createBaseArgs({
          activeWorkspaceId,
          tasks: [taskOne, humanReviewTask],
          sessions: [buildSession, qaSession],
          taskIdParam: "task-2",
          sessionExternalIdParam: null,
        }),
      );

      expect(harness.getLatest().view.taskId).toBe("task-2");
      expect(harness.getLatest().view.selectedSession.loadedSession?.externalSessionId).toBe(
        "session-build",
      );
      expect(harness.getLatest().view.role).toBe("build");
      expect(harness.getLatest().view.launchActionId).toBe("build_after_human_request_changes");
    } finally {
      await harness.unmount();
    }
  });
});
