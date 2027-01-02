import {
  createRuntimeDefinitionsContextValue,
  createRuntimeHookHarness,
} from "../../test-support/runtime-hook-harness";
import "../../test-support/dom-environment";
import { describe, expect, mock, test } from "bun:test";
import { CODEX_RUNTIME_DESCRIPTOR, OPENCODE_RUNTIME_DESCRIPTOR } from "@openducktor/contracts";
import type {
  AgentModelCatalog,
  AgentModelSelection,
  AgentRuntimeCatalog,
} from "@openducktor/core";
import type { PropsWithChildren, ReactElement } from "react";
import { useState } from "react";
import {
  RuntimeDefinitionsContext,
  type RuntimeDefinitionsContextValue,
} from "../../app-state/app-state-contexts";
import { ClientConnectionProvider } from "../../connection/client-connection-react";
import { runtimeCatalogQueryKeys } from "../../queries/runtime-catalog";
import { HostRuntimeStatusContext } from "../../sessions/session-contexts";
import { createHookHarness } from "../../test-support/react-hook-harness";
import {
  catalogModel,
  createHostMcpBridgeStatusFixture,
  createHostRuntimeStatusContextValue,
  createHostRuntimeStatusFixture,
  createRuntimeCatalogFixture,
} from "../../test-support/shared-test-fixtures";
import { createTestClientConnection } from "../../test-support/test-client-connection";
import { useWorkspaceSessionCreateModel } from "./use-workspace-session-create-model";
import { TEST_RUNNER_ID, testWorkspaceCheckout } from "../../test-support/runner-fixture";
import type { WorkspaceRunnerRef } from "../../workspaces/workspace-runner";

