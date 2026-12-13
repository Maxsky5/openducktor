import "../../test-support/dom-environment";
import { describe, expect, mock, test } from "bun:test";
import {
  CODEX_RUNTIME_DESCRIPTOR,
  DEFAULT_AGENT_RUNTIMES,
  OPENCODE_RUNTIME_DESCRIPTOR,
} from "@openducktor/contracts";
import type { AgentModelCatalog, AgentRuntimeCatalog } from "@openducktor/core";
import type { PropsWithChildren, ReactElement } from "react";
import {
  RuntimeDefinitionsContext,
  type RuntimeDefinitionsContextValue,
} from "../../app-state/app-state-contexts";
import { ClientConnectionProvider } from "../../connection/client-connection-react";
import { runtimeCatalogQueryKeys } from "../../queries/runtime-catalog";
import { HostRuntimeStatusContext } from "../../sessions/session-contexts";
import { createHookHarness } from "../../test-support/react-hook-harness";
import {
  createHostMcpBridgeStatusFixture,
  createHostRuntimeStatusContextValue,
  createHostRuntimeStatusFixture,
  createRuntimeCatalogFixture,
} from "../../test-support/shared-test-fixtures";
import { createTestClientConnection } from "../../test-support/test-client-connection";
import { useWorkspaceSessionCreateModel } from "./use-workspace-session-create-model";
import { TEST_RUNNER_ID, testWorkspaceCheckout } from "../../test-support/runner-fixture";

const catalog: AgentModelCatalog = {
  models: [
    {
      id: "openai/gpt-5",
      providerId: "openai",
      providerName: "OpenAI",
      modelId: "gpt-5",
      modelName: "GPT 5",
      variants: ["low"],
    },
  ],
  defaultModelsByProvider: {},
};

const runtimeRef = {
  runnerId: TEST_RUNNER_ID,
  workspaceId: "workspace-1",
  runtimeKind: "opencode" as const,
  workingDirectory: "/repo",
};

const definitionsWith = (
  loadRepoRuntimeCatalog: RuntimeDefinitionsContextValue["loadRepoRuntimeCatalog"],
): RuntimeDefinitionsContextValue => ({
  runtimeDefinitions: [OPENCODE_RUNTIME_DESCRIPTOR],
  availableRuntimeDefinitions: [OPENCODE_RUNTIME_DESCRIPTOR],
  agentRuntimes: DEFAULT_AGENT_RUNTIMES,
  isLoadingRuntimeDefinitions: false,
  runtimeDefinitionsError: null,
  refreshRuntimeDefinitions: async () => [OPENCODE_RUNTIME_DESCRIPTOR],
  isLoadingRuntimeSettings: false,
  runtimeSettingsError: null,
  hasRuntimeSettingsSnapshot: true,
  refreshRuntimeSettings: async () => {},
  loadRepoRuntimeCatalog,
  loadRepoRuntimeFileSearch: async () => [],
});

const renderCreateModel = (
  definitions: RuntimeDefinitionsContextValue,
  defaultSelection: Parameters<typeof useWorkspaceSessionCreateModel>[1],
  connection = createTestClientConnection(),
  runtimeStatus = createHostRuntimeStatusContextValue(),
) => {
  const Wrapper = ({ children }: PropsWithChildren): ReactElement => (
    <ClientConnectionProvider connection={connection}>
      <RuntimeDefinitionsContext value={definitions}>
        <HostRuntimeStatusContext value={runtimeStatus}>{children}</HostRuntimeStatusContext>
      </RuntimeDefinitionsContext>
    </ClientConnectionProvider>
  );
  return createHookHarness(
    () => useWorkspaceSessionCreateModel(testWorkspaceCheckout("/repo"), defaultSelection),
    undefined,
    {
      wrapper: Wrapper,
    },
  );
};

