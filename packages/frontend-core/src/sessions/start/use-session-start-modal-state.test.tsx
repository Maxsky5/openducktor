import { specPlanBuildWorkflow } from "@openducktor/workflows";

import "../../test-support/dom-environment";
import { describe, expect, mock, test } from "bun:test";
import type { RuntimeDescriptor, RuntimeKind } from "@openducktor/contracts";

import type {
  AgentModelCatalog,
  AgentModelSelection,
  AgentRuntimeCatalog,
  AgentSessionStartMode,
  RuntimeWorkingDirectoryRef,
} from "@openducktor/core";
import { QueryClient } from "@tanstack/react-query";
import { runtimeCatalogQueryKeys } from "../../queries/runtime-catalog";
import {
  catalogModel,
  createHostRuntimeStatusContextValue,
  createHostRuntimeStatusFixture,
  createRepoSettingsInputFixture,
  createRuntimeCatalogFixture,
} from "../../test-support/shared-test-fixtures";
import type { HostRuntimeStatusMap } from "../../types/diagnostics";
import type { RepoSettingsInput } from "../../types/session-slices";
import {
  createRuntimeDefinitionsContextValue,
  createRuntimeHookHarness as createSharedHookHarness,
} from "../../test-support/runtime-hook-harness";
import type { SessionStartModalIntent } from "./session-start-modal-types";
import { useState } from "react";
import { useSessionStartModalState } from "./use-session-start-modal-state";
import {
  ANTIGRAVITY_RUNTIME_DESCRIPTOR,
  CLAUDE_RUNTIME_DESCRIPTOR,
  CODEX_RUNTIME_DESCRIPTOR,
  OPENCODE_RUNTIME_DESCRIPTOR,
} from "@openducktor/contracts";
import { TEST_RUNNER_ID, testWorkspaceCheckout } from "../../test-support/runner-fixture";

type HookArgs = Omit<Parameters<typeof useSessionStartModalState>[0], "intent" | "setIntent">;
function useStartState(args: HookArgs) {
  const [intent, setIntent] = useState<SessionStartModalIntent | null>(null);
  return useSessionStartModalState({ ...args, intent, setIntent });
}
type HookHarnessArgs = HookArgs & {
  runtimeDefinitions: RuntimeDescriptor[];
  loadCatalog?: (ref: RuntimeWorkingDirectoryRef) => Promise<AgentRuntimeCatalog>;
};

const CATALOG: AgentModelCatalog = {
  runtime: OPENCODE_RUNTIME_DESCRIPTOR,
  models: [
    catalogModel("openai", "OpenAI", "gpt-5", "GPT-5", {
      variants: ["default", "high"],
      contextWindow: 200_000,
      outputLimit: 8_192,
    }),
    catalogModel("anthropic", "Anthropic", "claude-sonnet", "Claude Sonnet", {
      variants: ["default"],
    }),
  ],
  defaultModelsByProvider: {
    openai: "gpt-5",
  },
  profiles: [
    {
      name: "spec-agent",
      mode: "primary",
      hidden: false,
      color: "#f59e0b",
    },
    {
      name: "build-agent",
      mode: "primary",
      hidden: false,
    },
  ],
};

const CODEX_CATALOG: AgentModelCatalog = {
  runtime: CODEX_RUNTIME_DESCRIPTOR,
  models: [
    catalogModel("codex", "Codex", "gpt-5.4-mini", "GPT-5.4 Mini", { variants: ["low", "medium"] }),
  ],
  defaultModelsByProvider: {
    codex: "gpt-5.4-mini",
  },
};

const CLAUDE_CATALOG: AgentModelCatalog = {
  runtime: CLAUDE_RUNTIME_DESCRIPTOR,
  models: [
    {
      id: "default",
      providerId: "claude",
      providerName: "Claude",
      modelId: "default",
      modelName: "Default",
      variants: ["low", "medium", "high", "xhigh", "max"],
    },
  ],
  defaultModelsByProvider: {
    claude: "default",
  },
};

const createRuntimeDescriptor = ({
  kind,
  label,
  supportedStartModes,
}: {
  kind: RuntimeKind;
  label: string;
  supportedStartModes: AgentSessionStartMode[];
}): RuntimeDescriptor => ({
  ...{
    opencode: OPENCODE_RUNTIME_DESCRIPTOR,
    codex: CODEX_RUNTIME_DESCRIPTOR,
    claude: CLAUDE_RUNTIME_DESCRIPTOR,
    antigravity: ANTIGRAVITY_RUNTIME_DESCRIPTOR,
  }[kind],
  kind,
  label,
  capabilities: {
    ...OPENCODE_RUNTIME_DESCRIPTOR.capabilities,
    sessionLifecycle: {
      ...OPENCODE_RUNTIME_DESCRIPTOR.capabilities.sessionLifecycle,
      supportedStartModes,
      supportsSessionFork: supportedStartModes.includes("fork"),
      forkTargets: supportedStartModes.includes("fork") ? ["session"] : [],
    },
  },
});

const REUSE_RUNTIME_KIND: RuntimeKind = "opencode";
const FORK_RUNTIME_KIND: RuntimeKind = "codex";
const REUSE_RUNTIME_DESCRIPTOR = createRuntimeDescriptor({
  kind: REUSE_RUNTIME_KIND,
  label: "Reuse Runtime",
  supportedStartModes: ["fresh", "reuse"],
});
const FORK_RUNTIME_DESCRIPTOR = createRuntimeDescriptor({
  kind: FORK_RUNTIME_KIND,
  label: "Fork Runtime",
  supportedStartModes: ["fresh", "fork"],
});

const FRESH_RUNTIME_KIND: RuntimeKind = "claude";
const FRESH_RUNTIME_DESCRIPTOR = createRuntimeDescriptor({
  kind: FRESH_RUNTIME_KIND,
  label: "Fresh Runtime",
  supportedStartModes: ["fresh"],
});

const REUSE_ONLY_RUNTIME_KIND: RuntimeKind = "opencode";
const REUSE_ONLY_RUNTIME_DESCRIPTOR = createRuntimeDescriptor({
  kind: REUSE_ONLY_RUNTIME_KIND,
  label: "Reuse Only Runtime",
  supportedStartModes: ["reuse"],
});

const FORK_ONLY_RUNTIME_KIND: RuntimeKind = "codex";
const FORK_ONLY_RUNTIME_DESCRIPTOR = createRuntimeDescriptor({
  kind: FORK_ONLY_RUNTIME_KIND,
  label: "Fork Only Runtime",
  supportedStartModes: ["fork"],
});

const SESSION_START_TEST_RUNTIME_DEFINITIONS: RuntimeDescriptor[] = [
  OPENCODE_RUNTIME_DESCRIPTOR,
  CODEX_RUNTIME_DESCRIPTOR,
  CLAUDE_RUNTIME_DESCRIPTOR,
];

const createRepoSettings = (
  overrides: Partial<RepoSettingsInput["agentDefaults"]> = {},
  repoOverrides: Partial<RepoSettingsInput> = {},
): RepoSettingsInput =>
  createRepoSettingsInputFixture({
    agentDefaults: {
      spec: {
        runtimeKind: "opencode",
        providerId: "openai",
        modelId: "gpt-5",
        variant: "high",
        profileId: "spec-agent",
      },
      planner: null,
      build: {
        runtimeKind: "opencode",
        providerId: "anthropic",
        modelId: "claude-sonnet",
        variant: "default",
        profileId: "build-agent",
      },
      qa: null,
      ...overrides,
    },
    ...repoOverrides,
  });

const createReadyRuntimeHealthMap = (runtimeDefinitions: RuntimeDescriptor[]) => {
  const definitionsByKind = new Map<RuntimeKind, RuntimeDescriptor>();
  for (const definition of [...SESSION_START_TEST_RUNTIME_DEFINITIONS, ...runtimeDefinitions]) {
    definitionsByKind.set(definition.kind, definition);
  }

  const runtimeHealthByKind: HostRuntimeStatusMap = {};
  for (const definition of definitionsByKind.values()) {
    runtimeHealthByKind[definition.kind] = createHostRuntimeStatusFixture({
      kind: definition.kind,
    });
  }
  return runtimeHealthByKind;
};

const runtimeCatalogFor = (models: AgentModelCatalog): AgentRuntimeCatalog =>
  createRuntimeCatalogFixture({ models });

const catalogKeyFor = (runtimeKind: RuntimeKind) =>
  runtimeCatalogQueryKeys.catalog({
    runnerId: TEST_RUNNER_ID,
    workspaceId: "workspace-1",
    runtimeKind,
    workingDirectory: "/repo",
  });

