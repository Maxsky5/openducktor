import { createEmptyComposerDraft } from "@openducktor/frontend-core/drafts/agent-chat-composer-draft";
import { catalogModel } from "@openducktor/frontend-core/test-support/shared-test-fixtures";
import { EMPTY_SELECTED_SESSION_RUNTIME_DATA } from "@openducktor/frontend-core/types/selected-session-runtime-data";
import { describe, expect, mock, test } from "bun:test";
import { MANUAL_SESSION_COMPACTION_SLASH_COMMAND } from "@openducktor/contracts";
import {
  CODEX_RUNTIME_DESCRIPTOR,
  OPENCODE_RUNTIME_DESCRIPTOR,
  type RepoRuntimeRef,
  type RuntimeDescriptor,
} from "@openducktor/contracts";
import type {
  AgentFileSearchResult,
  AgentModelCatalog,
  AgentModelSelection,
  AgentRuntimeCatalog,
  AgentSlashCommandCatalog,
  AgentSubagentCatalog,
  RuntimeWorkingDirectoryRef,
} from "@openducktor/core";
import { toAgentSessionIdentity } from "@openducktor/frontend-core/lib/agent-session-identity";
import type { RuntimeDefinitionsContextValue } from "@openducktor/frontend-core/app-state/app-state-contexts";
import { createSessionMessagesState } from "@openducktor/frontend-core/sessions/agent-orchestrator/support/messages";
import {
  createRuntimeDefinitionsContextValue,
  createRuntimeHookHarness,
} from "@openducktor/frontend-core/test-support/runtime-hook-harness";
import type {
  AgentChatMessage,
  AgentSessionIdentity,
  AgentSessionState,
  SessionMessagesState,
} from "@openducktor/frontend-core/types/agent-orchestrator";
import {
  createHostRuntimeStatusContextValue,
  createHostRuntimeStatusFixture,
  createRepoSettingsInputFixture,
} from "@/test-utils/shared-test-fixtures";
import type { HostRuntimeStatusContextValue, RepoSettingsInput } from "@/types/state-slices";
import { createAgentSessionFixture, createSelectedSession } from "../agent-studio-test-utils";
import { useClientConnection } from "@openducktor/frontend-core/connection/client-connection-react";
import { agentStudioChatDraftScopeKey } from "@openducktor/frontend-core/sessions/composer/agent-studio-chat-draft";
import { useAgentStudioChatComposer } from "./use-agent-studio-chat-composer";
import {
  TEST_RUNNER_ID,
  testWorkspaceCheckout,
} from "@openducktor/frontend-core/test-support/runner-fixture";
import { createFavoriteStateFixture } from "@openducktor/frontend-core/test-support/favorite-state-fixture";

let messageCounter = 0;

type HookArgs = Parameters<typeof useAgentStudioChatComposer>[0];
type BasePropsOverrides = Partial<Omit<HookArgs, "selectedSession">> & {
  loadedSession?: AgentSessionState | null;
  selectedSessionIdentity?: AgentSessionIdentity | null;
  selectedSessionModel?: AgentSessionState["selectedModel"];
  sessionRuntimeData?: HookArgs["selectedSession"]["runtimeData"];
};

const runtimeCatalog = ({
  models,
  slashCommands,
  subagents,
}: {
  models?: AgentModelCatalog;
  slashCommands?: AgentSlashCommandCatalog;
  subagents?: AgentSubagentCatalog;
} = {}): AgentRuntimeCatalog => {
  const catalog: AgentRuntimeCatalog = {};
  if (models !== undefined) {
    catalog.models = { status: "available", catalog: models };
  }
  if (slashCommands !== undefined) {
    catalog.slashCommands = { status: "available", catalog: slashCommands };
  }
  if (subagents !== undefined) {
    catalog.subagents = { status: "available", catalog: subagents };
  }
  return catalog;
};