describe("useWorkspaceSessionCreateModel", () => {
  test.each([null, { runtimeKind: "opencode", providerId: "openai", modelId: "gpt-5" }] as const)(
    "shows ready model choices while another runtime loads with default %j",
    async (defaultSelection) => {
      const connection = createTestClientConnection();
      connection.queryClient.setQueryData(
        runtimeCatalogQueryKeys.catalog(runtimeRef),
        createRuntimeCatalogFixture({ models: catalog }),
      );
      const other = Promise.withResolvers<AgentRuntimeCatalog>();
      const definitions = definitionsWith(async () => other.promise);
      definitions.availableRuntimeDefinitions.push(CODEX_RUNTIME_DESCRIPTOR);
      const harness = renderCreateModel(definitions, defaultSelection, connection);
      try {
        await harness.mount();
        expect(harness.getLatest().runtimes[0]?.resource.status).toBe("ready");
        expect(harness.getLatest().resources[1]?.isLoading).toBe(true);
        expect(harness.getLatest().isLoading).toBe(false);
      } finally {
        other.resolve(createRuntimeCatalogFixture({ models: catalog }));
        await harness.unmount();
      }
    },
  );

  test("allows a model choice while a stale catalog refreshes", async () => {
    const runtimeCatalog = createRuntimeCatalogFixture({ models: catalog });
    const connection = createTestClientConnection();
    connection.queryClient.setQueryData(
      runtimeCatalogQueryKeys.catalog(runtimeRef),
      runtimeCatalog,
      {
        updatedAt: 0,
      },
    );
    const refresh = Promise.withResolvers<AgentRuntimeCatalog>();
    const loadRuntimeCatalog = mock(async () => refresh.promise);
    const harness = renderCreateModel(definitionsWith(loadRuntimeCatalog), null, connection);
    try {
      await harness.mount();
      await harness.waitFor(
        (state) =>
          loadRuntimeCatalog.mock.calls.length > 0 &&
          state.runtimes[0]?.resource.status === "ready",
      );
      expect(loadRuntimeCatalog).toHaveBeenCalledWith(runtimeRef);
      expect(harness.getLatest().isLoading).toBe(false);
      expect(harness.getLatest().changed).toBe(false);
      await harness.run((state) =>
        state.selectModel({ runtimeKind: "opencode", providerId: "openai", modelId: "gpt-5" }),
      );
      expect(harness.getLatest().selection?.modelId).toBe("gpt-5");
      expect(harness.getLatest().changed).toBe(true);
    } finally {
      refresh.resolve(runtimeCatalog);
      await harness.unmount();
    }
  });

  test("starts from the repository Default Model when its catalog is ready", async () => {
    const runtimeCatalog = createRuntimeCatalogFixture({ models: catalog });
    const pending = Promise.withResolvers<AgentRuntimeCatalog>();
    const harness = renderCreateModel(
      definitionsWith(async () => pending.promise),
      { runtimeKind: "opencode", providerId: "openai", modelId: "gpt-5" },
    );
    try {
      await harness.mount();
      expect(harness.getLatest().isLoading).toBe(true);
      await harness.run(() => pending.resolve(runtimeCatalog));
      await harness.waitFor((state) => state.selection?.modelId === "gpt-5");
      expect(harness.getLatest().selection).toEqual({
        runtimeKind: "opencode",
        providerId: "openai",
        modelId: "gpt-5",
        variant: "low",
      });
      expect(harness.getLatest().changed).toBe(false);
    } finally {
      await harness.unmount();
    }
  });

  test("has no model when the Default Model runtime is unavailable", async () => {
    const harness = renderCreateModel(
      definitionsWith(async () => {
        throw new Error("Catalog load must not run for an unavailable runtime.");
      }),
      { runtimeKind: "claude", providerId: "openai", modelId: "gpt-5" },
    );
    try {
      await harness.mount();
      await harness.waitFor((state) => state.isLoading === false);
      expect(harness.getLatest().selection).toBeNull();
      expect(harness.getLatest().runtimeKind).toBeNull();
    } finally {
      await harness.unmount();
    }
  });

  test("lists no runtime profile that the user disabled after its stop failed", async () => {
    const definitions = definitionsWith(async () =>
      createRuntimeCatalogFixture({ models: catalog }),
    );
    definitions.availableRuntimeDefinitions.push(CODEX_RUNTIME_DESCRIPTOR);
    const disabledCodex = createHostRuntimeStatusFixture({
      kind: "codex",
      enabled: false,
      state: "error",
    });
    const runtimeStatus = createHostRuntimeStatusContextValue({
      snapshot: {
        hostInstanceId: "host-1",
        runtimes: [createHostRuntimeStatusFixture({ kind: "opencode" }), disabledCodex],
        runtimeProfiles: [
          {
            id: "opencode",
            runtimeKind: "opencode",
            name: "OpenCode",
            removed: false,
            revision: 1,
            status: createHostRuntimeStatusFixture({ kind: "opencode" }),
          },
          {
            id: "codex",
            runtimeKind: "codex",
            name: "Codex",
            removed: false,
            revision: 1,
            status: disabledCodex,
          },
        ],
        mcpBridge: createHostMcpBridgeStatusFixture(),
      },
    });
    const harness = renderCreateModel(
      definitions,
      null,
      createTestClientConnection(),
      runtimeStatus,
    );
    try {
      await harness.mount();
      expect(harness.getLatest().runtimes.map((runtime) => runtime.descriptor.kind)).toEqual([
        "opencode",
      ]);
    } finally {
      await harness.unmount();
    }
  });
});