const createHookHarness = (
  initialProps: HookHarnessArgs,
  options?: Parameters<typeof createSharedHookHarness>[2] & {
    onRender?: (state: ReturnType<typeof useStartState>) => void;
  },
) => {
  const {
    runtimeDefinitions,
    loadCatalog: loadRepoRuntimeCatalog = async () => runtimeCatalogFor(CATALOG),
    ...hookProps
  } = initialProps;
  const { onRender, ...harnessOptions } = options ?? {};
  const runtimeDefinitionsContextRef = harnessOptions.runtimeDefinitionsContextRef ?? {
    current:
      harnessOptions.runtimeDefinitionsContext ??
      createRuntimeDefinitionsContextValue({
        runtimeDefinitions,
        availableRuntimeDefinitions: runtimeDefinitions,
        loadRepoRuntimeCatalog,
      }),
  };
  const queryClient = harnessOptions.queryClient ?? new QueryClient();
  const hostRuntimeStatusContext =
    harnessOptions.hostRuntimeStatusContext ??
    createHostRuntimeStatusContextValue({
      statusByKind: createReadyRuntimeHealthMap(runtimeDefinitions),
    });
  const useObservedStartState = (props: HookArgs) => {
    const state = useStartState(props);
    onRender?.(state);
    return state;
  };
  const harness = createSharedHookHarness(useObservedStartState, hookProps, {
    ...harnessOptions,
    queryClient,
    runtimeDefinitionsContextRef,
    hostRuntimeStatusContext,
  });
  return {
    ...harness,
    update: async (nextProps: HookHarnessArgs): Promise<void> => {
      runtimeDefinitionsContextRef.current = createRuntimeDefinitionsContextValue({
        runtimeDefinitions: nextProps.runtimeDefinitions,
        availableRuntimeDefinitions: nextProps.runtimeDefinitions,
        loadRepoRuntimeCatalog,
      });
      const { runtimeDefinitions: _definitions, loadCatalog: _load, ...nextHookProps } = nextProps;
      await harness.update(nextHookProps);
    },
  };
};

const createBaseProps = (overrides: Partial<HookHarnessArgs> = {}): HookHarnessArgs => ({
  workspaceCheckout: testWorkspaceCheckout("/repo"),
  branches: [
    { name: "main", isCurrent: true, isRemote: false },
    { name: "origin/main", isCurrent: false, isRemote: true },
    { name: "origin/release/2026.04", isCurrent: false, isRemote: true },
  ],
  repoSettings: createRepoSettings(),
  runtimeDefinitions: [OPENCODE_RUNTIME_DESCRIPTOR],
  ...overrides,
});

const createBuildRepoSettingsForRuntime = (runtimeKind: RuntimeKind): RepoSettingsInput =>
  createRepoSettings({
    build: {
      runtimeKind,
      providerId: "openai",
      modelId: "gpt-5",
      variant: "high",
      profileId: "spec-agent",
    },
  });

const CLAUDE_SONNET_SELECTION: AgentModelSelection = {
  runtimeKind: "opencode",
  providerId: "anthropic",
  modelId: "claude-sonnet",
  variant: "default",
  profileId: "build-agent",
};

const createExistingSessionWithModel = ({
  runtimeKind,
  selectedModel = {
    runtimeKind,
    providerId: "openai",
    modelId: "gpt-5",
    variant: "high",
    profileId: "spec-agent",
  },
  value,
}: {
  runtimeKind: RuntimeKind;
  selectedModel?: AgentModelSelection | null;
  value: string;
}) => ({
  value,
  sourceSession: {
    runnerId: TEST_RUNNER_ID,
    externalSessionId: value,
    runtimeKind,
    workingDirectory: "/repo/worktree",
  },
  label: "Builder session",
  description: "Reusable builder session",
  selectedModel,
});

const openModal = (
  harness: ReturnType<typeof createHookHarness>,
  role: SessionStartModalIntent["role"],
  launchActionId: SessionStartModalIntent["launchActionId"],
  overrides: Partial<SessionStartModalIntent> = {},
) =>
  harness.run((state) =>
    state.openStartModal({
      taskWorkflow: specPlanBuildWorkflow,
      taskId: "TASK-1",
      postStartAction: "kickoff",
      role,
      launchActionId,
      ...overrides,
    }),
  );