const CATALOG: AgentModelCatalog = {
  runtime: OPENCODE_RUNTIME_DESCRIPTOR,
  models: [
    catalogModel("openai", "OpenAI", "gpt-5", "GPT-5", {
      variants: ["default", "high"],
      contextWindow: 200_000,
      outputLimit: 8_192,
    }),
    catalogModel("anthropic", "Anthropic", "claude-sonnet", "Claude Sonnet"),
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

const ALTERNATE_CATALOG: AgentModelCatalog = {
  runtime: OPENCODE_RUNTIME_DESCRIPTOR,
  models: [
    catalogModel("anthropic", "Anthropic", "claude-opus", "Claude Opus", {
      variants: ["extended"],
      contextWindow: 300_000,
    }),
  ],
  defaultModelsByProvider: {
    anthropic: "claude-opus",
  },
  profiles: [
    {
      name: "planner-agent",
      mode: "primary",
      hidden: false,
      color: "#0ea5e9",
    },
  ],
};

const SUBAGENT_CATALOG: AgentSubagentCatalog = {
  subagents: [
    {
      id: "reviewer",
      name: "reviewer",
      label: "Reviewer",
    },
  ],
};

const CATALOG_WITHOUT_PROFILES: AgentModelCatalog = {
  ...CATALOG,
  profiles: [],
};

const CATALOG_WITH_TRANSPORT_MODEL_IDS: AgentModelCatalog = {
  runtime: OPENCODE_RUNTIME_DESCRIPTOR,
  models: [
    {
      id: "gpt-5",
      providerId: "openai",
      providerName: "OpenAI",
      modelId: "gpt-5",
      modelName: "GPT-5",
      variants: ["medium", "high"],
    },
    {
      id: "claude-sonnet",
      providerId: "anthropic",
      providerName: "Anthropic",
      modelId: "claude-sonnet",
      modelName: "Claude Sonnet",
      variants: ["default"],
    },
  ],
  defaultModelsByProvider: {
    openai: "gpt-5",
  },
};

const CODEX_CATALOG: AgentModelCatalog = {
  runtime: CODEX_RUNTIME_DESCRIPTOR,
  models: [catalogModel("openai", "OpenAI", "gpt-5", "GPT-5", { variants: ["default"] })],
  defaultModelsByProvider: {
    openai: "gpt-5",
  },
  profiles: [],
};

const FILE_SEARCH_RESULTS: AgentFileSearchResult[] = [
  {
    id: "src/main.ts",
    path: "src/main.ts",
    name: "main.ts",
    kind: "code",
  },
];

const createRepoSettings = (
  specDefault: RepoSettingsInput["agentDefaults"]["spec"] | null,
  defaultModel: RepoSettingsInput["defaultModel"] = {
    runtimeKind: "opencode",
    providerId: "openai",
    modelId: "gpt-5",
    variant: "",
    profileId: "",
  },
): RepoSettingsInput =>
  createRepoSettingsInputFixture({
    defaultModel,
    agentDefaults: { spec: specDefault, planner: null, build: null, qa: null },
  });

type CreateLoadedSessionOverrides = Partial<Omit<AgentSessionState, "messages">> & {
  messages?: AgentChatMessage[] | SessionMessagesState;
};

const createLoadedSession = (overrides: CreateLoadedSessionOverrides = {}) =>
  createAgentSessionFixture({
    selectedModel: {
      runtimeKind: "opencode",
      providerId: "openai",
      modelId: "gpt-5",
      variant: "default",
      profileId: "spec-agent",
    },
    ...overrides,
  });

const useComposerOfConnection = (args: HookArgs) => ({
  ...useAgentStudioChatComposer(args),
  chatStarts: useClientConnection().chatStarts,
});

const createHookHarness = (
  initialProps: HookArgs,
  {
    runtimeDefinitions = [OPENCODE_RUNTIME_DESCRIPTOR],
    availableRuntimeDefinitions = runtimeDefinitions,
    runtimeStatus = createHostRuntimeStatusContextValue(),
    loadCatalog = async () => runtimeCatalog({ models: CATALOG }),
    loadFileSearch = async () => [],
  }: {
    runtimeDefinitions?: RuntimeDescriptor[];
    availableRuntimeDefinitions?: RuntimeDescriptor[];
    runtimeStatus?: HostRuntimeStatusContextValue;
    loadCatalog?: RuntimeDefinitionsContextValue["loadRepoRuntimeCatalog"];
    loadFileSearch?: RuntimeDefinitionsContextValue["loadRepoRuntimeFileSearch"];
  } = {},
) =>
  createRuntimeHookHarness(useComposerOfConnection, initialProps, {
    runtimeDefinitionsContext: createRuntimeDefinitionsContextValue({
      runtimeDefinitions,
      availableRuntimeDefinitions,
      loadRepoRuntimeCatalog: loadCatalog,
      loadRepoRuntimeFileSearch: loadFileSearch,
    }),
    hostRuntimeStatusContext: runtimeStatus,
  });

const createAssistantMessage = (
  overrides: Partial<Extract<NonNullable<AgentChatMessage["meta"]>, { kind: "assistant" }>> = {},
): AgentChatMessage => {
  messageCounter += 1;
  return {
    id: `assistant-message-${messageCounter}`,
    role: "assistant",
    content: "",
    timestamp: "2026-02-20T10:00:00.000Z",
    meta: {
      kind: "assistant",
      agentRole: "spec",
      ...overrides,
    },
  };
};

const createBaseProps = (overrides: BasePropsOverrides = {}): HookArgs => {
  const {
    loadedSession = null,
    selectedSessionIdentity = loadedSession ? toAgentSessionIdentity(loadedSession) : null,
    selectedSessionModel = loadedSession?.selectedModel ?? null,
    sessionRuntimeData = EMPTY_SELECTED_SESSION_RUNTIME_DATA,
    ...hookOverrides
  } = overrides;

  return {
    workspaceCheckout: testWorkspaceCheckout(),
    selectedSession: createSelectedSession({
      identity: selectedSessionIdentity,
      selectedModel: selectedSessionModel,
      loadedSession,
      runtimeData: sessionRuntimeData,
    }),
    taskId: "task-1",
    role: "spec",
    reusablePrompts: [],
    repoSettings: createRepoSettings(null),
    favoriteState: createFavoriteStateFixture(),
    updateAgentSessionModel: async () => {},
    ...hookOverrides,
  };
};

describe("useAgentStudioChatComposer", () => {
  test("keeps repo defaults selectable when composer catalog is unavailable", async () => {
    const harness = createHookHarness(
      createBaseProps({
        repoSettings: createRepoSettings({
          runtimeKind: "opencode",
          providerId: "openai",
          modelId: "gpt-5",
          variant: "high",
          profileId: "build-agent",
        }),
      }),
      {
        loadCatalog: async () => {
          throw new Error("catalog unavailable");
        },
      },
    );

    try {
      await harness.mount();
      await harness.waitFor((state) => state.isSelectionCatalogLoading === false);

      expect(harness.getLatest().modelControls.selectedModelSelection).toEqual({
        runtimeKind: "opencode",
        providerId: "openai",
        modelId: "gpt-5",
        variant: "high",
        profileId: "build-agent",
      });
      expect(harness.getLatest().selectionForNewSession).toEqual({
        runtimeKind: "opencode",
        providerId: "openai",
        modelId: "gpt-5",
        variant: "high",
        profileId: "build-agent",
      });
    } finally {
      await harness.unmount();
    }
  });

  test("does not load the new-session catalog until the selected runtime is ready", async () => {
    const loadCatalog = mock(async () => runtimeCatalog({ models: CATALOG }));
    const expectedSelection = {
      runtimeKind: "opencode",
      providerId: "openai",
      modelId: "gpt-5",
      variant: "high",
      profileId: "build-agent",
    } satisfies AgentModelSelection;
    const harness = createHookHarness(
      createBaseProps({
        repoSettings: createRepoSettings(expectedSelection),
      }),
      {
        runtimeStatus: createHostRuntimeStatusContextValue({
          statusByKind: {
            opencode: createHostRuntimeStatusFixture({ kind: "opencode", state: "starting" }),
          },
        }),
        loadCatalog,
      },
    );

    try {
      await harness.mount();

      expect(harness.getLatest().isSelectionCatalogLoading).toBe(true);
      expect(loadCatalog).not.toHaveBeenCalled();
      expect(harness.getLatest().selectionForNewSession).toEqual(expectedSelection);
    } finally {
      await harness.unmount();
    }
  });

  test("preserves selected agent profile when catalog does not expose profile metadata", async () => {
    const harness = createHookHarness(
      createBaseProps({
        repoSettings: createRepoSettings({
          runtimeKind: "opencode",
          providerId: "openai",
          modelId: "gpt-5",
          variant: "high",
          profileId: "spec-agent",
        }),
      }),
      {
        loadCatalog: async () => runtimeCatalog({ models: CATALOG_WITHOUT_PROFILES }),
      },
    );

    try {
      await harness.mount();
      await harness.waitFor((state) => state.isSelectionCatalogLoading === false);

      expect(harness.getLatest().modelControls.selectedModelSelection).toEqual({
        runtimeKind: "opencode",
        providerId: "openai",
        modelId: "gpt-5",
        variant: "high",
        profileId: "spec-agent",
      });
    } finally {
      await harness.unmount();
    }
  });

  test("loads other runtime catalogs when the new-session picker opens and selects an exact pair", async () => {
    const loadCatalog = mock(async ({ runtimeKind }: RepoRuntimeRef) =>
      runtimeCatalog({ models: runtimeKind === "codex" ? CODEX_CATALOG : CATALOG }),
    );
    const harness = createHookHarness(createBaseProps(), {
      runtimeDefinitions: [OPENCODE_RUNTIME_DESCRIPTOR, CODEX_RUNTIME_DESCRIPTOR],
      loadCatalog,
    });

    try {
      await harness.mount();
      await harness.waitFor(
        (state) => state.modelControls.modelPicker.runtimes[0]?.resource.catalog !== null,
      );
      expect(loadCatalog).not.toHaveBeenCalledWith({
        runnerId: TEST_RUNNER_ID,
        workspaceId: "workspace-1",
        runtimeKind: "codex",
        workingDirectory: "/repo",
      });

      await harness.run(() => {
        harness.getLatest().modelControls.modelPicker.onOpenChange(true);
      });
      await harness.waitFor((state) =>
        state.modelControls.modelPicker.runtimes.some(
          (runtime) => runtime.descriptor.kind === "codex" && runtime.resource.catalog !== null,
        ),
      );
      await harness.run(() => {
        harness.getLatest().modelControls.modelPicker.onValueChange({
          runtimeKind: "codex",
          providerId: "openai",
          modelId: "gpt-5",
        });
      });

      expect(harness.getLatest().selectionForNewSession?.runtimeKind).toBe("codex");
      expect(loadCatalog).toHaveBeenCalledWith({
        runnerId: TEST_RUNNER_ID,
        workspaceId: "workspace-1",
        runtimeKind: "codex",
        workingDirectory: "/repo",
      });
    } finally {
      await harness.unmount();
    }
  });

  test("shows foreign runtimes as locked without loading their repo catalogs for an existing session", async () => {
    const loadCatalog = mock(async () => runtimeCatalog({ models: CODEX_CATALOG }));
    const loadedSession = createLoadedSession();
    const harness = createHookHarness(
      createBaseProps({
        loadedSession,
        sessionRuntimeData: { ...EMPTY_SELECTED_SESSION_RUNTIME_DATA, modelCatalog: CATALOG },
      }),
      {
        runtimeDefinitions: [OPENCODE_RUNTIME_DESCRIPTOR, CODEX_RUNTIME_DESCRIPTOR],
        runtimeStatus: createHostRuntimeStatusContextValue({
          statusByKind: {
            opencode: createHostRuntimeStatusFixture({ enabled: false, state: "disabled" }),
            codex: createHostRuntimeStatusFixture({ kind: "codex" }),
          },
        }),
        loadCatalog,
      },
    );

    try {
      await harness.mount();

      expect(harness.getLatest().modelControls.modelPicker.selectionPolicy).toEqual({
        kind: "runtime_locked",
        runtimeKind: "opencode",
        reason: "An existing session cannot change runtime.",
      });
      expect(
        harness
          .getLatest()
          .modelControls.modelPicker.runtimes.map((runtime) => runtime.descriptor.kind),
      ).toEqual(["opencode", "codex"]);
      expect(
        harness
          .getLatest()
          .modelControls.modelPicker.runtimes.map((runtime) => runtime.isEnabledForFavorites),
      ).toEqual([false, true]);
      expect(loadCatalog).not.toHaveBeenCalledWith(
        expect.objectContaining({ runtimeKind: "codex" }),
      );
    } finally {
      await harness.unmount();
    }
  });

  test("keeps existing-session catalog rows when an unrelated runtime-data read fails", async () => {
    const loadedSession = createLoadedSession();
    const harness = createHookHarness(
      createBaseProps({
        loadedSession,
        sessionRuntimeData: {
          ...EMPTY_SELECTED_SESSION_RUNTIME_DATA,
          modelCatalog: CATALOG,
          todosError: "Session todos unavailable",
        },
      }),
      {
        runtimeDefinitions: [OPENCODE_RUNTIME_DESCRIPTOR, CODEX_RUNTIME_DESCRIPTOR],
      },
    );

    try {
      await harness.mount();
      const selectedRuntime = harness
        .getLatest()
        .modelControls.modelPicker.runtimes.find(
          (runtime) => runtime.descriptor.kind === "opencode",
        );

      expect(selectedRuntime?.resource.catalog).toBe(CATALOG);
      expect(selectedRuntime?.resource.status).toBe("ready");
    } finally {
      await harness.unmount();
    }
  });

  test("maps existing-session catalog loading, success, and failure into picker resources", async () => {
    const loadedSession = createLoadedSession();
    const harness = createHookHarness(
      createBaseProps({
        loadedSession,
        sessionRuntimeData: { ...EMPTY_SELECTED_SESSION_RUNTIME_DATA, modelCatalog: CATALOG },
      }),
      {
        runtimeDefinitions: [OPENCODE_RUNTIME_DESCRIPTOR, CODEX_RUNTIME_DESCRIPTOR],
      },
    );

    try {
      await harness.mount();

      await harness.update(
        createBaseProps({
          loadedSession,
          sessionRuntimeData: {
            ...EMPTY_SELECTED_SESSION_RUNTIME_DATA,
            isLoadingModelCatalog: true,
          },
        }),
      );
      let selectedRuntime = harness
        .getLatest()
        .modelControls.modelPicker.runtimes.find(
          (runtime) => runtime.descriptor.kind === "opencode",
        );
      expect(harness.getLatest().isSelectionCatalogLoading).toBe(true);
      expect(selectedRuntime?.resource).toEqual(
        expect.objectContaining({ status: "loading", catalog: null }),
      );

      await harness.update(
        createBaseProps({
          loadedSession,
          sessionRuntimeData: {
            ...EMPTY_SELECTED_SESSION_RUNTIME_DATA,
            modelCatalog: ALTERNATE_CATALOG,
          },
        }),
      );
      selectedRuntime = harness
        .getLatest()
        .modelControls.modelPicker.runtimes.find(
          (runtime) => runtime.descriptor.kind === "opencode",
        );
      expect(harness.getLatest().isSelectionCatalogLoading).toBe(false);
      expect(selectedRuntime?.resource).toEqual(
        expect.objectContaining({ status: "ready", catalog: ALTERNATE_CATALOG }),
      );

      await harness.update(
        createBaseProps({
          loadedSession,
          sessionRuntimeData: {
            ...EMPTY_SELECTED_SESSION_RUNTIME_DATA,
            modelCatalog: ALTERNATE_CATALOG,
            catalogError: "Catalog refresh failed",
          },
        }),
      );
      selectedRuntime = harness
        .getLatest()
        .modelControls.modelPicker.runtimes.find(
          (runtime) => runtime.descriptor.kind === "opencode",
        );
      expect(selectedRuntime?.resource).toEqual(
        expect.objectContaining({
          status: "failed",
          catalog: ALTERNATE_CATALOG,
          error: "Catalog refresh failed",
        }),
      );
    } finally {
      await harness.unmount();
    }
  });

  test("selects cached models before and after a failed refresh", async () => {
    const loadedSession = createLoadedSession();
    const updateAgentSessionModel = mock(async () => {});
    const harness = createHookHarness(
      createBaseProps({
        loadedSession,
        sessionRuntimeData: { ...EMPTY_SELECTED_SESSION_RUNTIME_DATA, modelCatalog: CATALOG },
        updateAgentSessionModel,
      }),
    );

    try {
      await harness.mount();
      await harness.waitFor(
        (state) => state.modelControls.modelPicker.runtimes[0]?.resource.status === "ready",
      );
      await harness.run(() => {
        harness.getLatest().modelControls.modelPicker.onValueChange({
          runtimeKind: "opencode",
          providerId: "anthropic",
          modelId: "claude-sonnet",
        });
      });
      expect(updateAgentSessionModel).toHaveBeenCalledWith(
        toAgentSessionIdentity(loadedSession),
        expect.objectContaining({ providerId: "anthropic", modelId: "claude-sonnet" }),
      );

      await harness.update(
        createBaseProps({
          loadedSession: {
            ...loadedSession,
            selectedModel: {
              runtimeKind: "opencode",
              providerId: "anthropic",
              modelId: "claude-sonnet",
            },
          },
          sessionRuntimeData: {
            ...EMPTY_SELECTED_SESSION_RUNTIME_DATA,
            modelCatalog: CATALOG,
            catalogError: "Catalog refresh failed",
          },
          updateAgentSessionModel,
        }),
      );
      await harness.waitFor(
        (state) => state.modelControls.modelPicker.runtimes[0]?.resource.status === "failed",
      );
      await harness.run(() => {
        harness.getLatest().modelControls.modelPicker.onValueChange({
          runtimeKind: "opencode",
          providerId: "openai",
          modelId: "gpt-5",
        });
      });
      expect(updateAgentSessionModel).toHaveBeenCalledTimes(2);
      expect(updateAgentSessionModel).toHaveBeenLastCalledWith(
        toAgentSessionIdentity(loadedSession),
        expect.objectContaining({ providerId: "openai", modelId: "gpt-5" }),
      );
    } finally {
      await harness.unmount();
    }
  });

  test("keeps the selected session model while selected-session runtime data loads", async () => {
    const loadCatalog = mock(async () => runtimeCatalog({ models: CATALOG }));
    const harness = createHookHarness(
      createBaseProps({
        selectedSessionIdentity: {
          runnerId: TEST_RUNNER_ID,
          externalSessionId: "external-1",
          workingDirectory: "/repo/worktrees/session-1",
          runtimeKind: "opencode",
        },
        selectedSessionModel: {
          runtimeKind: "opencode",
          providerId: "anthropic",
          modelId: "claude-sonnet",
          profileId: "build-agent",
        },
        sessionRuntimeData: { ...EMPTY_SELECTED_SESSION_RUNTIME_DATA, isLoadingModelCatalog: true },
      }),
      {
        loadCatalog,
      },
    );

    try {
      await harness.mount();
      await harness.waitFor(
        (state) => state.promptInput.slashCommands.isSlashCommandsLoading === false,
      );

      expect(
        harness
          .getLatest()
          .modelControls.modelPicker.runtimes.find(
            (runtime) => runtime.descriptor.kind === "opencode",
          )?.resource,
      ).toEqual(expect.objectContaining({ status: "loading", catalog: null }));
      expect(harness.getLatest().isSelectionCatalogLoading).toBe(true);
      expect(harness.getLatest().modelControls.selectedModelSelection).toEqual({
        runtimeKind: "opencode",
        providerId: "anthropic",
        modelId: "claude-sonnet",
        profileId: "build-agent",
      });
    } finally {
      await harness.unmount();
    }
  });

  test("keeps accepted settings visible until an explicit model update", async () => {
    const staleSelection = {
      runtimeKind: "opencode" as const,
      providerId: "missing",
      modelId: "missing-model",
    };
    const repairedSelection = {
      runtimeKind: "opencode" as const,
      providerId: "anthropic",
      modelId: "claude-sonnet",
    };
    const repoDefaultSelection = {
      ...repairedSelection,
      variant: "",
      profileId: "",
    };
    const staleSession = createLoadedSession({
      externalSessionId: "stale-session",
      selectedModel: staleSelection,
    });
    const repairedSession = createLoadedSession({
      externalSessionId: "stale-session",
      selectedModel: repairedSelection,
    });
    const updateAgentSessionModel = mock(async () => {});
    const baseOverrides = {
      repoSettings: createRepoSettings(repoDefaultSelection),
      sessionRuntimeData: { ...EMPTY_SELECTED_SESSION_RUNTIME_DATA, modelCatalog: CATALOG },
      updateAgentSessionModel,
    };
    const harness = createHookHarness(
      createBaseProps({
        ...baseOverrides,
        loadedSession: staleSession,
      }),
    );

    try {
      await harness.mount();
      await harness.waitFor(
        (state) => state.modelControls.selectedModelSelection?.modelId === "missing-model",
      );

      expect(harness.getLatest().modelControls.selectedModelSelection).toEqual(staleSelection);
      expect(updateAgentSessionModel).not.toHaveBeenCalled();

      await harness.update(
        createBaseProps({
          ...baseOverrides,
          loadedSession: repairedSession,
        }),
      );

      expect(updateAgentSessionModel).not.toHaveBeenCalled();
    } finally {
      await harness.unmount();
    }
  });

  test("uses selected session runtime capabilities while the full session object is still loading", async () => {
    const harness = createHookHarness(
      createBaseProps({
        selectedSessionIdentity: {
          runnerId: TEST_RUNNER_ID,
          externalSessionId: "external-codex",
          workingDirectory: "/repo",
          runtimeKind: "codex",
        },
        selectedSessionModel: {
          runtimeKind: "codex",
          providerId: "openai",
          modelId: "gpt-5",
          profileId: "build-agent",
        },
      }),
      {
        runtimeDefinitions: [OPENCODE_RUNTIME_DESCRIPTOR, CODEX_RUNTIME_DESCRIPTOR],
        loadCatalog: async () => runtimeCatalog({ models: CODEX_CATALOG }),
      },
    );

    try {
      await harness.mount();

      expect(harness.getLatest().promptInput.slashCommands.supportsSlashCommands).toBe(true);
      expect(harness.getLatest().promptInput.support.supportsFileSearch).toBe(true);
      expect(harness.getLatest().promptInput.support.supportsSkillReferences).toBe(true);
      expect(harness.getLatest().promptInput.support.supportsSubagentReferences).toBe(false);
    } finally {
      await harness.unmount();
    }
  });

  test("searches repo files through the repo runtime before a session starts", async () => {
    const loadFileSearch = mock(async () => FILE_SEARCH_RESULTS);
    const harness = createHookHarness(createBaseProps(), {
      loadFileSearch,
    });

    try {
      await harness.mount();
      expect(harness.getLatest().promptInput.support.supportsFileSearch).toBe(true);

      let results: AgentFileSearchResult[] = [];
      await harness.run(async (state) => {
        results = await state.promptInput.searchFiles("src");
      });

      expect(results).toEqual(FILE_SEARCH_RESULTS);
      expect(loadFileSearch).toHaveBeenCalledWith(
        {
          runnerId: TEST_RUNNER_ID,
          workspaceId: "workspace-1",
          runtimeKind: "opencode",
          workingDirectory: "/repo",
        },
        "src",
      );
    } finally {
      await harness.unmount();
    }
  });

  test("loads repo subagents through the repo runtime before a session starts", async () => {
    const loadCatalog = mock(async () => runtimeCatalog({ subagents: SUBAGENT_CATALOG }));
    const harness = createHookHarness(createBaseProps(), {
      loadCatalog,
    });

    try {
      await harness.mount();
      await harness.waitFor((state) => state.promptInput.subagents.subagents.length === 1);

      expect(harness.getLatest().promptInput.support.supportsSubagentReferences).toBe(true);
      expect(harness.getLatest().promptInput.subagents.subagents).toEqual(
        SUBAGENT_CATALOG.subagents,
      );
      expect(loadCatalog).toHaveBeenCalledWith({
        runnerId: TEST_RUNNER_ID,
        workspaceId: "workspace-1",
        runtimeKind: "opencode",
        workingDirectory: "/repo",
      });
    } finally {
      await harness.unmount();
    }
  });

  test("waits for runtime readiness before searching repo files", async () => {
    const loadFileSearch = mock(async () => FILE_SEARCH_RESULTS);
    const harness = createHookHarness(createBaseProps(), {
      runtimeStatus: createHostRuntimeStatusContextValue({
        statusByKind: {
          opencode: createHostRuntimeStatusFixture({ kind: "opencode", state: "starting" }),
        },
      }),
      loadFileSearch,
    });

    try {
      await harness.mount();
      expect(harness.getLatest().promptInput.support.supportsFileSearch).toBe(true);

      await expect(harness.getLatest().promptInput.searchFiles("src")).rejects.toThrow(
        "File search is unavailable until the runtime is ready.",
      );
      expect(loadFileSearch).not.toHaveBeenCalled();
    } finally {
      await harness.unmount();
    }
  });

  test("searches repo files through the selected Codex repo runtime before a session starts", async () => {
    const loadFileSearch = mock(async () => FILE_SEARCH_RESULTS);
    const harness = createHookHarness(
      createBaseProps({
        repoSettings: createRepoSettings(null, {
          runtimeKind: "codex",
          providerId: "openai",
          modelId: "gpt-5",
          variant: "",
          profileId: "",
        }),
      }),
      {
        runtimeDefinitions: [CODEX_RUNTIME_DESCRIPTOR],
        loadCatalog: async () => runtimeCatalog({ models: CODEX_CATALOG }),
        loadFileSearch,
      },
    );

    try {
      await harness.mount();
      expect(harness.getLatest().promptInput.support.supportsFileSearch).toBe(true);

      let results: AgentFileSearchResult[] = [];
      await harness.run(async (state) => {
        results = await state.promptInput.searchFiles("src");
      });

      expect(results).toEqual(FILE_SEARCH_RESULTS);
      expect(loadFileSearch).toHaveBeenCalledWith(
        {
          runnerId: TEST_RUNNER_ID,
          workspaceId: "workspace-1",
          runtimeKind: "codex",
          workingDirectory: "/repo",
        },
        "src",
      );
    } finally {
      await harness.unmount();
    }
  });

  test("uses selected-session identity for file search before the full session is loaded", async () => {
    const loadFileSearch = mock(async () => FILE_SEARCH_RESULTS);
    const selectedSessionIdentity = {
      runnerId: TEST_RUNNER_ID,
      externalSessionId: "selected-codex-session",
      runtimeKind: "codex" as const,
      workingDirectory: "/repo/codex-worktree",
    };
    const harness = createHookHarness(
      createBaseProps({
        selectedSessionIdentity,
      }),
      {
        runtimeDefinitions: [OPENCODE_RUNTIME_DESCRIPTOR, CODEX_RUNTIME_DESCRIPTOR],
        loadFileSearch,
      },
    );

    try {
      await harness.mount();

      let results: AgentFileSearchResult[] = [];
      await harness.run(async (state) => {
        results = await state.promptInput.searchFiles("src");
      });

      expect(results).toEqual(FILE_SEARCH_RESULTS);
      expect(loadFileSearch).toHaveBeenCalledWith(
        {
          runnerId: TEST_RUNNER_ID,
          workspaceId: "workspace-1",
          runtimeKind: "codex",
          workingDirectory: "/repo/codex-worktree",
        },
        "src",
      );
    } finally {
      await harness.unmount();
    }
  });

  test("uses the selected-session identity as the prompt-input runtime target", async () => {
    const loadFileSearch = mock(async () => FILE_SEARCH_RESULTS);
    const loadedSession = createLoadedSession({
      runtimeKind: "opencode",
      workingDirectory: "/repo/opencode-worktree",
    });
    const selectedSessionIdentity = {
      runnerId: TEST_RUNNER_ID,
      externalSessionId: "selected-codex-session",
      runtimeKind: "codex" as const,
      workingDirectory: "/repo/codex-worktree",
    };
    const harness = createHookHarness(
      createBaseProps({
        loadedSession,
        selectedSessionIdentity,
      }),
      {
        runtimeDefinitions: [OPENCODE_RUNTIME_DESCRIPTOR, CODEX_RUNTIME_DESCRIPTOR],
        loadFileSearch,
      },
    );

    try {
      await harness.mount();
      expect(harness.getLatest().promptInput.slashCommands.supportsSlashCommands).toBe(true);
      expect(harness.getLatest().promptInput.support.supportsFileSearch).toBe(true);

      let results: AgentFileSearchResult[] = [];
      await harness.run(async (state) => {
        results = await state.promptInput.searchFiles("src");
      });

      expect(results).toEqual(FILE_SEARCH_RESULTS);
      expect(loadFileSearch).toHaveBeenCalledWith(
        {
          runnerId: TEST_RUNNER_ID,
          workspaceId: "workspace-1",
          runtimeKind: "codex",
          workingDirectory: "/repo/codex-worktree",
        },
        "src",
      );
    } finally {
      await harness.unmount();
    }
  });

  test("keeps loaded session runtime capabilities when that runtime is disabled", async () => {
    const loadFileSearch = mock(async () => FILE_SEARCH_RESULTS);
    const loadedSession = createLoadedSession({
      runtimeKind: "opencode",
      workingDirectory: "/repo/session-worktree",
    });
    const harness = createHookHarness(
      createBaseProps({
        workspaceCheckout: testWorkspaceCheckout("/active/repo"),
        loadedSession,
      }),
      {
        runtimeDefinitions: [OPENCODE_RUNTIME_DESCRIPTOR],
        availableRuntimeDefinitions: [],
        loadFileSearch,
      },
    );

    try {
      await harness.mount();
      expect(harness.getLatest().promptInput.support.supportsFileSearch).toBe(true);

      let results: AgentFileSearchResult[] = [];
      await harness.run(async (state) => {
        results = await state.promptInput.searchFiles("src");
      });

      expect(results).toEqual(FILE_SEARCH_RESULTS);
      expect(loadFileSearch).toHaveBeenCalledWith(
        {
          runnerId: TEST_RUNNER_ID,
          workspaceId: "workspace-1",
          runtimeKind: "opencode",
          workingDirectory: "/repo/session-worktree",
        },
        "src",
      );
    } finally {
      await harness.unmount();
    }
  });

  test("does not query session slash commands without an active repository", async () => {
    const loadCatalog = mock(async () =>
      runtimeCatalog({
        slashCommands: {
          commands: [{ id: "review", trigger: "review", title: "review", hints: [] }],
        },
      }),
    );
    const harness = createHookHarness(
      createBaseProps({
        workspaceCheckout: null,
        loadedSession: createLoadedSession({
          runtimeKind: "opencode",
          workingDirectory: "/repo/session-worktree",
        }),
      }),
      {
        loadCatalog,
      },
    );

    try {
      await harness.mount();
      await harness.waitFor(
        (state) => state.promptInput.slashCommands.isSlashCommandsLoading === false,
      );

      expect(loadCatalog).not.toHaveBeenCalled();
      expect(harness.getLatest().promptInput.slashCommands.slashCommandsError).toBe(
        "A workspace is required to read selected session runtime data.",
      );
    } finally {
      await harness.unmount();
    }
  });

  test("merges runtime slash commands with reusable prompt commands", async () => {
    const loadCatalog = mock(async () =>
      runtimeCatalog({
        slashCommands: {
          commands: [
            {
              id: "native-review",
              trigger: "review",
              title: "Runtime review",
              hints: [],
            },
          ],
        },
      }),
    );
    const harness = createHookHarness(
      createBaseProps({
        reusablePrompts: [
          {
            id: "prompt-1",
            name: "summarize",
            description: "Summarize context",
            content: "Summarize this:\n$ARGUMENTS",
          },
        ],
      }),
      {
        loadCatalog,
      },
    );

    try {
      await harness.mount();
      await harness.waitFor(
        (state) => state.promptInput.slashCommands.isSlashCommandsLoading === false,
      );

      expect(harness.getLatest().promptInput.slashCommands.supportsSlashCommands).toBe(true);
      expect(
        harness.getLatest().promptInput.slashCommands.slashCommands.map((command) => command.id),
      ).toEqual(["native-review", "reusable-prompt:prompt-1"]);
      expect(harness.getLatest().promptInput.slashCommands.slashCommands.at(1)?.source).toBe(
        "custom",
      );
    } finally {
      await harness.unmount();
    }
  });

  test("reserves compact while giving reusable prompts precedence over ordinary triggers", async () => {
    const loadCatalog = mock(async () =>
      runtimeCatalog({
        slashCommands: {
          commands: [
            {
              id: "native-review",
              trigger: "review",
              title: "Runtime review",
              hints: [],
            },
            {
              id: "native-compact",
              trigger: "compact",
              title: "Runtime compact",
              hints: [],
            },
            // The runtime offers the OpenDucktor `/compact`, so it does not own the trigger.
            MANUAL_SESSION_COMPACTION_SLASH_COMMAND,
          ],
        },
      }),
    );
    const harness = createHookHarness(
      createBaseProps({
        reusablePrompts: [
          {
            id: "prompt-1",
            name: "Review",
            description: "Review context",
            content: "Review this:",
          },
        ],
      }),
      {
        loadCatalog,
      },
    );

    try {
      await harness.mount();
      await harness.waitFor(
        (state) => state.promptInput.slashCommands.isSlashCommandsLoading === false,
      );

      expect(
        harness.getLatest().promptInput.slashCommands.slashCommands.map((command) => command.id),
      ).toEqual(["reusable-prompt:prompt-1"]);
    } finally {
      await harness.unmount();
    }
  });

  test("fails fast when a loaded session prompt-input runtime has no working directory", async () => {
    const loadFileSearch = mock(async () => FILE_SEARCH_RESULTS);
    const harness = createHookHarness(
      createBaseProps({
        loadedSession: createLoadedSession({
          runtimeKind: "opencode",
          workingDirectory: "   ",
        }),
      }),
      {
        loadFileSearch,
      },
    );

    await expect(harness.mount()).rejects.toThrow(
      "Session workingDirectory is required to read selected session runtime data.",
    );
    expect(loadFileSearch).not.toHaveBeenCalled();
  });

  test("propagates adapter errors when loaded session file search uses stdio OpenCode session", async () => {
    const loadFileSearch = mock(async () => {
      throw new Error("file search unavailable");
    });
    const harness = createHookHarness(
      createBaseProps({
        loadedSession: createLoadedSession({
          runtimeKind: "opencode",
          workingDirectory: "/repo/session-worktree",
        }),
      }),
      {
        loadFileSearch,
      },
    );

    try {
      await harness.mount();
      await expect(harness.getLatest().promptInput.searchFiles("src")).rejects.toThrow(
        "file search unavailable",
      );
      expect(loadFileSearch).toHaveBeenCalledTimes(1);
      expect(loadFileSearch).toHaveBeenCalledWith(
        {
          runnerId: TEST_RUNNER_ID,
          workspaceId: "workspace-1",
          runtimeKind: "opencode",
          workingDirectory: "/repo/session-worktree",
        },
        "src",
      );
    } finally {
      await harness.unmount();
    }
  });

  test("updates draft selections through model and variant handlers", async () => {
    const harness = createHookHarness(createBaseProps());

    try {
      await harness.mount();
      await harness.waitFor((state) => state.isSelectionCatalogLoading === false);
      await harness.waitFor(
        (state) => state.modelControls.selectedModelSelection?.modelId === "gpt-5",
      );

      await harness.run(() => {
        harness.getLatest().modelControls.modelPicker.onValueChange({
          runtimeKind: "opencode",
          providerId: "anthropic",
          modelId: "claude-sonnet",
        });
      });
      await harness.waitFor(
        (state) => state.modelControls.selectedModelSelection?.modelId === "claude-sonnet",
      );

      await harness.run(() => {
        harness.getLatest().modelControls.modelPicker.onValueChange({
          runtimeKind: "opencode",
          providerId: "openai",
          modelId: "gpt-5",
        });
      });
      await harness.waitFor(
        (state) => state.modelControls.selectedModelSelection?.modelId === "gpt-5",
      );

      await harness.run(() => {
        harness.getLatest().modelControls.onSelectVariant("high");
      });
      await harness.waitFor(
        (state) => state.modelControls.selectedModelSelection?.variant === "high",
      );

      await harness.run(() => {
        harness.getLatest().modelControls.onSelectAgent("build-agent");
      });

      const state = harness.getLatest();
      expect(state.modelControls.selectedModelSelection).toEqual({
        runtimeKind: "opencode",
        providerId: "openai",
        modelId: "gpt-5",
        variant: "high",
        profileId: "build-agent",
      });
    } finally {
      await harness.unmount();
    }
  });

  test("updates loaded session model when catalog ids differ from provider model option values", async () => {
    const updateAgentSessionModel = mock(async () => {});
    const loadedSession = createLoadedSession({
      selectedModel: {
        runtimeKind: "opencode",
        providerId: "openai",
        modelId: "gpt-5",
        variant: "medium",
      },
    });
    const harness = createHookHarness(
      createBaseProps({
        loadedSession,
        sessionRuntimeData: {
          ...EMPTY_SELECTED_SESSION_RUNTIME_DATA,
          modelCatalog: CATALOG_WITH_TRANSPORT_MODEL_IDS,
        },
        updateAgentSessionModel,
      }),
      {
        loadCatalog: async () => runtimeCatalog({ models: CATALOG_WITH_TRANSPORT_MODEL_IDS }),
      },
    );

    try {
      await harness.mount();
      await harness.run(() => {
        harness.getLatest().modelControls.modelPicker.onValueChange({
          runtimeKind: "opencode",
          providerId: "anthropic",
          modelId: "claude-sonnet",
        });
      });

      expect(updateAgentSessionModel).toHaveBeenCalledWith(toAgentSessionIdentity(loadedSession), {
        runtimeKind: "opencode",
        providerId: "anthropic",
        modelId: "claude-sonnet",
        variant: "default",
      });
    } finally {
      await harness.unmount();
    }
  });

  test("shows the model of a running start and keeps the next choice on the connection", async () => {
    const chatKey = agentStudioChatDraftScopeKey("workspace-1", {
      taskId: "task-1",
      role: "spec",
      session: null,
    });
    const harness = createHookHarness(createBaseProps());
    try {
      await harness.mount();
      await harness.waitFor((state) => state.isSelectionCatalogLoading === false);
      const { chatStarts } = harness.getLatest();
      const sent = { runtimeKind: "opencode" as const, providerId: "openai", modelId: "gpt-5" };
      // An earlier view of this chat sent the first message.
      let endStart = (): void => {};
      await harness.run(() => {
        endStart = chatStarts.begin(chatKey, {
          firstMessage: createEmptyComposerDraft(),
          model: sent,
        });
      });
      await harness.waitFor((state) => state.selectionForNewSession?.modelId === "gpt-5");
      await harness.run((state) => state.modelControls.onSelectVariant("high"));
      expect(chatStarts.shownModel(chatKey)).toMatchObject({ ...sent, variant: "high" });
      expect(harness.getLatest().modelControls.selectedModelSelection).toMatchObject({
        variant: "high",
      });

      await harness.run(() => endStart());
      await harness.run((state) => state.modelControls.onSelectVariant("default"));
      expect(chatStarts.shownModel(chatKey)).toBeNull();
    } finally {
      await harness.unmount();
    }
  });

  test("routes selection updates to loaded sessions via callback", async () => {
    const updateAgentSessionModel = mock(async () => {});
    const loadedSession = createLoadedSession();

    const harness = createHookHarness(
      createBaseProps({
        loadedSession,
        updateAgentSessionModel,
      }),
    );

    try {
      await harness.mount();
      await harness.waitFor(
        (state) => state.modelControls.selectedModelSelection?.modelId === "gpt-5",
      );

      await harness.run(() => {
        harness.getLatest().modelControls.onSelectVariant("high");
      });

      expect(updateAgentSessionModel).toHaveBeenCalledWith(toAgentSessionIdentity(loadedSession), {
        runtimeKind: "opencode",
        providerId: "openai",
        modelId: "gpt-5",
        variant: "high",
        profileId: "spec-agent",
      });
    } finally {
      await harness.unmount();
    }
  });

  test("keeps the accepted effort even when the catalog no longer lists it", async () => {
    const updateAgentSessionModel = mock(
      async (..._args: Parameters<HookArgs["updateAgentSessionModel"]>) => {},
    );
    const loadedSession = createLoadedSession({
      selectedModel: {
        runtimeKind: "opencode",
        providerId: "openai",
        modelId: "gpt-5",
        variant: "missing",
        profileId: "spec-agent",
      },
    });

    const harness = createHookHarness(
      createBaseProps({
        loadedSession,
        sessionRuntimeData: { ...EMPTY_SELECTED_SESSION_RUNTIME_DATA, modelCatalog: CATALOG },
        updateAgentSessionModel,
      }),
    );

    try {
      await harness.mount();
      await harness.waitFor(
        (state) => state.modelControls.selectedModelSelection?.variant === "missing",
      );

      expect(harness.getLatest().modelControls.selectedModelSelection).toEqual({
        runtimeKind: "opencode",
        providerId: "openai",
        modelId: "gpt-5",
        variant: "missing",
        profileId: "spec-agent",
      });
      expect(updateAgentSessionModel).not.toHaveBeenCalled();
    } finally {
      await harness.unmount();
    }
  });

  test("does not load the repo composer catalog while selected-session runtime data is loading", async () => {
    const loadCatalog = mock(async () => runtimeCatalog({ models: CATALOG }));
    const loadedSession = createLoadedSession();

    const harness = createHookHarness(
      createBaseProps({
        loadedSession,
        sessionRuntimeData: { ...EMPTY_SELECTED_SESSION_RUNTIME_DATA, isLoadingModelCatalog: true },
      }),
      {
        loadCatalog,
      },
    );

    try {
      await harness.mount();

      expect(
        harness
          .getLatest()
          .modelControls.modelPicker.runtimes.find(
            (runtime) => runtime.descriptor.kind === "opencode",
          )?.resource,
      ).toEqual(expect.objectContaining({ status: "loading", catalog: null }));
      expect(harness.getLatest().isSelectionCatalogLoading).toBe(true);
      expect(harness.getLatest().modelControls.selectedModelSelection).toEqual({
        runtimeKind: "opencode",
        providerId: "openai",
        modelId: "gpt-5",
        variant: "default",
        profileId: "spec-agent",
      });
    } finally {
      await harness.unmount();
    }
  });

  test("invalidates the composer catalog, ignores stale repo loads, and drops a default absent from the new catalog", async () => {
    const repoALoad = Promise.withResolvers<AgentRuntimeCatalog>();
    const repoBLoad = Promise.withResolvers<AgentRuntimeCatalog>();
    const loadCatalog = mock(
      ({ workspaceId }: RuntimeWorkingDirectoryRef): Promise<AgentRuntimeCatalog> => {
        if (workspaceId === "workspace-a") {
          return repoALoad.promise;
        }
        if (workspaceId === "workspace-b") {
          return repoBLoad.promise;
        }
        return Promise.reject(new Error(`Unexpected workspace: ${workspaceId}`));
      },
    );

    const harness = createHookHarness(
      createBaseProps({
        workspaceCheckout: testWorkspaceCheckout("/repo-a", "workspace-a"),
      }),
      {
        loadCatalog,
      },
    );

    try {
      await harness.mount();
      expect(harness.getLatest().isSelectionCatalogLoading).toBe(true);

      await harness.update(
        createBaseProps({
          workspaceCheckout: testWorkspaceCheckout("/repo-b", "workspace-b"),
        }),
      );

      expect(loadCatalog).toHaveBeenCalledTimes(2);
      expect(loadCatalog.mock.calls[0]).toEqual([
        {
          runnerId: TEST_RUNNER_ID,
          workspaceId: "workspace-a",
          runtimeKind: "opencode",
          workingDirectory: "/repo-a",
        },
      ]);
      expect(loadCatalog.mock.calls[1]).toEqual([
        {
          runnerId: TEST_RUNNER_ID,
          workspaceId: "workspace-b",
          runtimeKind: "opencode",
          workingDirectory: "/repo-b",
        },
      ]);

      await harness.run(async () => {
        repoALoad.resolve(runtimeCatalog({ models: CATALOG }));
        await repoALoad.promise;
      });

      expect(harness.getLatest().isSelectionCatalogLoading).toBe(true);
      expect(harness.getLatest().modelControls.selectedModelSelection).toEqual({
        runtimeKind: "opencode",
        providerId: "openai",
        modelId: "gpt-5",
      });

      await harness.run(async () => {
        repoBLoad.resolve(runtimeCatalog({ models: ALTERNATE_CATALOG }));
        await repoBLoad.promise;
      });
      await harness.waitFor(
        (state) =>
          state.isSelectionCatalogLoading === false &&
          state.modelControls.selectedModelSelection === null,
      );

      expect(harness.getLatest().modelControls.selectedModelSelection).toBeNull();
      expect(harness.getLatest().selectionForNewSession).toBeNull();

      await harness.run(() => {
        harness.getLatest().modelControls.modelPicker.onValueChange({
          runtimeKind: "opencode",
          providerId: "anthropic",
          modelId: "claude-opus",
        });
      });
      await harness.waitFor(
        (state) => state.modelControls.selectedModelSelection?.modelId === "claude-opus",
      );

      expect(harness.getLatest().modelControls.selectedModelSelection).toEqual({
        runtimeKind: "opencode",
        providerId: "anthropic",
        modelId: "claude-opus",
        variant: "extended",
        profileId: "planner-agent",
      });
    } finally {
      repoALoad.resolve(runtimeCatalog({ models: CATALOG }));
      repoBLoad.resolve(runtimeCatalog({ models: ALTERNATE_CATALOG }));
      await harness.unmount();
    }
  });

  test("uses defaults from the newly selected repository after switching repos", async () => {
    const loadCatalog = mock(
      async ({ workspaceId }: RuntimeWorkingDirectoryRef): Promise<AgentRuntimeCatalog> => {
        if (workspaceId === "workspace-a") {
          return runtimeCatalog({ models: CATALOG });
        }
        if (workspaceId === "workspace-b") {
          return runtimeCatalog({ models: ALTERNATE_CATALOG });
        }
        throw new Error(`Unexpected workspace: ${workspaceId}`);
      },
    );

    const harness = createHookHarness(
      createBaseProps({
        workspaceCheckout: testWorkspaceCheckout("/repo-a", "workspace-a"),
        repoSettings: createRepoSettings({
          runtimeKind: "opencode",
          providerId: "openai",
          modelId: "gpt-5",
          variant: "high",
          profileId: "build-agent",
        }),
      }),
      {
        loadCatalog,
      },
    );

    try {
      await harness.mount();
      await harness.waitFor(
        (state) =>
          state.isSelectionCatalogLoading === false &&
          state.modelControls.selectedModelSelection?.modelId === "gpt-5" &&
          state.modelControls.selectedModelSelection.variant === "high",
      );

      await harness.run(() => {
        harness.getLatest().modelControls.modelPicker.onValueChange({
          runtimeKind: "opencode",
          providerId: "anthropic",
          modelId: "claude-sonnet",
        });
      });
      await harness.waitFor(
        (state) => state.modelControls.selectedModelSelection?.modelId === "claude-sonnet",
      );

      await harness.update(
        createBaseProps({
          workspaceCheckout: testWorkspaceCheckout("/repo-b", "workspace-b"),
          repoSettings: createRepoSettings({
            runtimeKind: "opencode",
            providerId: "anthropic",
            modelId: "claude-opus",
            variant: "extended",
            profileId: "planner-agent",
          }),
        }),
      );

      await harness.waitFor(
        (state) => state.modelControls.selectedModelSelection?.modelId === "claude-opus",
      );

      expect(harness.getLatest().modelControls.selectedModelSelection).toEqual({
        runtimeKind: "opencode",
        providerId: "anthropic",
        modelId: "claude-opus",
        variant: "extended",
        profileId: "planner-agent",
      });
      expect(harness.getLatest().selectionForNewSession).toEqual({
        runtimeKind: "opencode",
        providerId: "anthropic",
        modelId: "claude-opus",
        variant: "extended",
        profileId: "planner-agent",
      });
    } finally {
      await harness.unmount();
    }
  });

  test("does not reuse stale repo defaults while waiting for the next repo settings", async () => {
    const harness = createHookHarness(
      createBaseProps({
        workspaceCheckout: testWorkspaceCheckout("/repo-a", "workspace-a"),
        repoSettings: createRepoSettings({
          runtimeKind: "opencode",
          providerId: "openai",
          modelId: "gpt-5",
          variant: "high",
          profileId: "build-agent",
        }),
      }),
      {
        loadCatalog: async () => {
          throw new Error("catalog unavailable");
        },
      },
    );

    try {
      await harness.mount();
      await harness.waitFor(
        (state) =>
          state.isSelectionCatalogLoading === false &&
          state.modelControls.selectedModelSelection?.modelId === "gpt-5",
      );

      await harness.update(
        createBaseProps({
          workspaceCheckout: testWorkspaceCheckout("/repo-b", "workspace-b"),
          repoSettings: null,
        }),
      );

      await harness.waitFor(
        (state) =>
          state.isSelectionCatalogLoading === false &&
          state.modelControls.selectedModelSelection === null &&
          state.selectionForNewSession === null,
      );

      await harness.update(
        createBaseProps({
          workspaceCheckout: testWorkspaceCheckout("/repo-b", "workspace-b"),
          repoSettings: createRepoSettings({
            runtimeKind: "opencode",
            providerId: "anthropic",
            modelId: "claude-opus",
            variant: "extended",
            profileId: "planner-agent",
          }),
        }),
      );

      await harness.waitFor(
        (state) => state.modelControls.selectedModelSelection?.modelId === "claude-opus",
      );
      expect(harness.getLatest().selectionForNewSession).toEqual({
        runtimeKind: "opencode",
        providerId: "anthropic",
        modelId: "claude-opus",
        variant: "extended",
        profileId: "planner-agent",
      });
    } finally {
      await harness.unmount();
    }
  });

  test("clears context usage when the host live projection no longer provides it", async () => {
    const loadedSession = createLoadedSession({
      contextUsage: {
        totalTokens: 35_022,
        contextWindow: 200_000,
        outputLimit: 8_192,
      },
      messages: [
        createAssistantMessage({
          totalTokens: 12,
          contextWindow: 40_000,
          outputLimit: 1_000,
        }),
      ],
    });

    const harness = createHookHarness(
      createBaseProps({
        loadedSession,
      }),
    );

    try {
      await harness.mount();
      expect(harness.getLatest().selectedSessionContextUsage).toEqual({
        totalTokens: 35_022,
        contextWindow: 200_000,
        outputLimit: 8_192,
      });

      await harness.update(
        createBaseProps({
          loadedSession: {
            ...loadedSession,
            contextUsage: null,
          },
        }),
      );

      expect(harness.getLatest().selectedSessionContextUsage).toBeNull();
    } finally {
      await harness.unmount();
    }
  });

  test("does not complete partial live usage from assistant message metadata", async () => {
    const loadedSession = createLoadedSession({
      status: "idle",
      selectedModel: null,
      contextUsage: {
        totalTokens: 31,
      },
      messages: [
        createAssistantMessage({
          totalTokens: 24,
          contextWindow: 40_000,
          outputLimit: 1_000,
        }),
      ],
    });

    const harness = createHookHarness(
      createBaseProps({
        loadedSession,
      }),
      {
        loadCatalog: async () => {
          throw new Error("catalog unavailable");
        },
      },
    );

    try {
      await harness.mount();
      await harness.waitFor((state) => state.isSelectionCatalogLoading === false);
      expect(harness.getLatest().selectedSessionContextUsage).toBeNull();
    } finally {
      await harness.unmount();
    }
  });

  test("prefers selected model fallback metadata over older assistant message history", async () => {
    const primaryModel = CATALOG.models[0];
    const secondaryModel = CATALOG.models[1];
    if (!primaryModel || !secondaryModel) {
      throw new Error("Expected catalog fixture models");
    }
    const catalogWithSelectionFallback: AgentModelCatalog = {
      ...CATALOG,
      models: [
        primaryModel,
        {
          ...secondaryModel,
          contextWindow: 100_000,
          outputLimit: 4_096,
        },
      ],
    };
    const loadedSession = createLoadedSession({
      status: "idle",
      selectedModel: {
        runtimeKind: "opencode",
        providerId: "anthropic",
        modelId: "claude-sonnet",
      },
      contextUsage: {
        totalTokens: 31,
      },
      messages: [
        createAssistantMessage({
          totalTokens: 24,
          contextWindow: 40_000,
          outputLimit: 1_000,
        }),
      ],
    });

    const harness = createHookHarness(
      createBaseProps({
        loadedSession,
        sessionRuntimeData: {
          ...EMPTY_SELECTED_SESSION_RUNTIME_DATA,
          modelCatalog: catalogWithSelectionFallback,
        },
      }),
    );

    try {
      await harness.mount();
      expect(harness.getLatest().selectedSessionContextUsage).toEqual({
        totalTokens: 31,
        contextWindow: 100_000,
        outputLimit: 4_096,
      });
    } finally {
      await harness.unmount();
    }
  });

  test("uses live context from the selected session when identities share an external id", async () => {
    const externalSessionId = "shared-external-session";
    const firstMessages = createSessionMessagesState(externalSessionId, [
      createAssistantMessage({
        totalTokens: 21,
        contextWindow: 48_000,
      }),
    ]);
    const secondMessages = createSessionMessagesState(externalSessionId, [
      createAssistantMessage({
        totalTokens: 34,
        contextWindow: 96_000,
      }),
    ]);
    const firstSession = createLoadedSession({
      externalSessionId,
      workingDirectory: "/repo/worktree-a",
      messages: firstMessages,
      contextUsage: {
        totalTokens: 21,
        contextWindow: 48_000,
      },
    });
    const secondSession = createLoadedSession({
      externalSessionId,
      workingDirectory: "/repo/worktree-b",
      messages: secondMessages,
      contextUsage: {
        totalTokens: 34,
        contextWindow: 96_000,
      },
    });
    const harness = createHookHarness(
      createBaseProps({
        loadedSession: firstSession,
      }),
    );

    try {
      await harness.mount();
      const firstUsage = harness.getLatest().selectedSessionContextUsage;
      expect(firstUsage).toEqual({
        totalTokens: 21,
        contextWindow: 48_000,
      });

      await harness.update(createBaseProps({ loadedSession: secondSession }));

      expect(harness.getLatest().selectedSessionContextUsage).toEqual({
        totalTokens: 34,
        contextWindow: 96_000,
      });
    } finally {
      await harness.unmount();
    }
  });

  test("keeps the draft model while a new runner loads and when available, then resets when missing", async () => {
    const remoteRunnerKeep = "22222222-2222-4222-8222-222222222222";
    const remoteRunnerMissing = "33333333-3333-4333-8333-333333333333";
    const localStatus = createHostRuntimeStatusContextValue();
    let keepStatus = createHostRuntimeStatusContextValue({
      isCurrent: false,
      isLoading: true,
      profilesById: {},
      statusByKind: {},
    });
    const catalogWithoutSonnet: AgentModelCatalog = {
      ...CATALOG,
      models: CATALOG.models.filter((entry) => entry.modelId !== "claude-sonnet"),
    };
    const harness = createHookHarness(createBaseProps(), {
      loadCatalog: mock(
        async ({ runnerId }: RuntimeWorkingDirectoryRef): Promise<AgentRuntimeCatalog> =>
          runtimeCatalog({
            models: runnerId === remoteRunnerMissing ? catalogWithoutSonnet : CATALOG,
          }),
      ),
      runtimeStatus: createHostRuntimeStatusContextValue({
        forRunner: (id) => (id === remoteRunnerKeep ? keepStatus : localStatus),
      }),
    });

    try {
      await harness.mount();
      await harness.waitFor((state) => !state.isSelectionCatalogLoading);

      await harness.run(() => {
        harness.getLatest().modelControls.modelPicker.onValueChange({
          runtimeKind: "opencode",
          providerId: "anthropic",
          modelId: "claude-sonnet",
        });
      });
      await harness.waitFor(
        (state) => state.modelControls.selectedModelSelection?.modelId === "claude-sonnet",
      );

      const keepCheckout = {
        workspaceId: "workspace-1",
        runnerId: remoteRunnerKeep,
        repoPath: "/remote-keep/repo",
      };
      // Offline runner (null checkout) preserves the draft when activeWorkspaceId stays set.
      await harness.update(
        createBaseProps({ activeWorkspaceId: "workspace-1", workspaceCheckout: null }),
      );
      expect(harness.getLatest().modelControls.selectedModelSelection?.modelId).toBe(
        "claude-sonnet",
      );

      await harness.update(
        createBaseProps({ activeWorkspaceId: "workspace-1", workspaceCheckout: keepCheckout }),
      );
      expect(harness.getLatest().isSelectionCatalogLoading).toBe(true);
      expect(harness.getLatest().modelControls.selectedModelSelection?.modelId).toBe(
        "claude-sonnet",
      );

      keepStatus = localStatus;
      await harness.update(
        createBaseProps({ activeWorkspaceId: "workspace-1", workspaceCheckout: keepCheckout }),
      );
      await harness.waitFor((state) => !state.isSelectionCatalogLoading);
      expect(harness.getLatest().modelControls.selectedModelSelection?.modelId).toBe(
        "claude-sonnet",
      );

      await harness.update(
        createBaseProps({
          activeWorkspaceId: "workspace-1",
          workspaceCheckout: {
            workspaceId: "workspace-1",
            runnerId: remoteRunnerMissing,
            repoPath: "/remote-missing/repo",
          },
        }),
      );
      await harness.waitFor(
        (state) => state.modelControls.selectedModelSelection?.modelId === "gpt-5",
      );
    } finally {
      await harness.unmount();
    }
  });
});
