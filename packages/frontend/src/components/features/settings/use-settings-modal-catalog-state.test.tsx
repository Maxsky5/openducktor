import { describe, expect, mock, test } from "bun:test";
import {
  DEFAULT_AGENT_RUNTIMES,
  OPENCODE_RUNTIME_DESCRIPTOR,
  type RuntimeDescriptor,
} from "@openducktor/contracts";
import type {
  AgentModelCatalog,
  AgentRuntimeCatalog,
  RuntimeWorkingDirectoryRef,
} from "@openducktor/core";
import { createElement, type PropsWithChildren, type ReactElement } from "react";
import { QueryProvider } from "@/test-utils/query-provider";
import { RuntimeDefinitionsContext } from "@openducktor/frontend-core/app-state/app-state-contexts";
import { HostRuntimeStatusContext } from "@openducktor/frontend-core/sessions/session-contexts";
import { createHookHarness as createSharedHookHarness } from "@openducktor/frontend-core/test-support/react-hook-harness";
import {
  createHostRuntimeStatusContextValue,
  createRuntimeCatalogFixture,
} from "@/test-utils/shared-test-fixtures";
import { useSettingsModalCatalogState } from "./use-settings-modal-catalog-state";
import {
  TEST_RUNNER_ID,
  testWorkspaceCheckout,
} from "@openducktor/frontend-core/test-support/runner-fixture";

type HookArgs = Parameters<typeof useSettingsModalCatalogState>[0];

const OPENCODE_DESCRIPTOR = {
  ...OPENCODE_RUNTIME_DESCRIPTOR,
} satisfies RuntimeDescriptor;

const OPENCODE_CATALOG: AgentModelCatalog = {
  models: [
    {
      id: "openai/gpt-5",
      providerId: "openai",
      providerName: "OpenAI",
      modelId: "gpt-5",
      modelName: "GPT-5",
      variants: ["default"],
    },
  ],
  defaultModelsByProvider: { openai: "gpt-5" },
  profiles: [{ name: "spec-agent", mode: "primary" }],
};

const runtimeCatalog = (): AgentRuntimeCatalog =>
  createRuntimeCatalogFixture({ models: OPENCODE_CATALOG });

const createHookHarness = (
  initialProps: HookArgs,
  loadRepoRuntimeCatalog: (runtimeRef: RuntimeWorkingDirectoryRef) => Promise<AgentRuntimeCatalog>,
) => {
  const runtimeDefinitionsContext = {
    runtimeDefinitions: [OPENCODE_DESCRIPTOR],
    availableRuntimeDefinitions: [OPENCODE_DESCRIPTOR],
    agentRuntimes: DEFAULT_AGENT_RUNTIMES,
    isLoadingRuntimeDefinitions: false,
    runtimeDefinitionsError: null,
    isLoadingRuntimeSettings: false,
    runtimeSettingsError: null,
    hasRuntimeSettingsSnapshot: true,
    refreshRuntimeSettings: async () => {},
    refreshRuntimeDefinitions: async () => [OPENCODE_DESCRIPTOR],
    loadRepoRuntimeCatalog,
    loadRepoRuntimeFileSearch: async () => [],
  } satisfies React.ComponentProps<typeof RuntimeDefinitionsContext.Provider>["value"];

  const wrapper = ({ children }: PropsWithChildren): ReactElement =>
    createElement(
      QueryProvider,
      null,
      createElement(
        RuntimeDefinitionsContext.Provider,
        { value: runtimeDefinitionsContext },
        createElement(
          HostRuntimeStatusContext.Provider,
          { value: createHostRuntimeStatusContextValue() },
          children,
        ),
      ),
    );

  return createSharedHookHarness(useSettingsModalCatalogState, initialProps, { wrapper });
};

const REPO_CHECKOUT = testWorkspaceCheckout("/repo");