describe("useSessionStartModalState", () => {
  test.each([
    ["same runtime", "opencode", false],
    ["other runtime", "codex", false],
    ["edited choices", "codex", true],
  ] as const)("loads late repository defaults with %s", async (_name, runtimeKind, edited) => {
    const props = createBaseProps({
      repoSettings: null,
      runtimeDefinitions: [OPENCODE_RUNTIME_DESCRIPTOR, CODEX_RUNTIME_DESCRIPTOR],
      loadCatalog: async (ref) =>
        runtimeCatalogFor(ref.runtimeKind === "codex" ? CODEX_CATALOG : CATALOG),
    });
    const harness = createHookHarness(props);
    await harness.mount();
    try {
      await openModal(harness, "build", "build_implementation_start", {
        initialStartMode: "fresh",
      });
      await harness.waitFor((state) =>
        state.modelPickerRuntimes.every((runtime) => runtime.resource.status === "ready"),
      );
      if (edited) {
        await harness.run((state) => {
          state.handleSelectModelPair({
            runtimeKind: "opencode",
            providerId: "openai",
            modelId: "gpt-5",
          });
          state.handleSelectTargetBranch("main");
        });
      }
      const model =
        runtimeKind === "codex"
          ? { providerId: "codex", modelId: "gpt-5.4-mini", variant: "medium", profileId: "" }
          : {
              providerId: "anthropic",
              modelId: "claude-sonnet",
              variant: "default",
              profileId: "build-agent",
            };
      await harness.update({
        ...props,
        repoSettings: createRepoSettings(
          { build: { runtimeKind, ...model } },
          { defaultTargetBranch: { remote: "origin", branch: "release/2026.04" } },
        ),
      });
      expect(harness.getLatest().isOpen).toBe(true);
      if (edited) {
        expect(harness.getLatest().selection).toMatchObject({
          runtimeKind: "opencode",
          providerId: "openai",
          modelId: "gpt-5",
        });
        expect(harness.getLatest().selectedTargetBranch).toBe("main");
      } else {
        expect(harness.getLatest().selectedRuntimeKind).toBe(runtimeKind);
        expect(harness.getLatest().selection).toMatchObject({
          runtimeKind,
          providerId: model.providerId,
          modelId: model.modelId,
          variant: model.variant,
        });
        expect(harness.getLatest().selection?.profileId).toBe(
          runtimeKind === "opencode" ? "build-agent" : undefined,
        );
        expect(harness.getLatest().selectedTargetBranch).toBe(
          "refs/remotes/origin/release/2026.04",
        );
      }
    } finally {
      await harness.unmount();
    }
  });

  test("keeps runtime-definition failures distinct and exposes retry", async () => {
    const refreshRuntimeDefinitions = mock(async () => [OPENCODE_RUNTIME_DESCRIPTOR]);
    const runtimeDefinitionsContextRef = {
      current: createRuntimeDefinitionsContextValue({
        runtimeDefinitions: [],
        availableRuntimeDefinitions: [],
        runtimeDefinitionsError: "Runtime definitions failed",
        refreshRuntimeDefinitions,
      }),
    };
    const harness = createHookHarness(createBaseProps({ runtimeDefinitions: [] }), {
      runtimeDefinitionsContextRef,
    });

    await harness.mount();
    expect(harness.getLatest()).toEqual(
      expect.objectContaining({
        runtimeDefinitionsError: "Runtime definitions failed",
        isRuntimeDefinitionsLoading: false,
      }),
    );
    await harness.run(async (state) => {
      await state.retryRuntimeDefinitions();
    });
    expect(refreshRuntimeDefinitions).toHaveBeenCalledTimes(1);
    await harness.unmount();
  });

  test("waits for runtime readiness before loading the modal catalog", async () => {
    const loadCatalog = mock(async () => runtimeCatalogFor(CATALOG));
    const hostRuntimeStatusContextRef = {
      current: createHostRuntimeStatusContextValue({
        statusByKind: {
          opencode: createHostRuntimeStatusFixture({ kind: "opencode", state: "starting" }),
        },
      }),
    };
    const props = createBaseProps({
      loadCatalog,
    });
    const harness = createHookHarness(props, { hostRuntimeStatusContextRef });

    await harness.mount();

    await openModal(harness, "build", "build_implementation_start", { initialStartMode: "fresh" });

    expect(loadCatalog).not.toHaveBeenCalled();
    expect(harness.getLatest().isCatalogLoading).toBe(true);

    hostRuntimeStatusContextRef.current = createHostRuntimeStatusContextValue({
      statusByKind: {
        opencode: createHostRuntimeStatusFixture({ kind: "opencode" }),
      },
    });
    await harness.update(props);

    expect(loadCatalog).toHaveBeenCalledWith({
      runnerId: TEST_RUNNER_ID,
      workspaceId: "workspace-1",
      runtimeKind: "opencode",
      workingDirectory: "/repo",
    });
    await harness.waitFor((state) => !state.isCatalogLoading);
    const { selection, runtimeBlockedReason } = harness.getLatest();
    expect(selection).toMatchObject({ modelId: "claude-sonnet" });
    expect(runtimeBlockedReason).toBeNull();

    // The runner returned with a new runtime. Its last models show, but no session can start yet.
    hostRuntimeStatusContextRef.current = createHostRuntimeStatusContextValue({
      statusByKind: {
        opencode: createHostRuntimeStatusFixture({ kind: "opencode", state: "starting" }),
      },
    });
    await harness.update(props);
    expect(harness.getLatest()).toMatchObject({ selection, isCatalogLoading: false });
    expect(harness.getLatest().runtimeBlockedReason).toContain("is starting");
    await harness.unmount();
  });

  test("loads a ready runtime catalog while the selected runtime starts", async () => {
    const loadCatalog = mock(async (runtimeRef: RuntimeWorkingDirectoryRef) =>
      runtimeCatalogFor(runtimeRef.runtimeKind === "claude" ? CLAUDE_CATALOG : CATALOG),
    );
    const hostRuntimeStatusContextRef = {
      current: createHostRuntimeStatusContextValue({
        statusByKind: {
          opencode: createHostRuntimeStatusFixture({ kind: "opencode", state: "starting" }),
          claude: createHostRuntimeStatusFixture({ kind: "claude" }),
        },
      }),
    };
    const props = createBaseProps({
      loadCatalog,
      runtimeDefinitions: [OPENCODE_RUNTIME_DESCRIPTOR, CLAUDE_RUNTIME_DESCRIPTOR],
    });
    const harness = createHookHarness(props, { hostRuntimeStatusContextRef });

    await harness.mount();
    await openModal(harness, "build", "build_implementation_start", { initialStartMode: "fresh" });
    await harness.waitFor(
      (state) =>
        state.modelPickerRuntimes.find((runtime) => runtime.descriptor.kind === "claude")?.resource
          .status === "ready",
    );

    expect(loadCatalog).toHaveBeenCalledTimes(1);
    expect(loadCatalog).toHaveBeenCalledWith(expect.objectContaining({ runtimeKind: "claude" }));
    expect(harness.getLatest().isCatalogLoading).toBe(true);
    expect(
      harness
        .getLatest()
        .modelPickerRuntimes.find((runtime) => runtime.descriptor.kind === "opencode")?.resource
        .status,
    ).toBe("loading");

    await harness.unmount();
  });

  test("initializes selection from repo role defaults", async () => {
    const harness = createHookHarness(createBaseProps());

    await harness.mount();

    await openModal(harness, "build", "build_implementation_start");

    expect(harness.getLatest().selection).toEqual({
      runtimeKind: "opencode",
      providerId: "anthropic",
      modelId: "claude-sonnet",
      variant: "default",
      profileId: "build-agent",
    });

    await harness.unmount();
  });

  test("keeps the shown model and target branch when the repository defaults change", async () => {
    const props = createBaseProps();
    const harness = createHookHarness(props);
    await harness.mount();
    await openModal(harness, "build", "build_implementation_start");
    const { selection, selectedTargetBranch } = harness.getLatest();

    await harness.update({
      ...props,
      repoSettings: {
        ...createBuildRepoSettingsForRuntime("opencode"),
        defaultTargetBranch: { remote: "origin", branch: "release/2026.04" },
      },
    });

    expect(harness.getLatest()).toMatchObject({ selection, selectedTargetBranch });
    await harness.unmount();
  });

  test.each<{
    name: string;
    startMode: AgentSessionStartMode;
    catalog: AgentModelCatalog | null;
    expectedProfiles: string[];
  }>([
    {
      name: "empty catalog",
      startMode: "fresh",
      catalog: { ...CATALOG, profiles: [] },
      expectedProfiles: [],
    },
    {
      name: "catalog without selectable profiles",
      startMode: "fresh",
      catalog: {
        ...CATALOG,
        profiles: [
          { name: "hidden", mode: "primary", hidden: true },
          { name: "helper", mode: "subagent", hidden: false },
        ],
      },
      expectedProfiles: [],
    },
    {
      name: "empty fork catalog",
      startMode: "fork",
      catalog: { ...CATALOG, profiles: [] },
      expectedProfiles: [],
    },
    {
      name: "reused session",
      startMode: "reuse",
      catalog: { ...CATALOG, profiles: [] },
      expectedProfiles: ["spec-agent"],
    },
    {
      name: "unloaded catalog",
      startMode: "fresh",
      catalog: null,
      expectedProfiles: ["spec-agent"],
    },
    {
      name: "unknown profiles",
      startMode: "fresh",
      catalog: {
        runtime: CATALOG.runtime,
        models: CATALOG.models,
        defaultModelsByProvider: CATALOG.defaultModelsByProvider,
      },
      expectedProfiles: ["spec-agent"],
    },
  ])(
    "uses known profile availability for $name",
    async ({ startMode, catalog, expectedProfiles }) => {
      const source = createExistingSessionWithModel({
        runtimeKind: "opencode",
        value: "session-profile",
      });
      const harness = createHookHarness(
        createBaseProps({
          loadCatalog: async () => (catalog ? runtimeCatalogFor(catalog) : new Promise(() => {})),
        }),
      );

      await harness.mount();
      try {
        await openModal(
          harness,
          "build",
          startMode === "fresh" ? "build_implementation_start" : "pull_request",
          {
            initialStartMode: startMode,
            existingSessionOptions: [source],
            selectedModel: source.selectedModel,
          },
        );

        if (catalog) await harness.waitFor((state) => !state.isCatalogLoading);
        expect(harness.getLatest().selectedStartMode).toBe(startMode);
        expect(harness.getLatest().selection?.modelId).toBe("gpt-5");
        expect(harness.getLatest().runtimeProfileOptions.map((option) => option.value)).toEqual(
          expectedProfiles,
        );
      } finally {
        await harness.unmount();
      }
    },
  );

  test("a disabled target missing from the catalog requires a deliberate replacement", async () => {
    const harness = createHookHarness(
      createBaseProps({
        loadCatalog: async () =>
          runtimeCatalogFor({
            ...CATALOG,
            unlistedDisabledModels: [{ providerId: "openai", modelIds: ["old"] }],
          }),
      }),
    );
    await harness.mount();
    try {
      await openModal(harness, "spec", "spec_initial", {
        taskId: "TASK-2",
        selectedModel: { runtimeKind: "opencode", providerId: "openai", modelId: "old" },
      });
      await harness.waitFor((state) => !state.isCatalogLoading);
      expect(harness.getLatest().selection).toBeNull();
      expect(harness.getLatest().modelUnavailableReason).toContain(
        "is off. Turn it on in Settings > Models",
      );
      await harness.run((state) =>
        state.handleSelectModelPair({
          runtimeKind: "opencode",
          providerId: "openai",
          modelId: "gpt-5",
        }),
      );
      expect(harness.getLatest().selection?.modelId).toBe("gpt-5");
      expect(harness.getLatest().modelUnavailableReason).toBeNull();
    } finally {
      await harness.unmount();
    }
  });

  test("requires an explicit pick after the catalog rejects the stale default", async () => {
    const catalogDeferred = Promise.withResolvers<AgentRuntimeCatalog>();
    const loadCatalog = mock(async () => catalogDeferred.promise);
    const props = createBaseProps({
      loadCatalog,
      repoSettings: createRepoSettings({
        spec: {
          runtimeKind: "opencode",
          providerId: "openai",
          modelId: "does-not-exist",
          variant: "legacy",
          profileId: "spec-agent",
        },
      }),
    });
    const harness = createHookHarness(props);

    await harness.mount();

    await openModal(harness, "spec", "spec_initial");

    await harness.run(() => {
      catalogDeferred.resolve(runtimeCatalogFor(CATALOG));
    });
    await harness.waitFor((state) => state.selection === null);
    expect(harness.getLatest().modelUnavailableReason).toBe(
      "“does-not-exist” from “openai” is not available in OpenCode on this runner. Choose another model, or update the default in Settings > Models or Settings > Repositories > Agents.",
    );

    await harness.run(() => {
      harness.getLatest().handleSelectModelPair({
        runtimeKind: "opencode",
        providerId: "anthropic",
        modelId: "claude-sonnet",
      });
    });

    expect(harness.getLatest().selection).toEqual({
      runtimeKind: "opencode",
      providerId: "anthropic",
      modelId: "claude-sonnet",
      variant: "default",
      profileId: "spec-agent",
    });

    await harness.unmount();
  });

  test("names the runtime profile of a default that the runner does not have", async () => {
    const harness = createHookHarness(
      createBaseProps({
        repoSettings: createRepoSettings({
          spec: {
            runtimeKind: "codex",
            runtimeProfileId: "codex:work",
            providerId: "codex",
            modelId: "gpt-5.4-mini",
            variant: "low",
            profileId: "",
          },
        }),
      }),
    );
    await harness.mount();
    try {
      await openModal(harness, "spec", "spec_initial");
      await harness.waitFor((state) => state.modelUnavailableReason !== null);
      expect(harness.getLatest().selection).toBeNull();
      expect(harness.getLatest().modelUnavailableReason).toContain(
        "which is not available on this runner.",
      );
    } finally {
      await harness.unmount();
    }
  });

  test("resets draft selection on close", async () => {
    const harness = createHookHarness(createBaseProps());

    await harness.mount();

    await openModal(harness, "spec", "spec_initial");

    await harness.waitFor((state) => !state.isCatalogLoading);
    expect(harness.getLatest().selection?.modelId).toBe("gpt-5");

    await harness.run(() => {
      harness.getLatest().handleSelectModelPair({
        runtimeKind: "opencode",
        providerId: "anthropic",
        modelId: "claude-sonnet",
      });
    });

    expect(harness.getLatest().selection?.modelId).toBe("claude-sonnet");

    await harness.run(() => {
      harness.getLatest().closeStartModal();
    });

    await openModal(harness, "spec", "spec_initial");

    expect(harness.getLatest().selection).toEqual({
      runtimeKind: "opencode",
      providerId: "openai",
      modelId: "gpt-5",
      variant: "high",
      profileId: "spec-agent",
    });

    await harness.unmount();
  });

  test("clears previous runtime model while switching to a runtime with a loading catalog", async () => {
    const catalogDeferred = Promise.withResolvers<AgentRuntimeCatalog>();
    const loadCatalog = mock(async (runtimeRef: RuntimeWorkingDirectoryRef) => {
      if (runtimeRef.runtimeKind === "claude") {
        return catalogDeferred.promise;
      }
      return runtimeCatalogFor(CATALOG);
    });
    const harness = createHookHarness(
      createBaseProps({
        loadCatalog,
        runtimeDefinitions: [OPENCODE_RUNTIME_DESCRIPTOR, CLAUDE_RUNTIME_DESCRIPTOR],
      }),
    );

    await harness.mount();

    await openModal(harness, "spec", "spec_initial");

    expect(harness.getLatest().selection?.modelId).toBe("gpt-5");

    await harness.waitFor(
      (state) =>
        state.modelPickerRuntimes.find((runtime) => runtime.descriptor.kind === "claude")?.resource
          .status === "loading",
    );

    await harness.run(() => {
      catalogDeferred.resolve(runtimeCatalogFor(CLAUDE_CATALOG));
    });
    await harness.waitFor(
      (state) =>
        state.modelPickerRuntimes.find((runtime) => runtime.descriptor.kind === "claude")?.resource
          .status === "ready",
    );
    await harness.run(() => {
      harness.getLatest().handleSelectModelPair({
        runtimeKind: "claude",
        providerId: "claude",
        modelId: "default",
      });
    });

    expect(harness.getLatest().selection).toEqual({
      runtimeKind: "claude",
      providerId: "claude",
      modelId: "default",
      variant: "high",
    });
    expect(harness.getLatest().variantOptions.map((option) => option.value)).toEqual([
      "low",
      "medium",
      "high",
      "xhigh",
      "max",
    ]);

    await harness.unmount();
  });

  test("clears stale model selection and exposes catalog errors when runtime catalog loading fails", async () => {
    const loadCatalog = mock(async (runtimeRef: RuntimeWorkingDirectoryRef) => {
      if (runtimeRef.runtimeKind === "claude") {
        throw new Error("Claude auth failed");
      }
      return runtimeCatalogFor(CATALOG);
    });
    const harness = createHookHarness(
      createBaseProps({
        loadCatalog,
        runtimeDefinitions: [OPENCODE_RUNTIME_DESCRIPTOR, CLAUDE_RUNTIME_DESCRIPTOR],
      }),
    );

    await harness.mount();

    await openModal(harness, "spec", "spec_initial");

    expect(harness.getLatest().selection?.modelId).toBe("gpt-5");

    await harness.waitFor(
      (state) =>
        state.modelPickerRuntimes.find((runtime) => runtime.descriptor.kind === "claude")?.resource
          .status === "failed",
    );

    expect(
      harness
        .getLatest()
        .modelPickerRuntimes.find((runtime) => runtime.descriptor.kind === "claude")?.resource,
    ).toEqual(expect.objectContaining({ status: "failed", error: "Claude auth failed" }));
    expect(harness.getLatest().selectedRuntimeKind).toBe("opencode");
    expect(harness.getLatest().selection?.modelId).toBe("gpt-5");

    await harness.unmount();
  });

  test("falls back to a valid start mode when initialStartMode is not allowed", async () => {
    const harness = createHookHarness(createBaseProps());

    await harness.mount();

    await openModal(harness, "spec", "spec_initial", { initialStartMode: "reuse" });

    expect(harness.getLatest().selectedStartMode).toBe("fresh");
    expect(harness.getLatest().availableStartModes).toEqual(["fresh"]);

    await harness.unmount();
  });

  test.each(["reuse", "fork"] as const)(
    "demotes %s starts without existing sessions and keeps runtime options fresh-compatible",
    async (initialStartMode) => {
      const harness = createHookHarness(
        createBaseProps({
          runtimeDefinitions: [
            FRESH_RUNTIME_DESCRIPTOR,
            REUSE_ONLY_RUNTIME_DESCRIPTOR,
            FORK_ONLY_RUNTIME_DESCRIPTOR,
          ],
        }),
      );

      await harness.mount();

      await openModal(harness, "build", "build_after_human_request_changes", {
        initialStartMode,
      });

      expect(harness.getLatest().selectedStartMode).toBe("fresh");
      expect(
        harness.getLatest().modelPickerRuntimes.map((runtime) => runtime.descriptor.kind),
      ).toEqual([FRESH_RUNTIME_KIND]);

      await harness.unmount();
    },
  );

  test("shows target branch selection for builder implementation starts and defaults to repo settings", async () => {
    const harness = createHookHarness(createBaseProps());

    await harness.mount();

    await openModal(harness, "build", "build_implementation_start");

    expect(harness.getLatest().showTargetBranchSelector).toBe(true);
    expect(harness.getLatest().selectedTargetBranch).toBe("refs/remotes/origin/main");

    await harness.unmount();
  });

  test("does not show target branch selection for builder review flows", async () => {
    const harness = createHookHarness(createBaseProps());

    await harness.mount();

    await openModal(harness, "build", "build_after_human_request_changes", {
      initialTargetBranch: {
        remote: "origin",
        branch: "release/2026.04",
      },
    });

    expect(harness.getLatest().showTargetBranchSelector).toBe(false);

    await openModal(harness, "build", "pull_request", {
      existingSessionOptions: [
        createExistingSessionWithModel({
          runtimeKind: "opencode",
          selectedModel: null,
          value: "session-build-pr",
        }),
      ],
    });

    expect(harness.getLatest().showTargetBranchSelector).toBe(true);

    await harness.unmount();
  });

  test("asks for a target branch when a configured local target does not exist", async () => {
    const harness = createHookHarness(
      createBaseProps({
        branches: [
          { name: "main", isCurrent: true, isRemote: false },
          { name: "release", isCurrent: false, isRemote: false },
        ],
      }),
    );

    await harness.mount();

    await openModal(harness, "build", "build_implementation_start", {
      initialTargetBranch: { branch: "missing-local" },
    });

    expect(harness.getLatest().selectedTargetBranch).toBe("");
    expect(harness.getLatest().targetBranchError).toBe(
      "Target branch missing-local does not exist in this repository. Choose another target branch.",
    );
    expect(harness.getLatest().targetBranchOptions.map((option) => option.value)).toEqual([
      "refs/heads/main",
      "refs/heads/release",
    ]);

    await harness.run(() => {
      harness.getLatest().handleSelectTargetBranch("refs/heads/main");
    });

    expect(harness.getLatest().selectedTargetBranch).toBe("refs/heads/main");
    expect(harness.getLatest().targetBranchError).toBeNull();

    await harness.unmount();
  });

  test("keeps a configured remote target selected without error when not yet fetched locally", async () => {
    const harness = createHookHarness(
      createBaseProps({
        branches: [
          { name: "main", isCurrent: true, isRemote: false },
          { name: "release", isCurrent: false, isRemote: false },
        ],
      }),
    );

    await harness.mount();

    await openModal(harness, "build", "build_implementation_start", {
      initialTargetBranch: { remote: "origin", branch: "main" },
    });

    expect(harness.getLatest().selectedTargetBranch).toBe("refs/remotes/origin/main");
    expect(harness.getLatest().targetBranchError).toBeNull();
    expect(harness.getLatest().targetBranchOptions.map((option) => option.value)).toEqual([
      "refs/heads/main",
      "refs/heads/release",
      "refs/remotes/origin/main",
    ]);

    await harness.unmount();
  });

  test("injects an upstream target branch option that matches the initialized selector value", async () => {
    const harness = createHookHarness(createBaseProps());

    await harness.mount();

    await openModal(harness, "build", "build_implementation_start", {
      initialTargetBranch: {
        branch: "@{upstream}",
      },
    });

    expect(harness.getLatest().selectedTargetBranch).toBe("@{upstream}");
    expect(harness.getLatest().targetBranchOptions).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          value: "@{upstream}",
          label: "@{upstream}",
        }),
      ]),
    );

    await harness.unmount();
  });

  test("falls back to repo default runtime when role runtime is missing", async () => {
    const harness = createHookHarness(
      createBaseProps({
        repoSettings: createRepoSettings(
          {
            spec: {
              providerId: "openai",
              modelId: "gpt-5",
              variant: "high",
              profileId: "spec-agent",
            },
          },
          {
            defaultModel: {
              runtimeKind: "opencode",
              providerId: "openai",
              modelId: "gpt-5",
              variant: "",
              profileId: "",
            },
          },
        ),
      }),
    );

    await harness.mount();

    await openModal(harness, "spec", "spec_initial");

    expect(harness.getLatest().selectedRuntimeKind).toBe("opencode");

    await harness.unmount();
  });

  test("recovers requested runtime selection after runtime definitions load", async () => {
    const loadCatalog = mock(async () => runtimeCatalogFor(CATALOG));
    const initialProps = createBaseProps({
      loadCatalog,
      runtimeDefinitions: [],
    });
    const harness = createHookHarness(initialProps);

    await harness.mount();

    await openModal(harness, "spec", "spec_initial");

    expect(harness.getLatest().selectedRuntimeKind).toBeNull();
    expect(loadCatalog).not.toHaveBeenCalled();

    await harness.update({
      ...initialProps,
      runtimeDefinitions: [OPENCODE_RUNTIME_DESCRIPTOR],
    });

    await harness.waitFor((state) => state.selectedRuntimeKind === "opencode");
    await harness.waitFor((state) => state.selection?.modelId === "gpt-5");

    expect(harness.getLatest().selection).toEqual({
      runtimeKind: "opencode",
      providerId: "openai",
      modelId: "gpt-5",
      variant: "high",
      profileId: "spec-agent",
    });
    expect(loadCatalog).toHaveBeenCalledWith({
      runnerId: TEST_RUNNER_ID,
      workspaceId: "workspace-1",
      runtimeKind: "opencode",
      workingDirectory: "/repo",
    });

    await harness.unmount();
  });

  test("selects an exact runtime, provider, and model pair in one action", async () => {
    const loadCatalog = mock(async ({ runtimeKind }: RuntimeWorkingDirectoryRef) => {
      return runtimeCatalogFor(runtimeKind === "codex" ? CODEX_CATALOG : CATALOG);
    });
    const harness = createHookHarness(
      createBaseProps({
        loadCatalog,
        runtimeDefinitions: [OPENCODE_RUNTIME_DESCRIPTOR, CODEX_RUNTIME_DESCRIPTOR],
      }),
    );

    await harness.mount();
    await openModal(harness, "spec", "spec_initial");
    await harness.waitFor((state) =>
      state.modelPickerRuntimes.some(
        (runtime) => runtime.descriptor.kind === "codex" && runtime.resource.catalog !== null,
      ),
    );

    await harness.run(() => {
      harness.getLatest().handleSelectModelPair({
        runtimeKind: "codex",
        providerId: "codex",
        modelId: "gpt-5.4-mini",
      });
    });

    expect(harness.getLatest().selectedRuntimeKind).toBe("codex");
    expect(harness.getLatest().selection).toEqual({
      runtimeKind: "codex",
      providerId: "codex",
      modelId: "gpt-5.4-mini",
      variant: "low",
    });

    await harness.unmount();
  });

  test("reuses the canonical runtime catalog cache across picker surfaces", async () => {
    const queryClient = new QueryClient();
    const claudeModel = CLAUDE_CATALOG.models[0];
    if (!claudeModel) {
      throw new Error("Expected Claude catalog fixture to include a model.");
    }
    const staleClaudeCatalog: AgentModelCatalog = {
      ...CLAUDE_CATALOG,
      models: [
        {
          ...claudeModel,
          variants: [],
        },
      ],
    };
    queryClient.setQueryData(
      catalogKeyFor("claude"),
      createRuntimeCatalogFixture({ models: staleClaudeCatalog }),
    );
    const loadCatalog = mock(async (runtimeRef: RuntimeWorkingDirectoryRef) => {
      return runtimeCatalogFor(runtimeRef.runtimeKind === "claude" ? CLAUDE_CATALOG : CATALOG);
    });
    const harness = createHookHarness(
      createBaseProps({
        loadCatalog,
        runtimeDefinitions: [OPENCODE_RUNTIME_DESCRIPTOR, CLAUDE_RUNTIME_DESCRIPTOR],
      }),
      { queryClient },
    );

    await harness.mount();

    await openModal(harness, "spec", "spec_initial");

    await harness.waitFor(
      (state) =>
        state.modelPickerRuntimes.find((runtime) => runtime.descriptor.kind === "claude")?.resource
          .status === "ready",
    );
    await harness.run(() => {
      harness.getLatest().handleSelectModelPair({
        runtimeKind: "claude",
        providerId: "claude",
        modelId: "default",
      });
    });
    await harness.waitFor((state) => state.selection?.runtimeKind === "claude");

    expect(loadCatalog).not.toHaveBeenCalledWith({
      runnerId: TEST_RUNNER_ID,
      workspaceId: "workspace-1",
      runtimeKind: "claude",
      workingDirectory: "/repo",
    });
    expect(harness.getLatest().variantOptions).toEqual([]);

    await harness.unmount();
    queryClient.clear();
  });

  test("shows cached model choices while host status loads", async () => {
    const props = createBaseProps();
    const queryClient = new QueryClient();
    queryClient.setQueryData(catalogKeyFor("opencode"), runtimeCatalogFor(CATALOG));
    const harness = createHookHarness(props, {
      queryClient,
      hostRuntimeStatusContext: createHostRuntimeStatusContextValue({ isLoading: true }),
    });
    try {
      await harness.mount();
      await openModal(harness, "spec", "spec_initial");
      expect(harness.getLatest().selection?.modelId).toBe("gpt-5");
      expect(harness.getLatest().isCatalogLoading).toBe(false);
    } finally {
      await harness.unmount();
      queryClient.clear();
    }
  });

  test("allows a workflow model choice while a stale catalog refreshes", async () => {
    const queryClient = new QueryClient();
    const runtimeRef = {
      runnerId: TEST_RUNNER_ID,
      workspaceId: "workspace-1",
      runtimeKind: "opencode" as const,
      workingDirectory: "/repo",
    };
    queryClient.setQueryData(
      runtimeCatalogQueryKeys.catalog(runtimeRef),
      runtimeCatalogFor(CATALOG),
      {
        updatedAt: 0,
      },
    );
    const refresh = Promise.withResolvers<AgentRuntimeCatalog>();
    const loadCatalog = mock(async () => refresh.promise);
    const props = createBaseProps({ loadCatalog });
    const harness = createHookHarness(props, { queryClient });

    try {
      await harness.mount();
      await openModal(harness, "spec", "spec_initial");
      await harness.waitFor(
        (state) =>
          loadCatalog.mock.calls.length > 0 &&
          state.modelPickerRuntimes[0]?.resource.status === "ready",
      );

      expect(loadCatalog).toHaveBeenCalledWith(runtimeRef);
      expect(harness.getLatest().isCatalogLoading).toBe(false);
      await harness.run(() => {
        harness.getLatest().handleSelectModelPair({
          runtimeKind: "opencode",
          providerId: "anthropic",
          modelId: "claude-sonnet",
        });
      });
      expect(harness.getLatest().selection?.modelId).toBe("claude-sonnet");
    } finally {
      refresh.resolve(runtimeCatalogFor(CATALOG));
      await harness.unmount();
      queryClient.clear();
    }
  });

  test("keeps a stale workflow catalog usable after its refresh fails", async () => {
    const queryClient = new QueryClient();
    const runtimeRef = {
      runnerId: TEST_RUNNER_ID,
      workspaceId: "workspace-1",
      runtimeKind: "opencode" as const,
      workingDirectory: "/repo",
    };
    queryClient.setQueryData(
      runtimeCatalogQueryKeys.catalog(runtimeRef),
      runtimeCatalogFor(CATALOG),
      {
        updatedAt: 0,
      },
    );
    const loadCatalog = mock(async (): Promise<AgentRuntimeCatalog> => {
      throw new Error("Catalog refresh failed");
    });
    const props = createBaseProps({ loadCatalog });
    const harness = createHookHarness(props, { queryClient });

    try {
      await harness.mount();
      await openModal(harness, "spec", "spec_initial");
      await harness.waitFor((state) => state.modelPickerRuntimes[0]?.resource.status === "failed");

      expect(harness.getLatest().modelPickerRuntimes[0]?.resource).toEqual(
        expect.objectContaining({ catalog: CATALOG, error: "Catalog refresh failed" }),
      );
      expect(harness.getLatest().catalogError).toBeNull();
      await harness.run(() => {
        harness.getLatest().handleSelectModelPair({
          runtimeKind: "opencode",
          providerId: "anthropic",
          modelId: "claude-sonnet",
        });
      });
      expect(harness.getLatest().selection?.modelId).toBe("claude-sonnet");
    } finally {
      await harness.unmount();
      queryClient.clear();
    }
  });

  test("preserves caller-selected model when opening modal", async () => {
    const harness = createHookHarness(createBaseProps());

    await harness.mount();

    await openModal(harness, "spec", "spec_initial", {
      selectedModel: {
        runtimeKind: "opencode",
        providerId: "anthropic",
        modelId: "claude-sonnet",
        variant: "default",
        profileId: "build-agent",
      },
    });

    expect(harness.getLatest().selection).toEqual({
      runtimeKind: "opencode",
      providerId: "anthropic",
      modelId: "claude-sonnet",
      variant: "default",
      profileId: "build-agent",
    });

    await harness.unmount();
  });

  test("initializes reusable session selection for reuse-capable launch actions", async () => {
    const harness = createHookHarness(createBaseProps());

    await harness.mount();

    await openModal(harness, "qa", "qa_review", {
      existingSessionOptions: [
        createExistingSessionWithModel({
          runtimeKind: "opencode",
          selectedModel: null,
          value: "session-2",
        }),
        createExistingSessionWithModel({
          runtimeKind: "opencode",
          selectedModel: null,
          value: "session-1",
        }),
      ],
      initialSourceSession: {
        runnerId: TEST_RUNNER_ID,
        externalSessionId: "session-1",
        runtimeKind: "opencode",
        workingDirectory: "/repo/worktree",
      },
    });

    expect(harness.getLatest().availableStartModes).toEqual(["fresh", "reuse"]);
    expect(harness.getLatest().selectedStartMode).toBe("reuse");
    expect(harness.getLatest().selectedSourceSessionValue).toBe("session-1");

    await harness.unmount();
  });

  test("falls back to the first valid reuse source session when the initial source id is stale", async () => {
    const harness = createHookHarness(createBaseProps());

    await harness.mount();

    await openModal(harness, "build", "pull_request", {
      existingSessionOptions: [
        createExistingSessionWithModel({ runtimeKind: "opencode", value: "session-fallback" }),
      ],
      initialSourceSession: {
        runnerId: TEST_RUNNER_ID,
        externalSessionId: "missing-session",
        runtimeKind: "opencode",
        workingDirectory: "/repo/worktree",
      },
    });

    expect(harness.getLatest().selectedStartMode).toBe("reuse");
    expect(harness.getLatest().selectedSourceSessionValue).toBe("session-fallback");
    expect(harness.getLatest().selection).toEqual({
      runtimeKind: "opencode",
      providerId: "openai",
      modelId: "gpt-5",
      variant: "high",
      profileId: "spec-agent",
    });

    await harness.unmount();
  });

  test("defaults to fresh when reuse is requested but no reusable sessions exist", async () => {
    const harness = createHookHarness(createBaseProps());

    await harness.mount();

    await openModal(harness, "qa", "qa_review", { existingSessionOptions: [] });

    expect(harness.getLatest().availableStartModes).toEqual(["fresh", "reuse"]);
    expect(harness.getLatest().selectedStartMode).toBe("fresh");
    expect(harness.getLatest().selectedSourceSessionValue).toBe("");

    await harness.unmount();
  });

  test("locks selection to selected source session model in reuse mode", async () => {
    const harness = createHookHarness(
      createBaseProps({
        runtimeDefinitions: [OPENCODE_RUNTIME_DESCRIPTOR],
      }),
    );

    await harness.mount();

    await openModal(harness, "build", "build_after_human_request_changes", {
      existingSessionOptions: [
        createExistingSessionWithModel({
          runtimeKind: "opencode",
          selectedModel: CLAUDE_SONNET_SELECTION,
          value: "session-newer",
        }),
        createExistingSessionWithModel({ runtimeKind: "opencode", value: "session-older" }),
      ],
      initialSourceSession: {
        runnerId: TEST_RUNNER_ID,
        externalSessionId: "session-older",
        runtimeKind: "opencode",
        workingDirectory: "/repo/worktree",
      },
    });

    expect(harness.getLatest().selectedStartMode).toBe("reuse");
    expect(harness.getLatest().selectedRuntimeKind).toBe("opencode");
    expect(harness.getLatest().selection).toEqual({
      runtimeKind: "opencode",
      providerId: "openai",
      modelId: "gpt-5",
      variant: "high",
      profileId: "spec-agent",
    });

    await harness.run(() => {
      harness.getLatest().handleSelectSourceSessionValue("session-newer");
    });

    expect(harness.getLatest().selectedRuntimeKind).toBe("opencode");
    expect(harness.getLatest().selection).toEqual({
      runtimeKind: "opencode",
      providerId: "anthropic",
      modelId: "claude-sonnet",
      variant: "default",
      profileId: "build-agent",
    });

    await harness.unmount();
  });

  test("restores source-session model state when switching back to reuse for pull request generation", async () => {
    const harness = createHookHarness(
      createBaseProps({
        runtimeDefinitions: [OPENCODE_RUNTIME_DESCRIPTOR],
      }),
    );

    await harness.mount();

    await openModal(harness, "build", "pull_request", {
      existingSessionOptions: [
        createExistingSessionWithModel({
          runtimeKind: "opencode",
          selectedModel: CLAUDE_SONNET_SELECTION,
          value: "session-pr-2",
        }),
        createExistingSessionWithModel({ runtimeKind: "opencode", value: "session-pr-1" }),
      ],
      initialSourceSession: {
        runnerId: TEST_RUNNER_ID,
        externalSessionId: "session-pr-1",
        runtimeKind: "opencode",
        workingDirectory: "/repo/worktree",
      },
    });

    expect(harness.getLatest().availableStartModes).toEqual(["reuse", "fork"]);
    expect(harness.getLatest().selectedStartMode).toBe("reuse");
    expect(harness.getLatest().selectedSourceSessionValue).toBe("session-pr-1");
    expect(harness.getLatest().selection).toEqual({
      runtimeKind: "opencode",
      providerId: "openai",
      modelId: "gpt-5",
      variant: "high",
      profileId: "spec-agent",
    });

    await harness.run(() => {
      harness.getLatest().handleSelectStartMode("fork");
    });

    expect(harness.getLatest().selectedStartMode).toBe("fork");
    expect(harness.getLatest().selectedSourceSessionValue).toBe("session-pr-1");
    expect(harness.getLatest().selectedRuntimeKind).toBe("opencode");
    expect(harness.getLatest().selection).toEqual({
      runtimeKind: "opencode",
      providerId: "openai",
      modelId: "gpt-5",
      variant: "high",
      profileId: "spec-agent",
    });

    await harness.run(() => {
      harness.getLatest().handleSelectSourceSessionValue("session-pr-2");
    });

    expect(harness.getLatest().selectedSourceSessionValue).toBe("session-pr-2");
    expect(harness.getLatest().selectedRuntimeKind).toBe("opencode");
    expect(harness.getLatest().selection).toEqual({
      runtimeKind: "opencode",
      providerId: "anthropic",
      modelId: "claude-sonnet",
      variant: "default",
      profileId: "build-agent",
    });

    await harness.run(() => {
      harness.getLatest().handleSelectStartMode("reuse");
    });

    expect(harness.getLatest().selectedStartMode).toBe("reuse");
    expect(harness.getLatest().selectedSourceSessionValue).toBe("session-pr-2");
    expect(harness.getLatest().selectedRuntimeKind).toBe("opencode");
    expect(harness.getLatest().selection).toEqual({
      runtimeKind: "opencode",
      providerId: "anthropic",
      modelId: "claude-sonnet",
      variant: "default",
      profileId: "build-agent",
    });

    await harness.unmount();
  });

  test("filters picker runtimes by the selected start mode without selecting fallbacks", async () => {
    const loadCatalog = mock(async ({ runtimeKind }: RuntimeWorkingDirectoryRef) =>
      runtimeCatalogFor({
        ...CATALOG,
        runtime:
          runtimeKind === FORK_RUNTIME_KIND ? FORK_RUNTIME_DESCRIPTOR : REUSE_RUNTIME_DESCRIPTOR,
      }),
    );
    const harness = createHookHarness(
      createBaseProps({
        loadCatalog,
        repoSettings: createBuildRepoSettingsForRuntime(REUSE_RUNTIME_KIND),
        runtimeDefinitions: [REUSE_RUNTIME_DESCRIPTOR, FORK_RUNTIME_DESCRIPTOR],
      }),
    );

    await harness.mount();

    await openModal(harness, "build", "pull_request", {
      existingSessionOptions: [
        createExistingSessionWithModel({
          value: "session-pr-runtime",
          runtimeKind: REUSE_RUNTIME_KIND,
        }),
      ],
    });

    expect(harness.getLatest().selectedStartMode).toBe("reuse");
    expect(
      harness.getLatest().modelPickerRuntimes.map((runtime) => runtime.descriptor.kind),
    ).toEqual([REUSE_RUNTIME_KIND]);
    expect(harness.getLatest().selectedRuntimeKind).toBe(REUSE_RUNTIME_KIND);

    await harness.run(() => {
      harness.getLatest().handleSelectStartMode("fork");
    });

    expect(
      harness.getLatest().modelPickerRuntimes.map((runtime) => runtime.descriptor.kind),
    ).toEqual([FORK_RUNTIME_KIND]);
    await harness.waitFor((state) => state.selectedRuntimeKind === null);
    await harness.waitFor((state) => state.selection === null);

    await harness.waitFor(
      (state) =>
        state.modelPickerRuntimes.find((runtime) => runtime.descriptor.kind === FORK_RUNTIME_KIND)
          ?.resource.status === "ready",
    );
    await harness.run(() => {
      harness.getLatest().handleSelectModelPair({
        runtimeKind: FORK_RUNTIME_KIND,
        providerId: "openai",
        modelId: "gpt-5",
      });
    });
    await harness.waitFor((state) => state.selectedRuntimeKind === FORK_RUNTIME_KIND);
    await harness.waitFor((state) => state.selection?.runtimeKind === FORK_RUNTIME_KIND);

    await harness.run(() => {
      harness.getLatest().handleSelectStartMode("reuse");
    });

    expect(
      harness.getLatest().modelPickerRuntimes.map((runtime) => runtime.descriptor.kind),
    ).toEqual([REUSE_RUNTIME_KIND]);
    await harness.waitFor((state) => state.selectedRuntimeKind === REUSE_RUNTIME_KIND);
    await harness.waitFor((state) => state.selection?.runtimeKind === REUSE_RUNTIME_KIND);

    await harness.unmount();
  });

  test("clears runtime and model selection when no runtime supports the selected mode", async () => {
    const harness = createHookHarness(
      createBaseProps({
        repoSettings: createBuildRepoSettingsForRuntime(REUSE_RUNTIME_KIND),
        runtimeDefinitions: [REUSE_RUNTIME_DESCRIPTOR],
      }),
    );

    await harness.mount();

    await openModal(harness, "build", "pull_request", {
      existingSessionOptions: [
        createExistingSessionWithModel({
          value: "session-pr-no-fork",
          runtimeKind: REUSE_RUNTIME_KIND,
        }),
      ],
    });

    expect(harness.getLatest().selectedRuntimeKind).toBe(REUSE_RUNTIME_KIND);

    await harness.run(() => {
      harness.getLatest().handleSelectStartMode("fork");
    });

    expect(harness.getLatest().modelPickerRuntimes).toEqual([]);
    await harness.waitFor((state) => state.selectedRuntimeKind === null);
    await harness.waitFor((state) => state.selection === null);

    await harness.unmount();
  });

  test("does not reuse a source-session runtime that lacks reuse support", async () => {
    const harness = createHookHarness(
      createBaseProps({
        runtimeDefinitions: [FORK_RUNTIME_DESCRIPTOR],
        repoSettings: {
          ...createRepoSettings(),
        },
      }),
    );

    await harness.mount();

    await openModal(harness, "build", "pull_request", {
      existingSessionOptions: [
        createExistingSessionWithModel({
          value: "session-pr-fork-runtime",
          runtimeKind: FORK_RUNTIME_KIND,
        }),
      ],
    });

    expect(harness.getLatest().selectedStartMode).toBe("reuse");
    expect(harness.getLatest().modelPickerRuntimes).toEqual([]);
    await harness.waitFor((state) => state.selectedRuntimeKind === null);
    await harness.waitFor((state) => state.selection === null);

    await harness.unmount();
  });

  test("clears locked selection when reused source session has no model", async () => {
    const harness = createHookHarness(createBaseProps());

    await harness.mount();

    await openModal(harness, "build", "build_after_human_request_changes", {
      existingSessionOptions: [
        createExistingSessionWithModel({ runtimeKind: "opencode", value: "session-with-model" }),
        createExistingSessionWithModel({
          runtimeKind: "opencode",
          selectedModel: null,
          value: "session-without-model",
        }),
      ],
      initialSourceSession: {
        runnerId: TEST_RUNNER_ID,
        externalSessionId: "session-with-model",
        runtimeKind: "opencode",
        workingDirectory: "/repo/worktree",
      },
    });

    expect(harness.getLatest().selection).toEqual({
      runtimeKind: "opencode",
      providerId: "openai",
      modelId: "gpt-5",
      variant: "high",
      profileId: "spec-agent",
    });

    await harness.run(() => {
      harness.getLatest().handleSelectSourceSessionValue("session-without-model");
    });

    expect(harness.getLatest().selection).toBeNull();

    await harness.unmount();
  });

  test("uses the source runtime when forking a session without a persisted model", async () => {
    const loadCatalog = mock(async ({ runtimeKind }: RuntimeWorkingDirectoryRef) =>
      runtimeCatalogFor(runtimeKind === "claude" ? CLAUDE_CATALOG : CATALOG),
    );
    const harness = createHookHarness(
      createBaseProps({
        loadCatalog,
        runtimeDefinitions: [OPENCODE_RUNTIME_DESCRIPTOR, CLAUDE_RUNTIME_DESCRIPTOR],
      }),
    );

    await harness.mount();

    await openModal(harness, "build", "pull_request", {
      initialStartMode: "fork",
      existingSessionOptions: [
        createExistingSessionWithModel({
          runtimeKind: "claude",
          selectedModel: null,
          value: "claude-session-without-model",
        }),
      ],
    });

    expect(harness.getLatest().selectedRuntimeKind).toBe("claude");
    await harness.waitFor((state) => state.selection?.runtimeKind === "claude");
    expect(harness.getLatest().selection).toEqual({
      runtimeKind: "claude",
      providerId: "claude",
      modelId: "default",
      variant: "low",
    });
    expect(loadCatalog).toHaveBeenCalledWith({
      runnerId: TEST_RUNNER_ID,
      workspaceId: "workspace-1",
      runtimeKind: "claude",
      workingDirectory: "/repo",
    });

    await harness.unmount();
  });

  test("revalidates a fork source model when its catalog loads", async () => {
    const catalogDeferred = Promise.withResolvers<AgentRuntimeCatalog>();
    const loadCatalog = mock(async () => catalogDeferred.promise);
    const props = createBaseProps({ loadCatalog });
    const harness = createHookHarness(props);

    await harness.mount();

    await openModal(harness, "build", "pull_request", {
      initialStartMode: "fork",
      existingSessionOptions: [
        createExistingSessionWithModel({
          runtimeKind: "opencode",
          selectedModel: {
            runtimeKind: "opencode",
            providerId: "openai",
            modelId: "retired-model",
            variant: "legacy",
          },
          value: "session-with-stale-model",
        }),
      ],
    });

    expect(harness.getLatest().selection).toEqual({
      runtimeKind: "opencode",
      providerId: "openai",
      modelId: "retired-model",
      variant: "legacy",
    });

    await harness.run(() => {
      catalogDeferred.resolve(runtimeCatalogFor(CATALOG));
    });
    await harness.waitFor((state) => !state.isCatalogLoading, 1_000);

    expect(harness.getLatest().selection).toBeNull();

    await harness.unmount();
  });

  test("preserves a fork source model while its runtime catalog loads", async () => {
    const catalogDeferred = Promise.withResolvers<AgentRuntimeCatalog>();
    const loadCatalog = mock(async () => catalogDeferred.promise);
    const harness = createHookHarness(
      createBaseProps({
        loadCatalog,
        runtimeDefinitions: [OPENCODE_RUNTIME_DESCRIPTOR, CLAUDE_RUNTIME_DESCRIPTOR],
      }),
    );

    await harness.mount();

    await openModal(harness, "build", "pull_request", {
      initialStartMode: "fork",
      existingSessionOptions: [
        createExistingSessionWithModel({
          runtimeKind: "claude",
          selectedModel: {
            runtimeKind: "claude",
            providerId: "claude",
            modelId: "gpt-5.6-luna",
            variant: "high",
          },
          value: "claude-source-session",
        }),
      ],
    });

    expect(harness.getLatest().selectedRuntimeKind).toBe("claude");
    expect(harness.getLatest().selection).toEqual({
      runtimeKind: "claude",
      providerId: "claude",
      modelId: "gpt-5.6-luna",
      variant: "high",
    });

    await harness.run(() => {
      catalogDeferred.resolve(
        runtimeCatalogFor({
          ...CLAUDE_CATALOG,
          models: [
            {
              id: "gpt-5.6-luna",
              providerId: "claude",
              providerName: "Claude",
              modelId: "gpt-5.6-luna",
              modelName: "GPT-5.6 Luna",
              variants: ["high"],
            },
          ],
          defaultModelsByProvider: {
            claude: "gpt-5.6-luna",
          },
        }),
      );
    });
    await harness.waitFor((state) => state.isCatalogLoading === false);

    expect(harness.getLatest().selection).toEqual({
      runtimeKind: "claude",
      providerId: "claude",
      modelId: "gpt-5.6-luna",
      variant: "high",
    });

    await harness.unmount();
  });

  test("normalizes a stale source session id back to the first valid option in reuse mode", async () => {
    const harness = createHookHarness(createBaseProps());

    await harness.mount();

    await openModal(harness, "build", "build_after_human_request_changes", {
      existingSessionOptions: [
        createExistingSessionWithModel({
          runtimeKind: "opencode",
          selectedModel: CLAUDE_SONNET_SELECTION,
          value: "session-valid",
        }),
      ],
    });

    await harness.run(() => {
      harness.getLatest().handleSelectSourceSessionValue("missing-session");
    });

    expect(harness.getLatest().selectedSourceSessionValue).toBe("session-valid");
    expect(harness.getLatest().selection).toEqual({
      runtimeKind: "opencode",
      providerId: "anthropic",
      modelId: "claude-sonnet",
      variant: "default",
      profileId: "build-agent",
    });

    await harness.unmount();
  });
});

