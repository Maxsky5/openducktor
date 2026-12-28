import "../../../test-support/dom-environment";
import { describe, expect, mock, test } from "bun:test";
import {
  CODEX_RUNTIME_DESCRIPTOR,
  OPENCODE_RUNTIME_DESCRIPTOR,
  type RuntimeDescriptor,
} from "@openducktor/contracts";
import type {
  AgentModelCatalog,
  AgentRuntimeCatalog,
  AgentSessionTodoItem,
} from "@openducktor/core";
import type { HostClient } from "@openducktor/host-client";
import { useQueryClient } from "@tanstack/react-query";
import { createElement, type PropsWithChildren, useState } from "react";
import { ClientConnectionProvider } from "../../../connection/client-connection-react";
import { HostRuntimeStatusContext } from "../../session-contexts";
import { createTestClientConnection } from "../../../test-support/test-client-connection";
import { runtimeCatalogQueryKeys } from "../../../queries/runtime-catalog";
import { unfilteredRepoTaskDataQueryOptions } from "../../../queries/tasks";
import { useRuntimeModelCatalogs } from "../../../queries/use-runtime-model-catalogs";
import { settingsSnapshotQueryOptions } from "../../../queries/workspace";
import { createHookHarness } from "../../../test-support/react-hook-harness";
import {
  createHostRuntimeStatusContextValue,
  createSettingsSnapshotFixture,
  createWireTaskCardFixture,
} from "../../../test-support/shared-test-fixtures";
import type { AgentSessionIdentity, AgentSessionState } from "../../../types/agent-orchestrator";
import { createSessionMessagesState } from "../support/messages";
import { useSessionRuntimeData } from "./use-session-runtime-data";
import { TEST_RUNNER_ID } from "../../../test-support/runner-fixture";

const cloneRuntimeDescriptor = (descriptor: RuntimeDescriptor): RuntimeDescriptor =>
  structuredClone(descriptor);

const createRuntimeDefinitions = ({ supportsTodos }: { supportsTodos: boolean }) => {
  const runtimeDefinition = cloneRuntimeDescriptor(OPENCODE_RUNTIME_DESCRIPTOR);
  runtimeDefinition.capabilities.optionalSurfaces.supportsTodos = supportsTodos;
  return [runtimeDefinition];
};

const emptyCatalog: AgentModelCatalog = {
  runtime: OPENCODE_RUNTIME_DESCRIPTOR,
  models: [],
  profiles: [],
  defaultModelsByProvider: {},
};

const availableRuntimeCatalog = (catalog: AgentModelCatalog): AgentRuntimeCatalog => ({
  models: { status: "available", catalog },
});

const todoFixture: AgentSessionTodoItem = {
  id: "todo-1",
  content: "Do it",
  status: "pending",
  priority: "high",
};

const sessionIdentity = (overrides: Partial<AgentSessionIdentity> = {}): AgentSessionIdentity => ({
  runnerId: TEST_RUNNER_ID,
  externalSessionId: "external-1",
  runtimeKind: "opencode",
  workingDirectory: "/repo",
  ...overrides,
});

const sessionState = (overrides: Partial<AgentSessionState> = {}): AgentSessionState => {
  const identity = sessionIdentity(overrides);
  return {
    ...identity,
    sessionAssociation: {
      kind: "workflow",
      workspaceId: "workspace-1",
      taskId: "task-1",
      role: "build",
    },
    status: "idle",
    runtimeStatusMessage: null,
    startedAt: "2026-06-12T08:00:00.000Z",
    livePresence: "unobserved",
    historyLoadState: "loaded",
    messages: createSessionMessagesState(identity.externalSessionId),
    contextUsage: null,
    pendingApprovals: [],
    pendingQuestions: [],
    selectedModel: null,
    ...overrides,
  };
};

const identityTarget = (identity = sessionIdentity()) => ({
  identity,
  sessionAssociation: { kind: "unbound" as const },
  selectedModel: null,
});

const sessionTarget = (state = sessionState()) => ({
  identity: sessionIdentity(state),
  sessionAssociation: state.sessionAssociation,
  selectedModel: state.selectedModel,
});

const readyRuntimeStatus = createHostRuntimeStatusContextValue();