const catalog: AgentModelCatalog = {
  models: [catalogModel("openai", "OpenAI", "gpt-5", "GPT 5", { variants: ["low"] })],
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
): RuntimeDefinitionsContextValue =>
  createRuntimeDefinitionsContextValue({
    runtimeDefinitions: [OPENCODE_RUNTIME_DESCRIPTOR],
    availableRuntimeDefinitions: [OPENCODE_RUNTIME_DESCRIPTOR],
    refreshRuntimeDefinitions: async () => [OPENCODE_RUNTIME_DESCRIPTOR],
    loadRepoRuntimeCatalog,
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
      definitions.runtimeDefinitions.push(CODEX_RUNTIME_DESCRIPTOR);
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

  test("gives the reason when the runner does not list the Default Model", async () => {
    const harness = renderCreateModel(
      definitionsWith(async () => createRuntimeCatalogFixture({ models: catalog })),
      { runtimeKind: "opencode", providerId: "openai", modelId: "retired" },
    );
    try {
      await harness.mount();
      await harness.waitFor((state) => state.disabledReason !== null);
      expect(harness.getLatest().selection).toBeNull();
      expect(harness.getLatest().disabledReason).toContain(
        "“retired” from “openai” is not available in OpenCode on this runner.",
      );
    } finally {
      await harness.unmount();
    }
  });

  test("names the runtime profile of a Default Model that the runner does not report", async () => {
    const harness = renderCreateModel(
      definitionsWith(async () => createRuntimeCatalogFixture({ models: catalog })),
      {
        runtimeKind: "opencode",
        runtimeProfileId: "opencode:other",
        providerId: "openai",
        modelId: "gpt-5",
      },
    );
    try {
      await harness.mount();
      await harness.waitFor((state) => !state.isLoading);
      expect(harness.getLatest().selection).toBeNull();
      expect(harness.getLatest().disabledReason).toContain(
        "which is not available on this runner.",
      );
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
    definitions.runtimeDefinitions.push(CODEX_RUNTIME_DESCRIPTOR);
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

  const REMOTE_RUNNER_ID = "22222222-2222-4222-8222-222222222222";
  const REMOTE_CHECKOUT: WorkspaceRunnerRef = {
    workspaceId: "workspace-1",
    runnerId: REMOTE_RUNNER_ID,
    repoPath: "/remote/repo",
  };
  const SONNET = catalogModel("anthropic", "Anthropic", "claude-sonnet", "Claude Sonnet", {
    variants: ["default"],
  });
  const LOCAL_WITH_SONNET: AgentModelCatalog = {
    models: [...catalog.models, SONNET],
    defaultModelsByProvider: {},
  };
  const DISABLED_SONNET_CATALOG: AgentModelCatalog = {
    ...catalog,
    disabledEntries: [SONNET],
  };

  test.each<{
    name: string;
    remoteCatalog: AgentModelCatalog;
    disableRemoteCodex: boolean;
    pick: { runtimeKind: "opencode" | "codex"; providerId: string; modelId: string };
    expectedModelId: string;
    expectedChanged: boolean;
  }>([
    {
      name: "keeps chosen model when available on the new runner",
      remoteCatalog: LOCAL_WITH_SONNET,
      disableRemoteCodex: false,
      pick: { runtimeKind: "opencode", providerId: "anthropic", modelId: "claude-sonnet" },
      expectedModelId: "claude-sonnet",
      expectedChanged: true,
    },
    {
      name: "resets to default when missing on the new runner",
      remoteCatalog: catalog,
      disableRemoteCodex: false,
      pick: { runtimeKind: "opencode", providerId: "anthropic", modelId: "claude-sonnet" },
      expectedModelId: "gpt-5",
      expectedChanged: false,
    },
    {
      name: "resets to default when disabled on the new runner",
      remoteCatalog: DISABLED_SONNET_CATALOG,
      disableRemoteCodex: false,
      pick: { runtimeKind: "opencode", providerId: "anthropic", modelId: "claude-sonnet" },
      expectedModelId: "gpt-5",
      expectedChanged: false,
    },
    {
      name: "resets to default when its runtime is disabled on the new runner",
      remoteCatalog: catalog,
      disableRemoteCodex: true,
      pick: { runtimeKind: "codex", providerId: "openai", modelId: "gpt-5-codex" },
      expectedModelId: "gpt-5",
      expectedChanged: false,
    },
  ])(
    "runner switch: $name",
    async ({ remoteCatalog, disableRemoteCodex, pick, expectedModelId, expectedChanged }) => {
      const codexCatalog: AgentModelCatalog = {
        runtime: CODEX_RUNTIME_DESCRIPTOR,
        models: [
          catalogModel("openai", "OpenAI", "gpt-5-codex", "GPT 5 Codex", { variants: ["low"] }),
        ],
        defaultModelsByProvider: {},
      };
      const remoteDeferred = Promise.withResolvers<AgentRuntimeCatalog>();
      const definitions = definitionsWith(async ({ runnerId, runtimeKind }) => {
        if (runnerId === TEST_RUNNER_ID) {
          return createRuntimeCatalogFixture({
            models: runtimeKind === "codex" ? codexCatalog : LOCAL_WITH_SONNET,
          });
        }
        return disableRemoteCodex
          ? createRuntimeCatalogFixture({ models: remoteCatalog })
          : remoteDeferred.promise;
      });
      if (disableRemoteCodex) {
        definitions.runtimeDefinitions.push(CODEX_RUNTIME_DESCRIPTOR);
        definitions.availableRuntimeDefinitions.push(CODEX_RUNTIME_DESCRIPTOR);
      }
      const localStatus = createHostRuntimeStatusContextValue();
      const remoteStatus = disableRemoteCodex
        ? createHostRuntimeStatusContextValue({
            statusByKind: {
              opencode: createHostRuntimeStatusFixture({ kind: "opencode" }),
              codex: createHostRuntimeStatusFixture({
                kind: "codex",
                enabled: false,
                state: "disabled",
              }),
            },
          })
        : localStatus;
      const harness = createRuntimeHookHarness(
        (target: WorkspaceRunnerRef | null) => {
          const [controlled, setControlled] = useState<AgentModelSelection | null>(null);
          return useWorkspaceSessionCreateModel(
            target,
            { runtimeKind: "opencode", providerId: "openai", modelId: "gpt-5" },
            { selection: controlled, onSelectionChange: setControlled },
          );
        },
        testWorkspaceCheckout("/repo"),
        {
          runtimeDefinitionsContext: definitions,
          hostRuntimeStatusContext: createHostRuntimeStatusContextValue({
            forRunner: (id) => (id === REMOTE_RUNNER_ID ? remoteStatus : localStatus),
          }),
        },
      );
      try {
        await harness.mount();
        await harness.waitFor((state) =>
          state.runtimes.every((entry) => entry.resource.status === "ready"),
        );
        await harness.run((state) => state.selectModel(pick));
        expect(harness.getLatest().selection?.modelId).toBe(pick.modelId);

        await harness.update(REMOTE_CHECKOUT);
        if (!disableRemoteCodex) {
          expect(harness.getLatest().selection?.modelId).toBe(pick.modelId);
          expect(harness.getLatest().isLoading).toBe(true);
          await harness.run(() =>
            remoteDeferred.resolve(createRuntimeCatalogFixture({ models: remoteCatalog })),
          );
        }
        await harness.waitFor(
          (state) =>
            !state.isLoading &&
            state.changed === expectedChanged &&
            state.selection?.modelId === expectedModelId,
        );
      } finally {
        remoteDeferred.resolve(createRuntimeCatalogFixture({ models: remoteCatalog }));
        await harness.unmount();
      }
    },
  );

  test("validates a preserved model on remount when pendingValidation is true", async () => {
    const definitions = definitionsWith(async () =>
      createRuntimeCatalogFixture({ models: catalog }),
    );
    const harness = createRuntimeHookHarness(
      () => {
        const [controlled, setControlled] = useState<AgentModelSelection | null>({
          runtimeKind: "opencode",
          providerId: "anthropic",
          modelId: "claude-sonnet",
        });
        return useWorkspaceSessionCreateModel(
          REMOTE_CHECKOUT,
          { runtimeKind: "opencode", providerId: "openai", modelId: "gpt-5" },
          {
            selection: controlled,
            onSelectionChange: setControlled,
            pendingValidation: controlled !== null,
          },
        );
      },
      undefined,
      { runtimeDefinitionsContext: definitions },
    );
    try {
      await harness.mount();
      await harness.waitFor(
        (state) => !state.isLoading && !state.changed && state.selection?.modelId === "gpt-5",
      );
    } finally {
      await harness.unmount();
    }
  });

  const useControlledCreateModel = (target: WorkspaceRunnerRef | null) => {
    const [controlled, setControlled] = useState<AgentModelSelection | null>(null);
    return useWorkspaceSessionCreateModel(
      target,
      { runtimeKind: "opencode", providerId: "openai", modelId: "gpt-5" },
      { selection: controlled, onSelectionChange: setControlled },
    );
  };
  const REMOTE_OPENCODE_REF = {
    runnerId: REMOTE_RUNNER_ID,
    workspaceId: "workspace-1",
    runtimeKind: "opencode" as const,
    workingDirectory: "/remote/repo",
  };

  test("keeps chosen model and exposes runtime error when an enabled runtime fails to start", async () => {
    const codexCatalog: AgentModelCatalog = {
      runtime: CODEX_RUNTIME_DESCRIPTOR,
      models: [
        catalogModel("openai", "OpenAI", "gpt-5-codex", "GPT 5 Codex", { variants: ["low"] }),
      ],
      defaultModelsByProvider: {},
    };
    const definitions = definitionsWith(async ({ runtimeKind }) =>
      createRuntimeCatalogFixture({
        models: runtimeKind === "codex" ? codexCatalog : LOCAL_WITH_SONNET,
      }),
    );
    definitions.runtimeDefinitions.push(CODEX_RUNTIME_DESCRIPTOR);
    definitions.availableRuntimeDefinitions.push(CODEX_RUNTIME_DESCRIPTOR);
    const localStatus = createHostRuntimeStatusContextValue();
    const remoteErrorStatus = createHostRuntimeStatusContextValue({
      statusByKind: {
        opencode: createHostRuntimeStatusFixture({ kind: "opencode" }),
        codex: createHostRuntimeStatusFixture({
          kind: "codex",
          enabled: true,
          state: "error",
        }),
      },
    });
    const harness = createRuntimeHookHarness(
      useControlledCreateModel,
      testWorkspaceCheckout("/repo"),
      {
        runtimeDefinitionsContext: definitions,
        hostRuntimeStatusContext: createHostRuntimeStatusContextValue({
          forRunner: (id) => (id === REMOTE_RUNNER_ID ? remoteErrorStatus : localStatus),
        }),
      },
    );
    try {
      await harness.mount();
      await harness.waitFor((state) =>
        state.runtimes.every((entry) => entry.resource.status === "ready"),
      );
      await harness.run((state) =>
        state.selectModel({ runtimeKind: "codex", providerId: "openai", modelId: "gpt-5-codex" }),
      );
      await harness.update(REMOTE_CHECKOUT);
      await harness.waitFor((state) => !state.isLoading);
      expect(harness.getLatest().selection?.modelId).toBe("gpt-5-codex");
      expect(harness.getLatest().runtimeBlockedReason).toContain("Restart it from Diagnostics");
    } finally {
      await harness.unmount();
    }
  });

  test.each<{
    name: string;
    cachedCatalog: AgentModelCatalog;
    refreshedCatalog: AgentModelCatalog;
    expectedModelId: string;
    failFirstRefresh?: boolean;
  }>([
    {
      name: "keeps preserved model when refresh adds it to a stale cache that omitted it",
      cachedCatalog: catalog,
      refreshedCatalog: LOCAL_WITH_SONNET,
      expectedModelId: "claude-sonnet",
    },
    {
      name: "resets preserved model when refresh removes it from a stale cache that included it",
      cachedCatalog: LOCAL_WITH_SONNET,
      refreshedCatalog: catalog,
      expectedModelId: "gpt-5",
    },
    {
      name: "resets preserved model when retry after failed refresh removes it",
      cachedCatalog: LOCAL_WITH_SONNET,
      refreshedCatalog: catalog,
      expectedModelId: "gpt-5",
      failFirstRefresh: true,
    },
  ])(
    "cached catalog refresh: $name",
    async ({ cachedCatalog, refreshedCatalog, expectedModelId, failFirstRefresh }) => {
      const connection = createTestClientConnection();
      connection.queryClient.setQueryData(
        runtimeCatalogQueryKeys.catalog(REMOTE_OPENCODE_REF),
        createRuntimeCatalogFixture({ models: cachedCatalog }),
        { updatedAt: 0 },
      );
      const refreshDeferred = Promise.withResolvers<AgentRuntimeCatalog>();
      let remoteAttempts = 0;
      const definitions = definitionsWith(async ({ runnerId }) => {
        if (runnerId === TEST_RUNNER_ID) {
          return createRuntimeCatalogFixture({ models: LOCAL_WITH_SONNET });
        }
        remoteAttempts += 1;
        if (remoteAttempts === 1) return refreshDeferred.promise;
        return createRuntimeCatalogFixture({ models: refreshedCatalog });
      });
      const harness = createRuntimeHookHarness(
        useControlledCreateModel,
        testWorkspaceCheckout("/repo"),
        { connection, runtimeDefinitionsContext: definitions },
      );
      try {
        await harness.mount();
        await harness.waitFor((state) =>
          state.runtimes.every((entry) => entry.resource.status === "ready"),
        );
        await harness.run((state) =>
          state.selectModel({
            runtimeKind: "opencode",
            providerId: "anthropic",
            modelId: "claude-sonnet",
          }),
        );
        await harness.update(REMOTE_CHECKOUT);
        expect(harness.getLatest().selection?.modelId).toBe("claude-sonnet");
        expect(harness.getLatest().isLoading).toBe(true);
        if (failFirstRefresh) {
          await harness.run(() => refreshDeferred.reject(new Error("refresh failed")));
          await harness.waitFor((state) => !state.isLoading && state.resources[0]?.error !== null);
          expect(harness.getLatest().selection?.modelId).toBe("claude-sonnet");
          await harness.run((state) => state.resources[0]?.retry());
        } else {
          await harness.run(() =>
            refreshDeferred.resolve(createRuntimeCatalogFixture({ models: refreshedCatalog })),
          );
        }
        await harness.waitFor(
          (state) => !state.isLoading && state.selection?.modelId === expectedModelId,
        );
      } finally {
        refreshDeferred.resolve(createRuntimeCatalogFixture({ models: refreshedCatalog }));
        await harness.unmount();
      }
    },
  );

  test("waits for a starting runtime before validating a stale cached catalog", async () => {
    const connection = createTestClientConnection();
    connection.queryClient.setQueryData(
      runtimeCatalogQueryKeys.catalog(REMOTE_OPENCODE_REF),
      createRuntimeCatalogFixture({ models: LOCAL_WITH_SONNET }),
      { updatedAt: 0 },
    );
    const definitions = definitionsWith(async ({ runnerId }) =>
      createRuntimeCatalogFixture({
        models: runnerId === TEST_RUNNER_ID ? LOCAL_WITH_SONNET : catalog,
      }),
    );
    const localStatus = createHostRuntimeStatusContextValue();
    let remoteStatus = createHostRuntimeStatusContextValue({
      statusByKind: {
        opencode: createHostRuntimeStatusFixture({ kind: "opencode", state: "starting" }),
      },
    });
    const harness = createRuntimeHookHarness(
      useControlledCreateModel,
      testWorkspaceCheckout("/repo"),
      {
        connection,
        runtimeDefinitionsContext: definitions,
        hostRuntimeStatusContext: createHostRuntimeStatusContextValue({
          forRunner: (id) => (id === REMOTE_RUNNER_ID ? remoteStatus : localStatus),
        }),
      },
    );
    try {
      await harness.mount();
      await harness.waitFor((state) =>
        state.runtimes.every((entry) => entry.resource.status === "ready"),
      );
      await harness.run((state) =>
        state.selectModel({
          runtimeKind: "opencode",
          providerId: "anthropic",
          modelId: "claude-sonnet",
        }),
      );
      await harness.update(REMOTE_CHECKOUT);
      expect(harness.getLatest().selection?.modelId).toBe("claude-sonnet");
      expect(harness.getLatest().isLoading).toBe(true);

      remoteStatus = localStatus;
      await harness.update({ ...REMOTE_CHECKOUT });
      await harness.waitFor(
        (state) => !state.isLoading && !state.changed && state.selection?.modelId === "gpt-5",
      );
    } finally {
      await harness.unmount();
    }
  });
});