test.each([
  { supported: true, active: false, allowed: true },
  { supported: false, active: false, allowed: false },
  { supported: true, active: true, allowed: false },
])(
  "Antigravity Fork existing with profile support $supported and active source $active",
  async ({ supported, active, allowed }) => {
    const descriptor = structuredClone(ANTIGRAVITY_RUNTIME_DESCRIPTOR);
    const harness = createHookHarness(
      createBaseProps({
        repoSettings: createBuildRepoSettingsForRuntime("antigravity"),
        runtimeDefinitions: [descriptor],
        loadCatalog: async () => runtimeCatalogFor({ ...CATALOG, runtime: descriptor }),
      }),
      {
        hostRuntimeStatusContext: createHostRuntimeStatusContextValue({
          statusByKind: {
            antigravity: createHostRuntimeStatusFixture({
              kind: "antigravity",
              antigravitySessionFork: supported,
            }),
          },
        }),
      },
    );
    await harness.mount();
    try {
      await openModal(harness, "build", "pull_request", {
        existingSessionOptions: [
          {
            ...createExistingSessionWithModel({ value: "session", runtimeKind: "antigravity" }),
            active,
          },
        ],
      });
      expect(harness.getLatest().availableStartModes.includes("fork")).toBe(allowed);
      if (allowed) {
        await harness.run(() => harness.getLatest().handleSelectStartMode("fork"));
        expect(harness.getLatest().selectedRuntimeKind).toBe("antigravity");
        expect(
          harness.getLatest().selectedRuntimeDescriptor?.capabilities.sessionLifecycle
            .supportsSessionFork,
        ).toBe(true);
      }
    } finally {
      await harness.unmount();
    }
  },
);