// Each mount gets its own connection, so each test has an isolated query cache and host fake.
const createWrapper = (client: Partial<HostClient> = {}) =>
  function Wrapper({ children }: PropsWithChildren) {
    const [connection] = useState(() =>
      createTestClientConnection({
        client: {
          tasksListAll: async () => [createWireTaskCardFixture({ id: "task-1" })],
          ...client,
        },
      }),
    );
    return createElement(
      ClientConnectionProvider,
      { connection },
      createElement(HostRuntimeStatusContext.Provider, { value: readyRuntimeStatus }, children),
    );
  };

const wrapper = createWrapper();

const useSessionRuntimeDataWithQueryClient = (
  args: Parameters<typeof useSessionRuntimeData>[0],
) => ({
  runtimeData: useSessionRuntimeData(args),
  queryClient: useQueryClient(),
});

describe("useSessionRuntimeData", () => {
  test("returns empty runtime data without a selected session", async () => {
    const loadRuntimeCatalog = mock(async () => {
      throw new Error("model catalog should not be queried");
    });
    const readSessionTodos = mock(async () => {
      throw new Error("todos should not be queried");
    });
    const harness = createHookHarness(
      useSessionRuntimeData,
      {
        workspaceId: "workspace-1",
        selectedSession: null,
        runtimeDefinitions: createRuntimeDefinitions({ supportsTodos: true }),
        runtimeReadinessState: "ready",
        loadRuntimeCatalog,
        readSessionTodos,
      },
      { wrapper },
    );

    try {
      await harness.mount();

      expect(loadRuntimeCatalog).not.toHaveBeenCalled();
      expect(readSessionTodos).not.toHaveBeenCalled();
      expect(harness.getLatest()).toEqual({
        modelCatalog: null,
        todos: [],
        isLoadingModelCatalog: false,
        catalogError: null,
        todosError: null,
        runtimePolicyError: null,
        contextError: null,
      });
    } finally {
      await harness.unmount();
    }
  });

  test("does not query session todos when the runtime does not support todos", async () => {
    const loadRuntimeCatalog = mock(() => new Promise<AgentRuntimeCatalog>(() => {}));
    const readSessionTodos = mock(async () => {
      throw new Error("todos should not be queried");
    });
    const harness = createHookHarness(
      useSessionRuntimeData,
      {
        workspaceId: "workspace-1",
        selectedSession: sessionTarget(),
        runtimeDefinitions: createRuntimeDefinitions({ supportsTodos: false }),
        runtimeReadinessState: "ready",
        loadRuntimeCatalog,
        readSessionTodos,
      },
      { wrapper },
    );

    try {
      await harness.mount();

      expect(readSessionTodos).not.toHaveBeenCalled();
      expect(harness.getLatest().todos).toEqual([]);
      expect(harness.getLatest()).toEqual(
        expect.objectContaining({
          catalogError: null,
          todosError: null,
          runtimePolicyError: null,
          contextError: null,
        }),
      );
    } finally {
      await harness.unmount();
    }
  });

  test("waits for runtime readiness before reading session runtime data", async () => {
    const loadRuntimeCatalog = mock(async () => {
      throw new Error("model catalog should not be queried");
    });
    const readSessionTodos = mock(async () => {
      throw new Error("todos should not be queried");
    });
    const harness = createHookHarness(
      useSessionRuntimeData,
      {
        workspaceId: "workspace-1",
        selectedSession: sessionTarget(),
        runtimeDefinitions: createRuntimeDefinitions({ supportsTodos: true }),
        runtimeReadinessState: "checking",
        loadRuntimeCatalog,
        readSessionTodos,
      },
      { wrapper },
    );

    try {
      await harness.mount();

      expect(loadRuntimeCatalog).not.toHaveBeenCalled();
      expect(readSessionTodos).not.toHaveBeenCalled();
      expect(harness.getLatest()).toEqual({
        modelCatalog: null,
        todos: [],
        isLoadingModelCatalog: false,
        catalogError: null,
        todosError: null,
        runtimePolicyError: null,
        contextError: null,
      });
    } finally {
      await harness.unmount();
    }
  });

  test("keeps cached selected-session runtime data while runtime readiness drops", async () => {
    const loadRuntimeCatalog = mock(async () =>
      availableRuntimeCatalog(structuredClone(emptyCatalog)),
    );
    const readSessionTodos = mock(async () => [structuredClone(todoFixture)]);
    const readyProps: Parameters<typeof useSessionRuntimeData>[0] = {
      workspaceId: "workspace-1",
      selectedSession: sessionTarget(),
      runtimeDefinitions: createRuntimeDefinitions({ supportsTodos: true }),
      runtimeReadinessState: "ready",
      loadRuntimeCatalog,
      readSessionTodos,
    };
    const harness = createHookHarness(useSessionRuntimeData, readyProps, { wrapper });

    try {
      await harness.mount();
      await harness.waitFor((latest) => latest.todos.length === 1, 1_000);
      expect(harness.getLatest().todos).toEqual([todoFixture]);

      await harness.update({
        ...readyProps,
        runtimeReadinessState: "checking",
      });

      expect(loadRuntimeCatalog).toHaveBeenCalledTimes(1);
      expect(readSessionTodos).toHaveBeenCalledTimes(1);
      expect(harness.getLatest().modelCatalog).toEqual(emptyCatalog);
      expect(harness.getLatest().todos).toEqual([todoFixture]);
      expect(harness.getLatest().isLoadingModelCatalog).toBe(false);
      expect(harness.getLatest()).toEqual(
        expect.objectContaining({
          catalogError: null,
          todosError: null,
          runtimePolicyError: null,
          contextError: null,
        }),
      );
    } finally {
      await harness.unmount();
    }
  });

  test("refreshes the selected-session catalog when runtime readiness returns", async () => {
    const loadRuntimeCatalog = mock(async () => availableRuntimeCatalog(emptyCatalog));
    const readyProps: Parameters<typeof useSessionRuntimeData>[0] = {
      workspaceId: "workspace-1",
      selectedSession: sessionTarget(),
      runtimeDefinitions: createRuntimeDefinitions({ supportsTodos: false }),
      runtimeReadinessState: "ready",
      loadRuntimeCatalog,
      readSessionTodos: mock(async () => []),
    };
    const harness = createHookHarness(useSessionRuntimeDataWithQueryClient, readyProps, {
      wrapper,
    });

    try {
      await harness.mount();
      await harness.waitFor((latest) => latest.runtimeData.modelCatalog !== null, 2000);

      await harness.update({
        ...readyProps,
        runtimeReadinessState: "checking",
      });
      await harness.run(({ queryClient }) =>
        queryClient.invalidateQueries({
          queryKey: runtimeCatalogQueryKeys.catalog({
            runnerId: TEST_RUNNER_ID,
            workspaceId: "workspace-1",
            runtimeKind: "opencode",
            workingDirectory: "/repo",
          }),
          exact: true,
        }),
      );
      expect(loadRuntimeCatalog).toHaveBeenCalledTimes(1);

      await harness.update({
        ...readyProps,
        runtimeReadinessState: "ready",
      });
      await harness.waitFor(() => loadRuntimeCatalog.mock.calls.length === 2, 2000);
      expect(loadRuntimeCatalog).toHaveBeenCalledTimes(2);
      expect(harness.getLatest().runtimeData.catalogError).toBeNull();
    } finally {
      await harness.unmount();
    }
  });

  test("reads todos from selected-session identity without waiting for hydrated history", async () => {
    const loadRuntimeCatalog = mock(async () => availableRuntimeCatalog(emptyCatalog));
    const readSessionTodos = mock(async () => [todoFixture]);
    const harness = createHookHarness(
      useSessionRuntimeData,
      {
        runnerId: TEST_RUNNER_ID,
        workspaceId: "workspace-1",
        selectedSession: sessionTarget(),
        runtimeDefinitions: createRuntimeDefinitions({ supportsTodos: true }),
        runtimeReadinessState: "ready" as const,
        loadRuntimeCatalog,
        readSessionTodos,
      },
      { wrapper },
    );

    try {
      await harness.mount();
      await harness.waitFor((latest) => latest.todos.length === 1);

      expect(readSessionTodos).toHaveBeenCalledTimes(1);
      expect(readSessionTodos).toHaveBeenCalledWith({
        externalSessionId: "external-1",
        runnerId: TEST_RUNNER_ID,
        workspaceId: "workspace-1",
        runtimeKind: "opencode",
        runtimePolicy: { kind: "opencode" },
        sessionScope: {
          kind: "workflow",
          workspaceId: "workspace-1",
          taskId: "task-1",
          role: "build",
        },
        workingDirectory: "/repo",
      });
      expect(harness.getLatest().todos).toEqual([todoFixture]);
    } finally {
      await harness.unmount();
    }
  });

  test("keeps a cached selected-session catalog without loading during a background refresh", async () => {
    let resolveSuccessfulRefresh: ((catalog: AgentRuntimeCatalog) => void) | undefined;
    const successfulRefresh = new Promise<AgentRuntimeCatalog>((resolve) => {
      resolveSuccessfulRefresh = resolve;
    });
    const refreshedCatalog: AgentModelCatalog = {
      ...emptyCatalog,
      models: [
        {
          id: "openai/gpt-5",
          providerId: "openai",
          providerName: "OpenAI",
          modelId: "gpt-5",
          modelName: "GPT 5",
          variants: [],
        },
      ],
    };
    const catalogRequests = [
      Promise.resolve(availableRuntimeCatalog(emptyCatalog)),
      successfulRefresh,
    ];
    const loadRuntimeCatalog = mock(() => {
      const request = catalogRequests.shift();
      if (!request) {
        throw new Error("unexpected model catalog request");
      }
      return request;
    });
    const readSessionTodos = mock(async () => []);
    const harness = createHookHarness(
      useSessionRuntimeDataWithQueryClient,
      {
        workspaceId: "workspace-1",
        selectedSession: sessionTarget(),
        runtimeDefinitions: createRuntimeDefinitions({ supportsTodos: false }),
        runtimeReadinessState: "ready",
        loadRuntimeCatalog,
        readSessionTodos,
      },
      { wrapper },
    );

    try {
      await harness.mount();
      await harness.waitFor((latest) => latest.runtimeData.modelCatalog === emptyCatalog);

      await harness.run(({ queryClient }) => {
        void queryClient.invalidateQueries({
          queryKey: runtimeCatalogQueryKeys.catalog({
            runnerId: TEST_RUNNER_ID,
            workspaceId: "workspace-1",
            runtimeKind: "opencode",
            workingDirectory: "/repo",
          }),
          exact: true,
        });
      });
      await harness.waitFor(() => loadRuntimeCatalog.mock.calls.length === 2);
      expect(
        harness.getLatest().queryClient.isFetching({
          queryKey: runtimeCatalogQueryKeys.catalog({
            runnerId: TEST_RUNNER_ID,
            workspaceId: "workspace-1",
            runtimeKind: "opencode",
            workingDirectory: "/repo",
          }),
          exact: true,
        }),
      ).toBe(1);
      expect(harness.getLatest().runtimeData).toEqual(
        expect.objectContaining({
          modelCatalog: emptyCatalog,
          isLoadingModelCatalog: false,
          catalogError: null,
        }),
      );

      resolveSuccessfulRefresh?.(availableRuntimeCatalog(refreshedCatalog));
      await harness.waitFor(
        (latest) =>
          latest.runtimeData.modelCatalog?.models[0]?.modelId === "gpt-5" &&
          !latest.runtimeData.isLoadingModelCatalog,
      );
    } finally {
      await harness.unmount();
    }
  });

  test("keeps the cached selected-session catalog and reports a failed background refresh", async () => {
    let rejectRefresh: ((reason: Error) => void) | undefined;
    const failedRefresh = new Promise<AgentRuntimeCatalog>((_resolve, reject) => {
      rejectRefresh = reject;
    });
    const catalogRequests = [Promise.resolve(availableRuntimeCatalog(emptyCatalog)), failedRefresh];
    const loadRuntimeCatalog = mock(() => {
      const request = catalogRequests.shift();
      if (!request) {
        throw new Error("unexpected model catalog request");
      }
      return request;
    });
    const harness = createHookHarness(
      useSessionRuntimeDataWithQueryClient,
      {
        workspaceId: "workspace-1",
        selectedSession: sessionTarget(),
        runtimeDefinitions: createRuntimeDefinitions({ supportsTodos: false }),
        runtimeReadinessState: "ready",
        loadRuntimeCatalog,
        readSessionTodos: mock(async () => []),
      },
      { wrapper },
    );

    try {
      await harness.mount();
      await harness.waitFor((latest) => latest.runtimeData.modelCatalog === emptyCatalog);
      await harness.run(({ queryClient }) => {
        void queryClient.invalidateQueries({
          queryKey: runtimeCatalogQueryKeys.catalog({
            runnerId: TEST_RUNNER_ID,
            workspaceId: "workspace-1",
            runtimeKind: "opencode",
            workingDirectory: "/repo",
          }),
          exact: true,
        });
      });
      await harness.waitFor(() => loadRuntimeCatalog.mock.calls.length === 2);
      expect(harness.getLatest().runtimeData).toEqual(
        expect.objectContaining({ isLoadingModelCatalog: false, catalogError: null }),
      );

      rejectRefresh?.(new Error("Catalog refresh failed"));
      await harness.waitFor(
        (latest) => latest.runtimeData.catalogError === "Catalog refresh failed",
      );
      expect(harness.getLatest().runtimeData).toEqual(
        expect.objectContaining({
          modelCatalog: emptyCatalog,
          isLoadingModelCatalog: false,
          catalogError: "Catalog refresh failed",
        }),
      );
    } finally {
      await harness.unmount();
    }
  });

  test("keeps the cached selected-session catalog when a refresh returns failed models", async () => {
    const catalogRequests: AgentRuntimeCatalog[] = [
      availableRuntimeCatalog(emptyCatalog),
      { models: { status: "failed", message: "Model list failed" } },
    ];
    const loadRuntimeCatalog = mock(async () => {
      const request = catalogRequests.shift();
      if (!request) {
        throw new Error("unexpected model catalog request");
      }
      return request;
    });
    const harness = createHookHarness(
      useSessionRuntimeDataWithQueryClient,
      {
        workspaceId: "workspace-1",
        selectedSession: sessionTarget(),
        runtimeDefinitions: createRuntimeDefinitions({ supportsTodos: false }),
        runtimeReadinessState: "ready",
        loadRuntimeCatalog,
        readSessionTodos: mock(async () => []),
      },
      { wrapper },
    );

    try {
      await harness.mount();
      await harness.waitFor((latest) => latest.runtimeData.modelCatalog === emptyCatalog);
      await harness.run(({ queryClient }) =>
        queryClient.invalidateQueries({
          queryKey: runtimeCatalogQueryKeys.catalog({
            runnerId: TEST_RUNNER_ID,
            workspaceId: "workspace-1",
            runtimeKind: "opencode",
            workingDirectory: "/repo",
          }),
          exact: true,
        }),
      );
      await harness.waitFor((latest) => latest.runtimeData.catalogError === "Model list failed");

      expect(harness.getLatest().runtimeData).toEqual(
        expect.objectContaining({ modelCatalog: emptyCatalog, isLoadingModelCatalog: false }),
      );
    } finally {
      await harness.unmount();
    }
  });

  test("keeps the repo catalog readable while the model picker skips its own catalogs", async () => {
    const loadRuntimeCatalog = mock(async () => availableRuntimeCatalog(emptyCatalog));
    const useSessionChatRuntimeDataAndPicker = (
      args: Parameters<typeof useSessionRuntimeData>[0],
    ) => ({
      ...useSessionRuntimeDataWithQueryClient(args),
      pickerResources: useRuntimeModelCatalogs({
        checkout: args.workspaceId
          ? { runnerId: TEST_RUNNER_ID, workspaceId: args.workspaceId, repoPath: "/repo" }
          : null,
        runtimeKinds: ["opencode"] as const,
        enabledRuntimeKinds: [] as const,
        loadRuntimeCatalog: args.loadRuntimeCatalog,
      }).resources,
    });
    const harness = createHookHarness(
      useSessionChatRuntimeDataAndPicker,
      {
        workspaceId: "workspace-1",
        selectedSession: sessionTarget(),
        runtimeDefinitions: createRuntimeDefinitions({ supportsTodos: false }),
        runtimeReadinessState: "ready",
        loadRuntimeCatalog,
        readSessionTodos: mock(async () => []),
      },
      { wrapper },
    );

    try {
      await harness.mount();
      await harness.waitFor((latest) => latest.runtimeData.modelCatalog !== null, 2000);

      await harness.run(({ queryClient }) =>
        queryClient.invalidateQueries({
          queryKey: runtimeCatalogQueryKeys.catalog({
            runnerId: TEST_RUNNER_ID,
            workspaceId: "workspace-1",
            runtimeKind: "opencode",
            workingDirectory: "/repo",
          }),
          exact: true,
        }),
      );

      expect(loadRuntimeCatalog).toHaveBeenCalledTimes(2);
      expect(harness.getLatest().runtimeData).toEqual(
        expect.objectContaining({
          modelCatalog: emptyCatalog,
          catalogError: null,
        }),
      );
      expect(harness.getLatest().pickerResources[0]).toEqual(
        expect.objectContaining({
          catalog: emptyCatalog,
          error: null,
        }),
      );
    } finally {
      await harness.unmount();
    }
  });

  test("keeps a valid model catalog when the session todos read fails", async () => {
    const loadRuntimeCatalog = mock(async () => availableRuntimeCatalog(emptyCatalog));
    const readSessionTodos = mock(async () => {
      throw new Error("Session todos unavailable");
    });
    const harness = createHookHarness(
      useSessionRuntimeData,
      {
        workspaceId: "workspace-1",
        selectedSession: sessionTarget(),
        runtimeDefinitions: createRuntimeDefinitions({ supportsTodos: true }),
        runtimeReadinessState: "ready",
        loadRuntimeCatalog,
        readSessionTodos,
      },
      { wrapper },
    );

    try {
      await harness.mount();
      await harness.waitFor(
        (latest) => latest.modelCatalog !== null && latest.todosError !== null,
        2000,
      );

      expect(harness.getLatest()).toEqual(
        expect.objectContaining({
          modelCatalog: emptyCatalog,
          catalogError: null,
          todosError: "Session todos unavailable",
          runtimePolicyError: null,
          contextError: null,
        }),
      );
    } finally {
      await harness.unmount();
    }
  });

  test("keeps a valid Codex model catalog when runtime policy settings fail", async () => {
    const settingsWrapper = createWrapper({
      workspaceGetSettingsSnapshot: mock(async () => {
        throw new Error("Runtime policy settings unavailable");
      }),
    });
    const codexCatalog: AgentModelCatalog = {
      ...emptyCatalog,
      runtime: CODEX_RUNTIME_DESCRIPTOR,
    };
    const loadRuntimeCatalog = mock(async () => availableRuntimeCatalog(codexCatalog));
    const readSessionTodos = mock(async () => []);
    const harness = createHookHarness(
      useSessionRuntimeData,
      {
        workspaceId: "workspace-1",
        selectedSession: sessionTarget(sessionState({ runtimeKind: "codex" })),
        runtimeDefinitions: [CODEX_RUNTIME_DESCRIPTOR],
        runtimeReadinessState: "ready",
        loadRuntimeCatalog,
        readSessionTodos,
      },
      { wrapper: settingsWrapper },
    );

    try {
      await harness.mount();
      await harness.waitFor(
        (latest) => latest.modelCatalog !== null && latest.runtimePolicyError !== null,
        2000,
      );

      expect(harness.getLatest()).toEqual(
        expect.objectContaining({
          modelCatalog: codexCatalog,
          catalogError: null,
          todosError: null,
          runtimePolicyError: "Runtime policy settings unavailable",
          contextError: null,
        }),
      );
    } finally {
      await harness.unmount();
    }
  });

  test.each([
    { runtime: OPENCODE_RUNTIME_DESCRIPTOR, settingsError: null, taskError: null },
    {
      runtime: CODEX_RUNTIME_DESCRIPTOR,
      settingsError: "Settings unavailable",
      taskError: 'Task "task-2" is unavailable in workspace "workspace-1". Reload its task list.',
    },
  ])(
    "reports cached settings and task failures only to a runtime that needs them: $runtime.kind",
    async ({ runtime, settingsError, taskError }) => {
      const connection = createTestClientConnection({
        client: {
          tasksListAll: async () => [createWireTaskCardFixture({ id: "task-1" })],
          workspaceGetSettingsSnapshot: async () => {
            throw new Error("Settings unavailable");
          },
        },
      });
      const { queryClient } = connection;
      await queryClient.prefetchQuery(settingsSnapshotQueryOptions());
      await queryClient.prefetchQuery(
        unfilteredRepoTaskDataQueryOptions({ workspaceId: "workspace-1" }),
      );
      const props = (taskId: string): Parameters<typeof useSessionRuntimeData>[0] => ({
        workspaceId: "workspace-1",
        selectedSession: sessionTarget(
          sessionState({
            runtimeKind: runtime.kind,
            sessionAssociation: {
              kind: "workflow",
              workspaceId: "workspace-1",
              taskId,
              role: "build",
            },
          }),
        ),
        runtimeDefinitions: [runtime],
        runtimeReadinessState: "checking",
        loadRuntimeCatalog: async () => availableRuntimeCatalog(emptyCatalog),
        readSessionTodos: async () => [],
      });
      const harness = createHookHarness(useSessionRuntimeData, props("task-1"), {
        wrapper: ({ children }: PropsWithChildren) => (
          <ClientConnectionProvider connection={connection}>
            <HostRuntimeStatusContext value={readyRuntimeStatus}>
              {children}
            </HostRuntimeStatusContext>
          </ClientConnectionProvider>
        ),
      });

      try {
        await harness.mount();
        await harness.waitFor((latest) => latest.runtimePolicyError === settingsError, 400);

        await harness.update(props("task-2"));
        await harness.waitFor((latest) => latest.runtimePolicyError === taskError, 400);
      } finally {
        await harness.unmount();
      }
    },
  );

  test.each(["accepted", "failed"] as const)(
    "waits for a fresh Codex send and reads todos after it is %s",
    async (outcome) => {
      const settingsWrapper = createWrapper({
        workspaceGetSettingsSnapshot: mock(async () => createSettingsSnapshotFixture()),
      });
      const starting = sessionState({
        runtimeKind: "codex",
        status: "starting",
        historyLoadState: "loaded",
      });
      const readSessionTodos = mock(async () => [todoFixture]);
      const props: Parameters<typeof useSessionRuntimeData>[0] = {
        workspaceId: "workspace-1",
        selectedSession: sessionTarget(starting),
        sessionState: starting,
        runtimeDefinitions: [CODEX_RUNTIME_DESCRIPTOR],
        runtimeReadinessState: "ready",
        loadRuntimeCatalog: mock(async () =>
          availableRuntimeCatalog({ ...emptyCatalog, runtime: CODEX_RUNTIME_DESCRIPTOR }),
        ),
        readSessionTodos,
      };
      const harness = createHookHarness(useSessionRuntimeData, props, {
        wrapper: settingsWrapper,
      });

      try {
        await harness.mount();
        await harness.waitFor((latest) => latest.modelCatalog !== null);
        expect(readSessionTodos).not.toHaveBeenCalled();

        const sending: AgentSessionState = {
          ...starting,
          status: "running",
          pendingUserMessageStartedAt: 123,
        };
        await harness.update({ ...props, sessionState: sending });
        expect(readSessionTodos).not.toHaveBeenCalled();

        const afterSend: AgentSessionState =
          outcome === "accepted"
            ? {
                ...sending,
                messages: createSessionMessagesState(starting.externalSessionId, [
                  {
                    id: "accepted-kickoff",
                    role: "user",
                    content: "Start the task.",
                    timestamp: "2026-06-12T08:00:01.000Z",
                  },
                ]),
              }
            : { ...sending, status: "idle", pendingUserMessageStartedAt: undefined };
        await harness.update({ ...props, sessionState: afterSend });
        await harness.waitFor((latest) => latest.todos.length === 1);
        expect(readSessionTodos).toHaveBeenCalledTimes(1);
      } finally {
        await harness.unmount();
      }
    },
  );

  test("keeps runtime data stable when the selected session identity object is rebuilt", async () => {
    const loadRuntimeCatalog = mock(async () => availableRuntimeCatalog(emptyCatalog));
    const readSessionTodos = mock(async () => [todoFixture]);
    const props: Parameters<typeof useSessionRuntimeData>[0] = {
      workspaceId: "workspace-1",
      selectedSession: sessionTarget(),
      runtimeDefinitions: createRuntimeDefinitions({ supportsTodos: true }),
      runtimeReadinessState: "ready",
      loadRuntimeCatalog,
      readSessionTodos,
    };
    const harness = createHookHarness(useSessionRuntimeData, props, { wrapper });

    try {
      await harness.mount();
      await harness.waitFor((latest) => latest.modelCatalog !== null && latest.todos.length === 1);
      const runtimeData = harness.getLatest();

      await harness.update({
        ...props,
        selectedSession: sessionTarget(),
      });

      expect(loadRuntimeCatalog).toHaveBeenCalledTimes(1);
      expect(readSessionTodos).toHaveBeenCalledTimes(1);
      expect(harness.getLatest()).toBe(runtimeData);
    } finally {
      await harness.unmount();
    }
  });

  test("keeps the cached catalog when the selected session changes in the same directory", async () => {
    const loadRuntimeCatalog = mock(async () => availableRuntimeCatalog(emptyCatalog));
    const readSessionTodos = mock(async () => [todoFixture]);
    const props: Parameters<typeof useSessionRuntimeData>[0] = {
      workspaceId: "workspace-1",
      selectedSession: sessionTarget(),
      runtimeDefinitions: createRuntimeDefinitions({ supportsTodos: true }),
      runtimeReadinessState: "ready",
      loadRuntimeCatalog,
      readSessionTodos,
    };
    const harness = createHookHarness(useSessionRuntimeData, props, { wrapper });

    try {
      await harness.mount();
      await harness.waitFor((latest) => latest.modelCatalog !== null && latest.todos.length === 1);

      await harness.update({
        ...props,
        selectedSession: sessionTarget(sessionState({ externalSessionId: "external-2" })),
      });

      await harness.waitFor(() => readSessionTodos.mock.calls.length === 2);
      expect(loadRuntimeCatalog).toHaveBeenCalledTimes(1);
      expect(readSessionTodos).toHaveBeenCalledTimes(2);
      expect(harness.getLatest().modelCatalog).toEqual(emptyCatalog);
    } finally {
      await harness.unmount();
    }
  });

  test("reports a missing workspace without querying runtime data", async () => {
    const loadRuntimeCatalog = mock(async () => availableRuntimeCatalog(emptyCatalog));
    const readSessionTodos = mock(async () => [todoFixture]);
    const harness = createHookHarness(
      useSessionRuntimeData,
      {
        workspaceId: null,
        selectedSession: identityTarget(),
        runtimeDefinitions: createRuntimeDefinitions({ supportsTodos: true }),
        runtimeReadinessState: "ready",
        loadRuntimeCatalog,
        readSessionTodos,
      },
      { wrapper },
    );

    try {
      await harness.mount();

      expect(loadRuntimeCatalog).not.toHaveBeenCalled();
      expect(readSessionTodos).not.toHaveBeenCalled();
      expect(harness.getLatest().contextError).toBe(
        "A workspace is required to read selected session runtime data.",
      );
    } finally {
      await harness.unmount();
    }
  });

  test("fails fast on invalid selected session runtime context", async () => {
    const loadRuntimeCatalog = mock(async () => availableRuntimeCatalog(emptyCatalog));
    const readSessionTodos = mock(async () => [todoFixture]);
    const harness = createHookHarness(
      useSessionRuntimeData,
      {
        workspaceId: "workspace-1",
        selectedSession: sessionTarget(sessionState({ workingDirectory: "" })),
        runtimeDefinitions: createRuntimeDefinitions({ supportsTodos: true }),
        runtimeReadinessState: "ready",
        loadRuntimeCatalog,
        readSessionTodos,
      },
      { wrapper },
    );

    await expect(harness.mount()).rejects.toThrow(
      "Session workingDirectory is required to reach session 'external-1'.",
    );
    expect(loadRuntimeCatalog).not.toHaveBeenCalled();
    expect(readSessionTodos).not.toHaveBeenCalled();
  });
});