describe("useSettingsModalCatalogState", () => {
  test("does not fetch catalogs when disabled or missing a checkout", async () => {
    const loadRepoRuntimeCatalog = mock(async () => runtimeCatalog());

    const disabledHarness = createHookHarness(
      {
        enabled: false,
        selectedCheckout: REPO_CHECKOUT,
        runtimeKinds: ["opencode"],
      },
      loadRepoRuntimeCatalog,
    );
    await disabledHarness.mount();

    expect(loadRepoRuntimeCatalog).toHaveBeenCalledTimes(0);

    await disabledHarness.unmount();

    const missingRepoHarness = createHookHarness(
      {
        enabled: true,
        selectedCheckout: null,
        runtimeKinds: ["opencode"],
      },
      loadRepoRuntimeCatalog,
    );
    await missingRepoHarness.mount();

    expect(loadRepoRuntimeCatalog).toHaveBeenCalledTimes(0);

    await missingRepoHarness.unmount();
  });

  test("fetches the requested runtime kind and exposes runtime getters", async () => {
    const loadRepoRuntimeCatalog = mock(async () => runtimeCatalog());

    const harness = createHookHarness(
      {
        enabled: true,
        selectedCheckout: REPO_CHECKOUT,
        runtimeKinds: ["opencode"],
      },
      loadRepoRuntimeCatalog,
    );
    await harness.mount();
    await harness.waitFor((state) => state.getCatalogForRuntime("opencode") !== null);

    expect(loadRepoRuntimeCatalog).toHaveBeenCalledTimes(1);
    expect(loadRepoRuntimeCatalog).toHaveBeenCalledWith({
      runnerId: TEST_RUNNER_ID,
      workspaceId: "workspace-1",
      runtimeKind: "opencode",
      workingDirectory: "/repo",
    });
    expect(harness.getLatest().getCatalogForRuntime("opencode")).toEqual(OPENCODE_CATALOG);
    expect(harness.getLatest().isCatalogLoadingForRuntime("opencode")).toBe(false);

    await harness.unmount();
  });

  test("deduplicates repeated runtime kinds", async () => {
    const loadRepoRuntimeCatalog = mock(async () => runtimeCatalog());

    const harness = createHookHarness(
      {
        enabled: true,
        selectedCheckout: REPO_CHECKOUT,
        runtimeKinds: ["opencode", "opencode"],
      },
      loadRepoRuntimeCatalog,
    );
    await harness.mount();
    await harness.waitFor((state) => state.getCatalogForRuntime("opencode") !== null);

    expect(loadRepoRuntimeCatalog).toHaveBeenCalledTimes(1);
    expect(loadRepoRuntimeCatalog).toHaveBeenCalledWith({
      runnerId: TEST_RUNNER_ID,
      workspaceId: "workspace-1",
      runtimeKind: "opencode",
      workingDirectory: "/repo",
    });

    await harness.unmount();
  });

  test("exposes loading and errors for the requested runtime", async () => {
    const catalogDeferred = Promise.withResolvers<AgentRuntimeCatalog>();
    const loadRepoRuntimeCatalog = mock(async () => catalogDeferred.promise);

    const loadingHarness = createHookHarness(
      {
        enabled: true,
        selectedCheckout: REPO_CHECKOUT,
        runtimeKinds: ["opencode"],
      },
      loadRepoRuntimeCatalog,
    );
    await loadingHarness.mount();
    await loadingHarness.waitFor((state) => state.isCatalogLoadingForRuntime("opencode"));

    expect(loadingHarness.getLatest().isLoadingCatalog).toBe(true);
    expect(loadingHarness.getLatest().getCatalogForRuntime("opencode")).toBeNull();

    catalogDeferred.resolve(runtimeCatalog());
    await loadingHarness.waitFor((state) => state.isCatalogLoadingForRuntime("opencode") === false);

    expect(loadingHarness.getLatest().getCatalogForRuntime("opencode")).toEqual(OPENCODE_CATALOG);

    await loadingHarness.unmount();

    const failingLoadRepoRuntimeCatalog = mock(async () => {
      throw new Error("catalog failed");
    });

    const errorHarness = createHookHarness(
      {
        enabled: true,
        selectedCheckout: REPO_CHECKOUT,
        runtimeKinds: ["opencode"],
      },
      failingLoadRepoRuntimeCatalog,
    );
    await errorHarness.mount();
    await errorHarness.waitFor(
      (state) => state.getCatalogErrorForRuntime("opencode") === "catalog failed",
    );

    expect(errorHarness.getLatest().getCatalogForRuntime("opencode")).toBeNull();
    expect(errorHarness.getLatest().getCatalogErrorForRuntime("opencode")).toBe("catalog failed");

    await errorHarness.unmount();
  });
});