describe("useSessionStartModalState runner switch", () => {
  const REMOTE_RUNNER_ID = "22222222-2222-4222-8222-222222222222";
  const REMOTE_CHECKOUT = {
    workspaceId: "workspace-1",
    runnerId: REMOTE_RUNNER_ID,
    repoPath: "/remote/repo",
  };
  const REMOTE_CODEX_OTHER: AgentModelCatalog = {
    runtime: CODEX_RUNTIME_DESCRIPTOR,
    models: [
      catalogModel("codex", "Codex", "gpt-5.4-other", "GPT-5.4 Other", { variants: ["low"] }),
    ],
    defaultModelsByProvider: { codex: "gpt-5.4-other" },
  };
  const openAndSelectCodexMini = async (
    harness: ReturnType<typeof createHookHarness>,
    requestId: string,
    extraIntent: Partial<SessionStartModalIntent> = {},
  ) => {
    await openModal(harness, "build", "build_implementation_start", { requestId, ...extraIntent });
    await harness.waitFor(
      (state) =>
        !state.isCatalogLoading &&
        state.modelPickerRuntimes.length === 2 &&
        state.modelPickerRuntimes.every((runtime) => runtime.resource.status === "ready"),
    );
    await harness.run(() => {
      harness.getLatest().handleSelectModelPair({
        runtimeKind: "codex",
        providerId: "codex",
        modelId: "gpt-5.4-mini",
      });
    });
  };

  test("keeps the chosen model when available on the new runner while resetting branch and directory", async () => {
    const remoteCatalogDeferred = Promise.withResolvers<AgentRuntimeCatalog>();
    const baseProps = createBaseProps({
      loadCatalog: mock(async (ref: RuntimeWorkingDirectoryRef) => {
        if (ref.runnerId === TEST_RUNNER_ID) {
          return runtimeCatalogFor(ref.runtimeKind === "codex" ? CODEX_CATALOG : CATALOG);
        }
        return ref.runtimeKind === "codex"
          ? remoteCatalogDeferred.promise
          : runtimeCatalogFor(CATALOG);
      }),
      runtimeDefinitions: [OPENCODE_RUNTIME_DESCRIPTOR, CODEX_RUNTIME_DESCRIPTOR],
    });
    const harness = createHookHarness(baseProps);
    try {
      await harness.mount();
      await openAndSelectCodexMini(harness, "req-keep", {
        targetWorkingDirectory: "/local/worktree",
      });
      await harness.run(() => harness.getLatest().handleSelectTargetBranch("origin/feature"));

      await harness.update({ ...baseProps, workspaceCheckout: REMOTE_CHECKOUT });
      expect(harness.getLatest().selectedTargetBranch).toBe("refs/remotes/origin/main");
      expect(harness.getLatest().intent?.targetWorkingDirectory).toBeUndefined();
      expect(harness.getLatest().selection?.modelId).toBe("gpt-5.4-mini");

      await harness.run(() => remoteCatalogDeferred.resolve(runtimeCatalogFor(CODEX_CATALOG)));
      await harness.waitFor((state) => !state.isCatalogLoading);
      expect(harness.getLatest().selection?.modelId).toBe("gpt-5.4-mini");
    } finally {
      remoteCatalogDeferred.resolve(runtimeCatalogFor(CODEX_CATALOG));
      await harness.unmount();
    }
  });

  test.each([
    { name: "model missing from catalog", disableRemoteCodex: false },
    { name: "runtime disabled on new runner", disableRemoteCodex: true },
  ])("resets without flashing a fallback model when $name", async ({ disableRemoteCodex }) => {
    const observedModels: (string | null)[] = [];
    let recordObserved = false;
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
    const baseProps = createBaseProps({
      loadCatalog: mock(async (ref: RuntimeWorkingDirectoryRef) => {
        if (ref.runtimeKind === "codex") {
          return runtimeCatalogFor(
            ref.runnerId === TEST_RUNNER_ID || disableRemoteCodex
              ? CODEX_CATALOG
              : REMOTE_CODEX_OTHER,
          );
        }
        return runtimeCatalogFor(CATALOG);
      }),
      runtimeDefinitions: [OPENCODE_RUNTIME_DESCRIPTOR, CODEX_RUNTIME_DESCRIPTOR],
    });
    const harness = createHookHarness(baseProps, {
      hostRuntimeStatusContext: createHostRuntimeStatusContextValue({
        forRunner: (id) => (id === REMOTE_RUNNER_ID ? remoteStatus : localStatus),
      }),
      onRender: (state) => {
        if (recordObserved) observedModels.push(state.selection?.modelId ?? null);
      },
    });
    try {
      await harness.mount();
      await openAndSelectCodexMini(harness, `req-${disableRemoteCodex ? "disabled" : "missing"}`);
      recordObserved = true;
      await harness.update({ ...baseProps, workspaceCheckout: REMOTE_CHECKOUT });
      await harness.waitFor(
        (state) =>
          !state.isCatalogLoading &&
          state.selectedRuntimeKind === "opencode" &&
          state.selection?.modelId === "claude-sonnet",
      );
      expect(observedModels).not.toContain("gpt-5.4-other");
    } finally {
      await harness.unmount();
    }
  });

  test("adopts the new runner default when untouched, but keeps an explicit intent model", async () => {
    const localProps = createBaseProps({
      loadCatalog: mock(async (ref: RuntimeWorkingDirectoryRef) =>
        runtimeCatalogFor(ref.runtimeKind === "codex" ? CODEX_CATALOG : CATALOG),
      ),
      runtimeDefinitions: [OPENCODE_RUNTIME_DESCRIPTOR, CODEX_RUNTIME_DESCRIPTOR],
    });
    const remoteRepoSettings = createRepoSettings({
      build: {
        runtimeKind: "codex",
        providerId: "codex",
        modelId: "gpt-5.4-mini",
        variant: "medium",
        profileId: "",
      },
    });
    const harness = createHookHarness(localProps);
    try {
      await harness.mount();
      await openModal(harness, "build", "build_implementation_start", {
        requestId: "req-untouched",
      });
      await harness.waitFor((state) => !state.isCatalogLoading);
      await harness.update({
        ...localProps,
        repoSettings: remoteRepoSettings,
        workspaceCheckout: REMOTE_CHECKOUT,
      });
      await harness.waitFor(
        (state) => !state.isCatalogLoading && state.selection?.modelId === "gpt-5.4-mini",
      );

      await harness.run(() => harness.getLatest().closeStartModal());
      await harness.update(localProps);
      await openModal(harness, "build", "build_implementation_start", {
        requestId: "req-explicit-intent",
        selectedModel: {
          runtimeKind: "opencode",
          providerId: "openai",
          modelId: "gpt-5",
          variant: "high",
        },
      });
      await harness.waitFor((state) => !state.isCatalogLoading);
      await harness.update({
        ...localProps,
        repoSettings: remoteRepoSettings,
        workspaceCheckout: REMOTE_CHECKOUT,
      });
      await harness.waitFor((state) => !state.isCatalogLoading);
      expect(harness.getLatest().selection?.modelId).toBe("gpt-5");

      // Editing effort after opening with repoSettings=null locks the runtime across runner switch.
      await harness.run(() => harness.getLatest().closeStartModal());
      await harness.update({ ...localProps, repoSettings: null });
      await openModal(harness, "build", "build_implementation_start", {
        requestId: "req-effort-edited",
      });
      await harness.update(localProps);
      await harness.waitFor(
        (state) => !state.isCatalogLoading && state.selection?.modelId === "claude-sonnet",
      );
      await harness.run(() => harness.getLatest().handleSelectVariant("default"));
      await harness.update({
        ...localProps,
        repoSettings: remoteRepoSettings,
        workspaceCheckout: REMOTE_CHECKOUT,
      });
      await harness.waitFor((state) => !state.isCatalogLoading);
      expect(harness.getLatest().selectedRuntimeKind).toBe("opencode");
      expect(harness.getLatest().selection).toMatchObject({
        runtimeKind: "opencode",
        modelId: "claude-sonnet",
        variant: "default",
      });
    } finally {
      await harness.unmount();
    }
  });

  test("keeps preserved selection visible when the new runner reports a runtime-status error", async () => {
    const localStatus = createHostRuntimeStatusContextValue();
    const remoteErrorStatus = createHostRuntimeStatusContextValue({
      isCurrent: false,
      isLoading: false,
      readError: "Failed to read runtime settings.",
      profilesById: {},
      statusByKind: {},
    });
    const baseProps = createBaseProps({
      loadCatalog: mock(async (ref: RuntimeWorkingDirectoryRef) =>
        runtimeCatalogFor(ref.runtimeKind === "codex" ? CODEX_CATALOG : CATALOG),
      ),
      runtimeDefinitions: [OPENCODE_RUNTIME_DESCRIPTOR, CODEX_RUNTIME_DESCRIPTOR],
    });
    const harness = createHookHarness(baseProps, {
      hostRuntimeStatusContext: createHostRuntimeStatusContextValue({
        forRunner: (id) => (id === REMOTE_RUNNER_ID ? remoteErrorStatus : localStatus),
      }),
    });
    try {
      await harness.mount();
      await openAndSelectCodexMini(harness, "req-runtime-error");
      await harness.update({ ...baseProps, workspaceCheckout: REMOTE_CHECKOUT });
      expect(harness.getLatest().isCatalogLoading).toBe(false);
      expect(harness.getLatest().selection?.modelId).toBe("gpt-5.4-mini");
    } finally {
      await harness.unmount();
    }
  });
});
