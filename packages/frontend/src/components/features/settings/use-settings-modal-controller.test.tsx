import { beforeEach, describe, expect, mock, test } from "bun:test";
import {
  CODEX_RUNTIME_DESCRIPTOR,
  createDefaultAutopilotSettings,
  DEFAULT_AGENT_RUNTIMES,
  knownRuntimeKindValues,
  OPENCODE_RUNTIME_DESCRIPTOR,
  type RuntimeExecutableCheck,
  type RuntimeKind,
  type SettingsSnapshot,
  type SettingsSnapshotSaveInput,
  settingsSnapshotSaveInputSchema,
  checkoutBinding,
} from "@openducktor/contracts";
import type { AgentRuntimeCatalog, RuntimeWorkingDirectoryRef } from "@openducktor/core";
import type { HostClient } from "@openducktor/host-client";
import { createTestClientConnection } from "@openducktor/frontend-core/test-support/test-client-connection";
import { RuntimeDefinitionsContext } from "@openducktor/frontend-core/app-state/app-state-contexts";
import {
  ChecksStateContext,
  WorkspacePresenceContext,
  WorkspaceStateContext,
} from "@/state/app-state-contexts";
import { HostRuntimeStatusContext } from "@openducktor/frontend-core/sessions/session-contexts";
import { QueryProvider } from "@/test-utils/query-provider";
import { repoBranchesQueryOptions } from "@openducktor/frontend-core/queries/git";
import { runnerQueryKeys } from "@openducktor/frontend-core/queries/runners";
import { settingsSnapshotQueryOptions } from "@openducktor/frontend-core/queries/workspace";
import { runtimeExecutableQueryOptions } from "@openducktor/frontend-core/queries/runtime";
import { createHookHarness as createSharedHookHarness } from "@openducktor/frontend-core/test-support/react-hook-harness";
import {
  createChecksStateFixture,
  createWorkspacePresenceFixture,
  createHostRuntimeStatusContextValue,
  createRepoSettingsConfigFixture,
  createSettingsSnapshotFixture,
  createWorkspaceRecordFixture,
} from "@/test-utils/shared-test-fixtures";
import { useSettingsModalController } from "./use-settings-modal-controller";
import { ensureRuntimeProfiles } from "./settings-runtime-profiles-model";
import { savedSettingsResult } from "@/test-utils/settings-save-fixtures";
import {
  TEST_RUNNER_ID,
  testRunnersList,
  testRunnerWorkspace,
  testWorkspaceRecordCheckout,
} from "@openducktor/frontend-core/test-support/runner-fixture";

const createSettingsSnapshot = (): SettingsSnapshot =>
  createSettingsSnapshotFixture({
    autopilot: createDefaultAutopilotSettings(),
    agentRuntimes: {
      ...DEFAULT_AGENT_RUNTIMES,
      opencode: {
        defaults: { rules: [] },
        roleOverrides: {},
        enabled: true,
        executablePath: "/tools/opencode",
      },
    },
    workspaces: {
      repo: createRepoSettingsConfigFixture("repo", "/repo"),
      "repo-two": createRepoSettingsConfigFixture("repo-two", "/repo-two"),
    },
  });

const createProfileSettingsSnapshot = (): SettingsSnapshot => {
  const snapshot = createSettingsSnapshot();
  snapshot.runtimeProfiles = ensureRuntimeProfiles(snapshot);
  return snapshot;
};

let settingsSnapshotFactory = createSettingsSnapshot;
const loadSettingsSnapshot = mock(async (): Promise<SettingsSnapshot> => settingsSnapshotFactory());

let refreshChecks = mock(async () => {});
let saveSettingsSnapshot = mock(async (_snapshot: SettingsSnapshotSaveInput) =>
  savedSettingsResult(),
);
const settingsWorkspace = (workspaceId: string, workspaceName: string, isActive: boolean) => {
  const base = `/Users/dev/.openducktor/worktrees/${workspaceId}`;
  return createWorkspaceRecordFixture({
    workspaceId,
    workspaceName,
    isActive,
    checkouts: [
      checkoutBinding({
        ...testWorkspaceRecordCheckout(`/${workspaceId}`),
        defaultWorktreeBasePath: base,
        effectiveWorktreeBasePath: base,
      }),
    ],
  });
};

const EMPTY_BRANCHES: [] = [];

const createHookHarness = (
  open: boolean,
  shouldLoadCatalog = false,
  options?: {
    readFiles?: boolean;
    loadRepoRuntimeCatalog?: (
      runtimeRef: RuntimeWorkingDirectoryRef,
    ) => Promise<AgentRuntimeCatalog>;
    requiredWorkspaceId?: string | null;
    runtimeDefinitionsError?: string | null;
    prefillExecutableCheck?: boolean;
    withoutCheckout?: boolean;
    runtimeExecutablesCheck?: HostClient["runtimeExecutablesCheck"];
  },
) => {
  const client: Partial<HostClient> = { workspaceGetSettingsSnapshot: loadSettingsSnapshot };
  if (options?.runtimeExecutablesCheck) {
    client.runtimeExecutablesCheck = options.runtimeExecutablesCheck;
  }
  const connection = createTestClientConnection({ client });
  const { queryClient } = connection;
  const initialSnapshot = settingsSnapshotFactory();
  queryClient.setQueryData(
    repoBranchesQueryOptions(testRunnerWorkspace("repo")).queryKey,
    EMPTY_BRANCHES,
  );
  queryClient.setQueryData(
    repoBranchesQueryOptions(testRunnerWorkspace("repo-two")).queryKey,
    EMPTY_BRANCHES,
  );
  if (options?.prefillExecutableCheck !== false) {
    for (const kind of knownRuntimeKindValues) {
      const path = initialSnapshot.agentRuntimes[kind].executablePath;
      queryClient.setQueryData(runtimeExecutableQueryOptions(TEST_RUNNER_ID, kind, path).queryKey, {
        kind,
        path,
        ok: true,
        version: "1.0.0",
        error: null,
      });
    }
  }

  const runtimeDefinitions = [OPENCODE_RUNTIME_DESCRIPTOR, CODEX_RUNTIME_DESCRIPTOR];
  const workspaceRecords = [
    settingsWorkspace("repo", "Repo", true),
    settingsWorkspace("repo-two", "Repo Two", false),
  ];
  if (options?.withoutCheckout) for (const workspace of workspaceRecords) workspace.checkouts = [];
  const workspaceState = {
    isSwitchingWorkspace: false,
    closedWorkspaces: [],
    incompleteRemovals: [],
    closeWorkspace: async () => {},
    removeWorkspace: async () => {},
    reopenWorkspace: async () => {},
    resolveWorkspacePath: async () => ({ kind: "new" }),
    isLoadingBranches: false,
    isSwitchingBranch: false,
    branchSyncDegraded: false,
    workspaces: workspaceRecords,
    activeWorkspace: workspaceRecords[0] ?? null,
    branches: EMPTY_BRANCHES,
    activeBranch: null,
    commitWorkspaceProviderSetup: async () => {
      throw new Error("Not used");
    },
    selectWorkspace: async () => {},
    reorderWorkspaces: async () => {},
    refreshBranches: async () => {},
    switchBranch: async () => {},
    loadRepoSettings: async () => {
      throw new Error("loadRepoSettings is not used in this test");
    },
    detectGithubRepository: async () => null,
    previewSettingsSnapshotRuntime: async () => ({ impact: null }),
    saveSettingsSnapshot,
    saveAgentModelFavorites: async () => (await loadSettingsSnapshot()).agentModelFavorites,
  } satisfies React.ComponentProps<typeof WorkspaceStateContext.Provider>["value"];

  const checksState = createChecksStateFixture({ refreshChecks });

  const runtimeDefinitionsContext = {
    runtimeDefinitions,
    availableRuntimeDefinitions: runtimeDefinitions,
    agentRuntimes: DEFAULT_AGENT_RUNTIMES,
    isLoadingRuntimeDefinitions: false,
    runtimeDefinitionsError: options?.runtimeDefinitionsError ?? null,
    isLoadingRuntimeSettings: false,
    runtimeSettingsError: null,
    hasRuntimeSettingsSnapshot: true,
    refreshRuntimeSettings: async () => {},
    refreshRuntimeDefinitions: async () => runtimeDefinitions,
    loadRepoRuntimeCatalog:
      options?.loadRepoRuntimeCatalog ??
      (async () => {
        throw new Error("catalog loading is not configured for this test");
      }),
    loadRepoRuntimeFileSearch: async () => [],
  } satisfies React.ComponentProps<typeof RuntimeDefinitionsContext.Provider>["value"];

  const presence = createWorkspacePresenceFixture();
  const wrapper = ({ children }: React.PropsWithChildren): React.ReactElement => (
    <WorkspaceStateContext.Provider value={workspaceState}>
      <WorkspacePresenceContext value={presence}>
        <ChecksStateContext.Provider value={checksState}>
          <QueryProvider connection={connection}>
            <RuntimeDefinitionsContext.Provider value={runtimeDefinitionsContext}>
              <HostRuntimeStatusContext.Provider value={createHostRuntimeStatusContextValue()}>
                {children}
              </HostRuntimeStatusContext.Provider>
            </RuntimeDefinitionsContext.Provider>
          </QueryProvider>
        </ChecksStateContext.Provider>
      </WorkspacePresenceContext>
    </WorkspaceStateContext.Provider>
  );

  const harness = createSharedHookHarness(
    ({ isOpen, shouldLoad }: { isOpen: boolean; shouldLoad: boolean }) => {
      const hookInput: Parameters<typeof useSettingsModalController>[0] = {
        open: isOpen,
        section: options?.readFiles ? "repositories" : shouldLoad ? "runtimes" : "general",
        onRuntimeAvailabilityError: () => {},
      };
      if (options && "requiredWorkspaceId" in options) {
        hookInput.workspaceSelectionPolicy = {
          kind: "required",
          workspaceId: options.requiredWorkspaceId ?? null,
        };
      }
      return useSettingsModalController(hookInput);
    },
    {
      isOpen: open,
      shouldLoad: shouldLoadCatalog,
    },
    { wrapper },
  );
  return {
    ...harness,
    presence,
    queryClient,
    workspaceRecords,
    runnerSelection: connection.runnerSelection,
  };
};

describe("useSettingsModalController", () => {
  beforeEach(async () => {
    settingsSnapshotFactory = createSettingsSnapshot;
    loadSettingsSnapshot.mockClear();
  });

  test("repository files follow the selected workspace even with a different computer in Agent runtimes", async () => {
    const harness = createHookHarness(true, false, { readFiles: true });
    const list = testRunnersList();
    const other = crypto.randomUUID();
    list.runners.push({
      ...list.runners[0]!,
      runnerId: other,
      displayName: "Laptop",
      kind: "remote",
    });
    harness.queryClient.setQueryData(runnerQueryKeys.list, list);
    harness.runnerSelection.select(null, other);
    harness.workspaceRecords[1]!.checkouts.push(
      checkoutBinding({
        ...testWorkspaceRecordCheckout("/laptop/repo-two"),
        runnerId: other,
      }),
    );
    try {
      await harness.mount();
      await harness.waitFor((state) => state.snapshotDraft !== null);
      expect(harness.getLatest().selectedCheckout?.repoPath).toBe("/repo");
      await harness.run((state) => state.setSelectedWorkspaceId("repo-two"));
      await harness.waitFor((state) => state.selectedWorkspaceId === "repo-two");
      expect(harness.getLatest().selectedCheckout?.repoPath).toBe("/repo-two");
      await harness.run((state) => state.chooseMachine(other));
      await harness.waitFor((state) => state.selectedCheckout?.runnerId === other);
      expect(harness.getLatest().selectedCheckout?.repoPath).toBe("/laptop/repo-two");
      expect(harness.runnerSelection.chosen(list, harness.workspaceRecords[1])).toBe(
        TEST_RUNNER_ID,
      );
    } finally {
      await harness.unmount();
    }
  });

  test("a forgotten runner takes its unsaved secrets with it", async () => {
    settingsSnapshotFactory = () => {
      const snapshot = createProfileSettingsSnapshot();
      snapshot.runtimeProfiles = ensureRuntimeProfiles(snapshot).map((profile) =>
        profile.id === "codex"
          ? { ...profile, environment: [{ name: "TOKEN", secret: true }] }
          : profile,
      );
      return snapshot;
    };
    const harness = createHookHarness(true);
    const list = testRunnersList();
    const studio = { ...list.runners[0]!, kind: "remote" as const, runnerId: crypto.randomUUID() };
    const show = (runners: typeof list.runners, revision: number) =>
      harness.queryClient.setQueryData(runnerQueryKeys.list, { ...list, revision, runners });
    show([...list.runners, studio], 1);
    harness.runnerSelection.select(null, studio.runnerId);
    try {
      await harness.mount();
      await harness.waitFor((state) => state.snapshotDraft !== null);
      await harness.run((state) =>
        state.runtimeProfiles.setSecretValues("codex", [{ name: "TOKEN", value: "new" }]),
      );
      expect(harness.getLatest()).toMatchObject({ machineDirty: true, hasUnsavedChanges: true });

      await harness.run(() => {
        show(list.runners, 2);
      });
      await harness.waitFor((state) => state.machine.runnerId === TEST_RUNNER_ID);
      expect(harness.getLatest()).toMatchObject({ machineDirty: false, hasUnsavedChanges: false });
      expect(harness.getLatest().runtimeProfiles.secretValues.size).toBe(0);
    } finally {
      await harness.unmount();
    }
  });

  test("an open modal applies cached Autopilot settings and keeps unsaved rule edits", async () => {
    saveSettingsSnapshot = mock(async () => savedSettingsResult());
    const harness = createHookHarness(true);
    const rules = (actionIds: string[], alwaysStartQaReviewsFresh = false) => ({
      alwaysStartQaReviewsFresh,
      rules: [
        {
          workflowId: "openducktor-spec-plan-build",
          eventId: "taskProgressedToAiReview" as const,
          actionIds,
        },
      ],
    });
    const updateSavedAutopilot = (autopilot: SettingsSnapshot["autopilot"]) =>
      harness.run(() => {
        const queryKey = settingsSnapshotQueryOptions().queryKey;
        const snapshot = harness.queryClient.getQueryData<SettingsSnapshot>(queryKey);
        expect(snapshot).toBeDefined();
        harness.queryClient.setQueryData(queryKey, { ...snapshot!, autopilot });
      });
    try {
      await harness.mount();
      await harness.waitFor((state) => state.snapshotDraft !== null);

      await updateSavedAutopilot(rules(["startQa"]));
      await harness.waitFor(
        (state) => state.snapshotDraft?.autopilot.rules[0]?.actionIds[0] === "startQa",
      );

      await harness.run((state) => {
        state.updateGlobalAutopilotSettings(() => rules([]));
      });
      await updateSavedAutopilot(rules(["startQa"], true));

      await harness.waitFor(
        (state) => state.snapshotDraft?.autopilot.alwaysStartQaReviewsFresh === true,
      );
      expect(harness.getLatest().snapshotDraft?.autopilot).toEqual(rules([], true));
    } finally {
      await harness.unmount();
    }
  });

  test("an opened modal shows Autopilot rules from the refreshed settings snapshot", async () => {
    const harness = createHookHarness(true);
    const saved = {
      alwaysStartQaReviewsFresh: true,
      rules: [
        {
          workflowId: "openducktor-spec-plan-build",
          eventId: "taskProgressedToAiReview" as const,
          actionIds: ["startQa" as const],
        },
      ],
    };
    harness.queryClient.setQueryData(settingsSnapshotQueryOptions().queryKey, {
      ...createSettingsSnapshot(),
      autopilot: saved,
    });
    try {
      await harness.mount();
      await harness.waitFor((state) => state.snapshotDraft !== null);
      await harness.run(() => {});

      expect(harness.getLatest().snapshotDraft?.autopilot).toEqual(saved);
    } finally {
      await harness.unmount();
    }
  });

  test("does not refresh diagnostics when the modal opens", async () => {
    refreshChecks = mock(async () => {});
    saveSettingsSnapshot = mock(async () => savedSettingsResult());
    loadSettingsSnapshot.mockClear();

    const harness = createHookHarness(true);
    await harness.mount();
    await harness.waitFor((state) => state.snapshotDraft !== null);

    expect(refreshChecks).toHaveBeenCalledTimes(0);

    const nextRefreshChecks = mock(async () => {});
    refreshChecks = nextRefreshChecks;
    await harness.update({ isOpen: true, shouldLoad: false });

    expect(nextRefreshChecks).toHaveBeenCalledTimes(0);

    await harness.update({ isOpen: false, shouldLoad: false });
    await harness.update({ isOpen: true, shouldLoad: false });
    await harness.waitFor((state) => state.snapshotDraft !== null);

    expect(nextRefreshChecks).toHaveBeenCalledTimes(0);

    await harness.unmount();
  });

  test("does not report runtime errors before initial executable validation completes", async () => {
    settingsSnapshotFactory = () => {
      const snapshot = createSettingsSnapshot();
      return {
        ...snapshot,
        agentRuntimes: {
          ...snapshot.agentRuntimes,
          codex: {
            ...snapshot.agentRuntimes.codex,
            enabled: true,
            executablePath: "/tools/codex",
          },
        },
      };
    };
    const codexValidation = Promise.withResolvers<RuntimeExecutableCheck>();
    const runtimeExecutablesCheck: HostClient["runtimeExecutablesCheck"] = mock(async (input) => {
      if (input.mode !== "validate") throw new Error("Expected runtime validation");
      const kind = knownRuntimeKindValues.find((candidate) =>
        Object.hasOwn(input.paths, candidate),
      );
      if (!kind) throw new Error("Runtime validation kind is missing");
      if (kind === "codex") return codexValidation.promise;
      const path = input.paths[kind] ?? "";
      return {
        runtimes: [
          {
            kind,
            path,
            ok: kind === "opencode",
            version: kind === "opencode" ? "1.0.0" : null,
            error: kind === "opencode" ? null : "Executable path is empty.",
          },
        ],
      };
    });
    const harness = createHookHarness(true, false, {
      prefillExecutableCheck: false,
      runtimeExecutablesCheck,
    });

    try {
      await harness.mount();
      await harness.waitFor(
        (state) =>
          state.isLoadingRuntimeExecutables &&
          state.runtimeExecutableValidation.results.some(({ kind }) => kind === "opencode"),
      );

      expect(harness.getLatest().runtimeAvailabilityValidationState.totalErrorCount).toBe(0);
      expect(harness.getLatest().settingsSectionErrorCountById.runtimes).toBe(0);

      await harness.run(() => {
        codexValidation.resolve({
          runtimes: [
            {
              kind: "codex",
              path: "/tools/codex",
              ok: true,
              version: "1.0.0",
              error: null,
            },
          ],
        });
      });
      await harness.waitFor((state) => !state.isLoadingRuntimeExecutables);
      expect(harness.getLatest().runtimeAvailabilityValidationState.totalErrorCount).toBe(0);
    } finally {
      codexValidation.resolve({ runtimes: [] });
      await harness.unmount();
    }
  });

  test("checks only the runtime whose executable path changed", async () => {
    const requests: RuntimeKind[][] = [];
    const runtimeExecutablesCheck: HostClient["runtimeExecutablesCheck"] = mock(async (input) => {
      if (input.mode === "discover") {
        return { runtimes: [] };
      }
      const kinds = knownRuntimeKindValues.filter((kind) => kind in input.paths);
      requests.push(kinds);
      return {
        runtimes: kinds.map((kind) => ({
          kind,
          path: input.paths[kind] ?? "",
          ok: true,
          version: `${kind} 1.0.0`,
          error: null,
        })),
      };
    });
    const harness = createHookHarness(true, false, { runtimeExecutablesCheck });

    try {
      await harness.mount();
      await harness.waitFor((state) => state.snapshotDraft !== null);
      requests.length = 0;

      await harness.run((state) => {
        state.updateAgentRuntimes((current) => ({
          ...current,
          opencode: { ...current.opencode, executablePath: "/tools/opencode-next" },
        }));
      });
      await harness.waitFor(() => requests.length > 0);

      expect(requests).toEqual([["opencode"]]);
    } finally {
      await harness.unmount();
    }
  });

  test("does not retry a cached runtime path while another path probe is running", async () => {
    const initialPath = "/tools/opencode-a";
    const pendingPath = "/tools/opencode-b";
    const pendingValidation = Promise.withResolvers<RuntimeExecutableCheck>();
    const repeatedInitialValidation = Promise.withResolvers<RuntimeExecutableCheck>();
    const opencodeRequests: string[] = [];
    settingsSnapshotFactory = () => {
      const snapshot = createSettingsSnapshot();
      return {
        ...snapshot,
        agentRuntimes: {
          ...snapshot.agentRuntimes,
          opencode: {
            defaults: { rules: [] },
            roleOverrides: {},
            enabled: true,
            executablePath: initialPath,
          },
          codex: { ...snapshot.agentRuntimes.codex, enabled: false },
          claude: { ...snapshot.agentRuntimes.claude, enabled: false },
        },
      };
    };
    const runtimeExecutablesCheck: HostClient["runtimeExecutablesCheck"] = mock(async (input) => {
      if (input.mode !== "validate") throw new Error("Expected runtime validation");
      const kind = knownRuntimeKindValues.find((candidate) =>
        Object.hasOwn(input.paths, candidate),
      );
      if (!kind) throw new Error("Runtime validation kind is missing");
      const path = input.paths[kind] ?? "";
      if (kind !== "opencode") {
        return {
          runtimes: [{ kind, path, ok: true, version: "1.0.0", error: null }],
        };
      }

      opencodeRequests.push(path);
      if (path === pendingPath) return pendingValidation.promise;
      if (opencodeRequests.filter((request) => request === initialPath).length > 1) {
        return repeatedInitialValidation.promise;
      }
      throw new Error("Initial OpenCode validation failed");
    });
    const harness = createHookHarness(true, false, {
      prefillExecutableCheck: false,
      runtimeExecutablesCheck,
    });

    try {
      await harness.mount();
      await harness.waitFor((state) => state.runtimeExecutablesError !== null);

      await harness.run((state) => {
        state.updateAgentRuntimes((current) => ({
          ...current,
          opencode: { ...current.opencode, executablePath: pendingPath },
        }));
      });
      await harness.waitFor(() => opencodeRequests.includes(pendingPath));

      await harness.run((state) => {
        state.updateAgentRuntimes((current) => ({
          ...current,
          opencode: { ...current.opencode, executablePath: initialPath },
        }));
      });
      await harness.waitFor((state) => state.runtimeExecutablesError !== null);
      await harness.run((state) => {
        void state.runtimeExecutableValidation.refetch();
      });
      await harness.run(async () => {
        await Promise.resolve();
        await Promise.resolve();
      });

      expect(opencodeRequests.filter((path) => path === initialPath)).toHaveLength(1);

      await harness.run(() => {
        pendingValidation.resolve({
          runtimes: [
            {
              kind: "opencode",
              path: pendingPath,
              ok: true,
              version: "1.0.0",
              error: null,
            },
          ],
        });
      });
      await harness.waitFor(
        () => opencodeRequests.filter((path) => path === initialPath).length === 2,
      );
    } finally {
      pendingValidation.resolve({ runtimes: [] });
      repeatedInitialValidation.resolve({ runtimes: [] });
      await harness.unmount();
    }
  });

  test("an abbreviation and a tile color edit reach the settings save payload", async () => {
    const savedWorkspaces: NonNullable<SettingsSnapshotSaveInput["workspaces"]>[string][] = [];
    saveSettingsSnapshot = mock(async (snapshot) => {
      const repo = snapshot.workspaces?.repo;
      if (repo) {
        savedWorkspaces.push(repo);
      }
      return savedSettingsResult();
    });
    const harness = createHookHarness(true);

    try {
      await harness.mount();
      await harness.waitFor((state) => state.snapshotDraft !== null);

      await harness.run(async (state) => {
        state.updateSelectedRepoConfig((repoConfig) => ({
          ...repoConfig,
          abbreviation: " iOS ",
          tileColor: "#f08c00",
        }));
      });

      expect(harness.getLatest().snapshotDraft?.workspaces.repo?.abbreviation).toBe(" iOS ");

      let didSave = false;
      await harness.run(async (state) => {
        didSave = await state.submit();
      });

      expect(didSave).toBe(true);
      expect(savedWorkspaces).toHaveLength(1);
      expect(savedWorkspaces[0]).not.toHaveProperty("checkout");
      expect(savedWorkspaces[0]).toMatchObject({
        abbreviation: { type: "set", value: "iOS" },
        tileColor: { type: "set", value: "#f08c00" },
      });
    } finally {
      await harness.unmount();
    }
  });

  test("an unchanged repository does not reach the settings save payload", async () => {
    saveSettingsSnapshot = mock(async () => savedSettingsResult());
    const harness = createHookHarness(true);

    try {
      await harness.mount();
      await harness.waitFor((state) => state.snapshotDraft !== null);

      let didSave = false;
      await harness.run(async (state) => {
        didSave = await state.submit();
      });

      expect(didSave).toBe(true);
      expect(saveSettingsSnapshot).not.toHaveBeenCalled();
    } finally {
      await harness.unmount();
    }
  });

  test("fails closed when runtime definitions cannot load", async () => {
    saveSettingsSnapshot = mock(async () => savedSettingsResult());
    const harness = createHookHarness(true, false, {
      runtimeDefinitionsError: "Definitions failed",
    });

    try {
      await harness.mount();
      await harness.waitFor((state) => state.snapshotDraft !== null);

      expect(harness.getLatest().runtimeDefinitionsError).toBe("Definitions failed");
      let didSave = true;
      await harness.run(async (state) => {
        didSave = await state.submit();
      });
      expect(didSave).toBe(false);
      expect(harness.getLatest().saveError).toContain("Definitions failed");
      expect(saveSettingsSnapshot).not.toHaveBeenCalled();
    } finally {
      await harness.unmount();
    }
  });

  test("fails closed when runtime executable validation cannot load", async () => {
    const requestedKinds: RuntimeKind[] = [];
    const attemptCountByKind = {
      opencode: 0,
      codex: 0,
      claude: 0,
      antigravity: 0,
    } satisfies Record<RuntimeKind, number>;
    const initialValidationByKind = {
      opencode: Promise.withResolvers<RuntimeExecutableCheck>(),
      codex: Promise.withResolvers<RuntimeExecutableCheck>(),
      claude: Promise.withResolvers<RuntimeExecutableCheck>(),
      antigravity: Promise.withResolvers<RuntimeExecutableCheck>(),
    } satisfies Record<RuntimeKind, PromiseWithResolvers<RuntimeExecutableCheck>>;
    const repeatedValidationByKind = {
      opencode: Promise.withResolvers<RuntimeExecutableCheck>(),
      codex: Promise.withResolvers<RuntimeExecutableCheck>(),
      claude: Promise.withResolvers<RuntimeExecutableCheck>(),
      antigravity: Promise.withResolvers<RuntimeExecutableCheck>(),
    } satisfies Record<RuntimeKind, PromiseWithResolvers<RuntimeExecutableCheck>>;
    const runtimeExecutablesCheck: HostClient["runtimeExecutablesCheck"] = mock(async (input) => {
      if (input.mode !== "validate") throw new Error("Expected runtime validation");
      const kind = knownRuntimeKindValues.find((candidate) =>
        Object.hasOwn(input.paths, candidate),
      );
      if (!kind) throw new Error("Runtime validation kind is missing");
      requestedKinds.push(kind);
      attemptCountByKind[kind] += 1;
      return attemptCountByKind[kind] === 1
        ? initialValidationByKind[kind].promise
        : repeatedValidationByKind[kind].promise;
    });
    saveSettingsSnapshot = mock(async () => savedSettingsResult());
    const harness = createHookHarness(true, false, {
      prefillExecutableCheck: false,
      runtimeExecutablesCheck,
    });

    try {
      await harness.mount();
      await harness.waitFor(() => requestedKinds.length === knownRuntimeKindValues.length);
      await harness.run(() => {
        for (const kind of knownRuntimeKindValues) {
          initialValidationByKind[kind].reject(new Error("Executable validation failed"));
        }
      });
      await harness.waitFor((state) => state.runtimeExecutablesError !== null);
      await harness.run(async () => {
        await Promise.resolve();
        await Promise.resolve();
      });

      expect(harness.getLatest().runtimeExecutablesError).toBe("Executable validation failed");
      expect(requestedKinds.toSorted()).toEqual(knownRuntimeKindValues.toSorted());
      let didSave = true;
      await harness.run(async (state) => {
        didSave = await state.submit();
      });
      expect(didSave).toBe(false);
      expect(harness.getLatest().saveError).toContain("Executable validation failed");
      expect(saveSettingsSnapshot).not.toHaveBeenCalled();
    } finally {
      for (const kind of knownRuntimeKindValues) {
        repeatedValidationByKind[kind].resolve({ runtimes: [] });
      }
      await harness.unmount();
    }
  });

  test("keeps local model warnings when the runner has no checkout", async () => {
    const model = { runtimeKind: "codex" as const, providerId: "openai", modelId: "o3" };
    settingsSnapshotFactory = () => {
      const snapshot = createSettingsSnapshot();
      for (const workspace of Object.values(snapshot.workspaces)) workspace.checkouts = [];
      snapshot.workspaces.repo!.defaultModel = model;
      snapshot.runtimeProfiles = [
        {
          id: "codex",
          name: "Codex",
          runtimeKind: "codex",
          enabled: true,
          arguments: [],
          environment: [],
          executablePath: "",
          loginFolder: null,
          disabledModels: [{ providerId: "openai", modelIds: ["o3"] }],
        },
      ];
      return snapshot;
    };
    const harness = createHookHarness(true, true, { withoutCheckout: true });
    harness.presence.workspaceRecordsAreCurrent = false;
    try {
      await harness.mount();
      await harness.waitFor((state) => state.snapshotDraft !== null);
      expect(harness.getLatest().modelSelection).toBeUndefined();
      harness.presence.workspaceRecordsAreCurrent = true;
      await harness.update({ isOpen: true, shouldLoad: true });
      const selection = harness.getLatest().modelSelection;
      expect(selection?.hasCheckout).toBe(false);
      expect(selection?.snapshot.workspaces.repo?.defaultModel).toEqual(model);
      expect(selection?.snapshot.notice).toBeFalsy();
    } finally {
      await harness.unmount();
    }
  });

  test("saves unrelated settings while retaining defaults for a disabled runtime", async () => {
    const defaultModel = { runtimeKind: "codex" as const, providerId: "openai", modelId: "o3" };
    settingsSnapshotFactory = () => {
      const snapshot = createSettingsSnapshot();
      snapshot.agentRuntimes.codex.enabled = false;
      snapshot.workspaces.repo!.defaultModel = defaultModel;
      snapshot.workspaces.repo!.agentDefaults.build = defaultModel;
      snapshot.workspaces["repo-two"]!.agentDefaults.qa = defaultModel;
      return snapshot;
    };
    saveSettingsSnapshot = mock(async (input: SettingsSnapshotSaveInput) => {
      settingsSnapshotSaveInputSchema.parse(input);
      return savedSettingsResult();
    });
    const harness = createHookHarness(true);
    try {
      await harness.mount();
      await harness.waitFor(
        (state) => state.snapshotDraft !== null && !state.isLoadingRuntimeExecutables,
      );
      await harness.run((state) =>
        state.updateGlobalChatSettings((chat) => ({
          ...chat,
          showThinkingMessages: true,
        })),
      );
      let didSave = false;
      await harness.run(async (state) => {
        didSave = await state.submit();
      });
      expect(didSave).toBe(true);
      expect(harness.getLatest().selectedRepoModelWarnings).toEqual([
        'Default Model runtime "Codex" is disabled.',
        'build agent runtime "Codex" is disabled.',
      ]);
      expect(harness.getLatest().hasRuntimeAvailabilityErrors).toBe(false);
      expect(harness.getLatest().settingsSectionErrorCountById.repositories).toBe(0);
      expect(harness.getLatest().saveError).toBeNull();
      expect(saveSettingsSnapshot).toHaveBeenCalledTimes(1);
      const saved = saveSettingsSnapshot.mock.calls[0]![0];
      expect(saved.global?.chat?.showThinkingMessages).toBe(true);
      expect(saved.workspaces).toBeUndefined();
    } finally {
      await harness.unmount();
    }
  });

  test("does not block settings when validation fails for a disabled runtime", async () => {
    const requestedKinds: RuntimeKind[] = [];
    const runtimeExecutablesCheck: HostClient["runtimeExecutablesCheck"] = mock(async (input) => {
      const kind = knownRuntimeKindValues.find((candidate) =>
        Object.hasOwn(input.paths, candidate),
      );
      if (!kind) throw new Error("Runtime validation kind is missing");
      requestedKinds.push(kind);
      if (kind === "claude") throw new Error("Disabled Claude validation failed");
      const path = input.paths[kind] ?? "";
      return {
        runtimes: [{ kind, path, ok: true, version: "1.0.0", error: null }],
      };
    });
    saveSettingsSnapshot = mock(async () => savedSettingsResult());
    const harness = createHookHarness(true, false, {
      prefillExecutableCheck: false,
      runtimeExecutablesCheck,
    });

    try {
      await harness.mount();
      await harness.waitFor(() => requestedKinds.length === knownRuntimeKindValues.length);
      await harness.waitFor((state) => !state.isLoadingRuntimeExecutables);

      expect(harness.getLatest().runtimeExecutablesError).toBeNull();
      await harness.run((state) => {
        state.updateGlobalChatSettings((chat) => ({
          ...chat,
          showThinkingMessages: true,
        }));
      });
      let didSave = false;
      await harness.run(async (state) => {
        didSave = await state.submit();
      });
      expect(didSave).toBe(true);
      expect(saveSettingsSnapshot).toHaveBeenCalledTimes(1);
    } finally {
      await harness.unmount();
    }
  });

  test("does not block settings while a disabled runtime validation is pending", async () => {
    const claudeValidation = Promise.withResolvers<RuntimeExecutableCheck>();
    const requestedKinds: RuntimeKind[] = [];
    const runtimeExecutablesCheck: HostClient["runtimeExecutablesCheck"] = mock(async (input) => {
      const kind = knownRuntimeKindValues.find((candidate) =>
        Object.hasOwn(input.paths, candidate),
      );
      if (!kind) throw new Error("Runtime validation kind is missing");
      requestedKinds.push(kind);
      if (kind === "claude") return claudeValidation.promise;
      const path = input.paths[kind] ?? "";
      return {
        runtimes: [{ kind, path, ok: true, version: "1.0.0", error: null }],
      };
    });
    saveSettingsSnapshot = mock(async () => savedSettingsResult());
    const harness = createHookHarness(true, false, {
      prefillExecutableCheck: false,
      runtimeExecutablesCheck,
    });

    try {
      await harness.mount();
      await harness.waitFor(() => requestedKinds.length === knownRuntimeKindValues.length);
      await harness.waitFor((state) => !state.isLoadingRuntimeExecutables);

      await harness.run((state) => {
        state.updateGlobalChatSettings((chat) => ({
          ...chat,
          showThinkingMessages: true,
        }));
      });
      let didSave = false;
      await harness.run(async (state) => {
        didSave = await state.submit();
      });
      expect(didSave).toBe(true);
      expect(saveSettingsSnapshot).toHaveBeenCalledTimes(1);
    } finally {
      claudeValidation.resolve({ runtimes: [] });
      await harness.unmount();
    }
  });

  test("selects the exact required repository instead of the active workspace", async () => {
    const harness = createHookHarness(true, false, { requiredWorkspaceId: "repo-two" });
    await harness.mount();
    await harness.waitFor((state) => state.snapshotDraft !== null);

    expect(harness.getLatest().selectedWorkspaceId).toBe("repo-two");
    expect(harness.getLatest().selectedRepoConfig?.checkouts[0]?.checkout?.repoPath).toBe(
      "/repo-two",
    );
    expect(harness.getLatest().requiredWorkspaceSelectionUnresolved).toBe(false);
    await harness.unmount();
  });

  test("does not fall back to the active workspace when the required repository is null", async () => {
    const harness = createHookHarness(true, false, { requiredWorkspaceId: null });
    await harness.mount();
    await harness.waitFor((state) => state.snapshotDraft !== null);

    expect(harness.getLatest().selectedWorkspaceId).toBeNull();
    expect(harness.getLatest().selectedRepoConfig).toBeNull();
    expect(harness.getLatest().requiredWorkspaceSelectionUnresolved).toBe(true);
    expect(harness.getLatest().requiredWorkspaceId).toBeNull();

    await harness.run((state) => state.setSelectedWorkspaceId("repo-two"));
    expect(harness.getLatest().selectedWorkspaceId).toBe("repo-two");
    expect(harness.getLatest().requiredWorkspaceSelectionUnresolved).toBe(false);
    await harness.unmount();
  });

  test("clears stale selection on close and reapplies the required repository on reopen", async () => {
    const harness = createHookHarness(true, false, { requiredWorkspaceId: "repo-two" });
    await harness.mount();
    await harness.waitFor((state) => state.snapshotDraft !== null);

    await harness.run((state) => state.setSelectedWorkspaceId("repo"));
    expect(harness.getLatest().selectedWorkspaceId).toBe("repo");

    await harness.update({ isOpen: false, shouldLoad: false });
    expect(harness.getLatest().snapshotDraft).toBeNull();
    expect(harness.getLatest().selectedWorkspaceId).toBeNull();
    expect(harness.getLatest().requiredWorkspaceSelectionUnresolved).toBe(false);
    expect(harness.getLatest().requiredWorkspaceId).toBe("repo-two");

    await harness.update({ isOpen: true, shouldLoad: false });
    await harness.waitFor((state) => state.snapshotDraft !== null);
    expect(harness.getLatest().selectedWorkspaceId).toBe("repo-two");
    expect(harness.getLatest().selectedRepoConfig?.checkouts[0]?.checkout?.repoPath).toBe(
      "/repo-two",
    );
    await harness.unmount();
  });

  test("does not fall back when the required repository is missing", async () => {
    const harness = createHookHarness(true, false, { requiredWorkspaceId: "missing" });
    await harness.mount();
    await harness.waitFor((state) => state.snapshotDraft !== null);

    expect(harness.getLatest().selectedWorkspaceId).toBeNull();
    expect(harness.getLatest().selectedRepoConfig).toBeNull();
    expect(harness.getLatest().requiredWorkspaceSelectionUnresolved).toBe(true);
    expect(harness.getLatest().requiredWorkspaceId).toBe("missing");

    await harness.run((state) => state.setSelectedWorkspaceId("repo-two"));
    expect(harness.getLatest().selectedWorkspaceId).toBe("repo-two");
    expect(harness.getLatest().requiredWorkspaceSelectionUnresolved).toBe(false);
    await harness.unmount();
  });

  for (const enabled of [true, false]) {
    test(`blocks an invalid Azure mapping after switching workspaces when enabled is ${enabled}`, async () => {
      saveSettingsSnapshot = mock(async () => savedSettingsResult());
      const harness = createHookHarness(true);
      try {
        await harness.mount();
        await harness.waitFor((state) => state.snapshotDraft !== null);

        await harness.run((state) => {
          state.updateSelectedRepoConfig((repoConfig) => {
            const repository = {
              providerId: "azure_devops" as const,
              deployment: "server" as const,
              serviceUrl: "https://azure.example.test/installation",
              organization: "DefaultCollection",
              project: "Project",
              name: "Repo",
            };
            return {
              ...repoConfig,
              git: {
                provider: {
                  id: "azure_devops",
                  enabled,
                  autoDetected: false,
                  repository,
                  settings: {
                    remoteMappings: [
                      { remoteName: "origin", fetchUrl: "", pushUrls: [], repository },
                    ],
                  },
                },
              },
            };
          });
          state.setGitProviderValidationErrorCount(1);
        });
        await harness.run((state) => state.setSelectedWorkspaceId("repo-two"));

        await harness.run(async (state) => {
          expect(await state.submit()).toBe(false);
        });
        expect(saveSettingsSnapshot).not.toHaveBeenCalled();
        expect(harness.getLatest().saveError).toContain("repo");
      } finally {
        await harness.unmount();
      }
    });
  }

  test("loads profile catalogs for Agent runtimes and skips them in General", async () => {
    settingsSnapshotFactory = createProfileSettingsSnapshot;
    const loadRepoRuntimeCatalog = mock(async () => ({
      models: {
        status: "available" as const,
        catalog: {
          models: [],
          defaultModelsByProvider: {},
          profiles: [],
        },
      },
    }));

    const harness = createHookHarness(true, false, { loadRepoRuntimeCatalog });
    await harness.mount();
    await harness.waitFor((state) => state.snapshotDraft !== null);

    expect(loadRepoRuntimeCatalog).toHaveBeenCalledTimes(0);
    expect(harness.getLatest().getCatalogForRuntime("opencode")).toBeNull();

    await harness.update({ isOpen: true, shouldLoad: true });
    await harness.waitFor((state) => state.getCatalogForRuntime("opencode") !== null);

    expect(loadRepoRuntimeCatalog).toHaveBeenCalledTimes(1);
    expect(loadRepoRuntimeCatalog).toHaveBeenCalledWith({
      runnerId: TEST_RUNNER_ID,
      workspaceId: "repo",
      runtimeKind: "opencode",
      workingDirectory: "/repo",
    });

    await harness.unmount();
  });

  test("keeps disabled runtimes visible while exposing only enabled runtimes for repository defaults", async () => {
    const harness = createHookHarness(true);
    await harness.mount();
    await harness.waitFor((state) => state.snapshotDraft !== null);

    expect(harness.getLatest().runtimeDefinitions.map((definition) => definition.kind)).toEqual([
      "opencode",
      "codex",
    ]);
    expect(
      harness.getLatest().availableRuntimeDefinitions.map((definition) => definition.kind),
    ).toEqual(["opencode"]);

    await harness.run((state) => {
      state.updateAgentRuntimes((agentRuntimes) => ({
        ...agentRuntimes,
        codex: { ...agentRuntimes.codex, enabled: true },
      }));
    });

    expect(
      harness.getLatest().availableRuntimeDefinitions.map((definition) => definition.kind),
    ).toEqual(["opencode", "codex"]);

    await harness.unmount();
  });

  test("resets Codex danger acknowledgement when dangerous selections are removed", async () => {
    const harness = createHookHarness(true);

    try {
      await harness.mount();
      await harness.waitFor((state) => state.snapshotDraft !== null);

      await harness.run((state) => {
        state.updateAgentRuntimes((agentRuntimes) => ({
          ...agentRuntimes,
          codex: {
            ...agentRuntimes.codex,
            defaults: {
              ...agentRuntimes.codex.defaults,
              approvalPolicy: "never",
            },
          },
        }));
      });

      expect(harness.getLatest().hasUnacknowledgedCodexDangerousSettings).toBe(true);

      await harness.run((state) => {
        state.setCodexDangerAcknowledged(true);
      });

      expect(harness.getLatest().isCodexDangerAcknowledged).toBe(true);
      expect(harness.getLatest().hasUnacknowledgedCodexDangerousSettings).toBe(false);

      await harness.run((state) => {
        state.updateAgentRuntimes((agentRuntimes) => ({
          ...agentRuntimes,
          codex: {
            ...agentRuntimes.codex,
            defaults: {
              ...agentRuntimes.codex.defaults,
              approvalPolicy: "on-request",
            },
          },
        }));
      });
      await harness.waitFor((state) => !state.isCodexDangerAcknowledged);

      expect(harness.getLatest().hasUnacknowledgedCodexDangerousSettings).toBe(false);
    } finally {
      await harness.unmount();
    }
  });

  test("requires a new Codex danger acknowledgement after reopen", async () => {
    const harness = createHookHarness(true);

    try {
      await harness.mount();
      await harness.waitFor((state) => state.snapshotDraft !== null);

      const addDangerousSetting = (state: ReturnType<typeof harness.getLatest>): void => {
        state.updateAgentRuntimes((agentRuntimes) => ({
          ...agentRuntimes,
          codex: {
            ...agentRuntimes.codex,
            defaults: {
              ...agentRuntimes.codex.defaults,
              approvalPolicy: "never",
            },
          },
        }));
      };

      await harness.run(addDangerousSetting);
      await harness.run((state) => state.setCodexDangerAcknowledged(true));
      expect(harness.getLatest().isCodexDangerAcknowledged).toBe(true);

      await harness.update({ isOpen: false, shouldLoad: false });
      await harness.update({ isOpen: true, shouldLoad: false });
      await harness.waitFor((state) => state.snapshotDraft !== null);
      await harness.run(addDangerousSetting);

      expect(harness.getLatest().isCodexDangerAcknowledged).toBe(false);
      expect(harness.getLatest().hasUnacknowledgedCodexDangerousSettings).toBe(true);
    } finally {
      await harness.unmount();
    }
  });

  test("does not require Codex danger acknowledgement for already persisted risky settings", async () => {
    settingsSnapshotFactory = () => ({
      ...createSettingsSnapshot(),
      agentRuntimes: {
        ...DEFAULT_AGENT_RUNTIMES,
        codex: {
          ...DEFAULT_AGENT_RUNTIMES.codex,
          defaults: {
            ...DEFAULT_AGENT_RUNTIMES.codex.defaults,
            sandboxMode: "danger-full-access",
          },
        },
      },
    });
    const harness = createHookHarness(true);

    try {
      await harness.mount();
      await harness.waitFor((state) => state.snapshotDraft !== null);

      expect(harness.getLatest().isCodexDangerAcknowledged).toBe(false);
      expect(harness.getLatest().hasUnacknowledgedCodexDangerousSettings).toBe(false);
    } finally {
      await harness.unmount();
    }
  });

  test("requires Codex danger acknowledgement when a draft adds another risky setting", async () => {
    settingsSnapshotFactory = () => ({
      ...createSettingsSnapshot(),
      agentRuntimes: {
        ...DEFAULT_AGENT_RUNTIMES,
        codex: {
          ...DEFAULT_AGENT_RUNTIMES.codex,
          defaults: {
            ...DEFAULT_AGENT_RUNTIMES.codex.defaults,
            sandboxMode: "danger-full-access",
          },
        },
      },
    });
    const harness = createHookHarness(true);

    try {
      await harness.mount();
      await harness.waitFor((state) => state.snapshotDraft !== null);

      expect(harness.getLatest().hasUnacknowledgedCodexDangerousSettings).toBe(false);

      await harness.run((state) => {
        state.updateAgentRuntimes((agentRuntimes) => ({
          ...agentRuntimes,
          codex: {
            ...agentRuntimes.codex,
            defaults: {
              ...agentRuntimes.codex.defaults,
              approvalPolicy: "never",
            },
          },
        }));
      });

      expect(harness.getLatest().hasUnacknowledgedCodexDangerousSettings).toBe(true);

      await harness.run((state) => {
        state.setCodexDangerAcknowledged(true);
      });

      expect(harness.getLatest().hasUnacknowledgedCodexDangerousSettings).toBe(false);
    } finally {
      await harness.unmount();
    }
  });

  test("recalculates catalog runtime kinds when the selected repo changes", async () => {
    settingsSnapshotFactory = createProfileSettingsSnapshot;
    const loadRepoRuntimeCatalog = mock(async () => ({
      models: {
        status: "available" as const,
        catalog: {
          models: [],
          defaultModelsByProvider: {},
          profiles: [],
        },
      },
    }));

    const harness = createHookHarness(true, true, { loadRepoRuntimeCatalog });
    await harness.mount();
    await harness.waitFor((state) => state.snapshotDraft !== null);
    await harness.waitFor((state) => state.getCatalogForRuntime("opencode") !== null);

    loadRepoRuntimeCatalog.mockClear();

    await harness.run((state) => {
      state.setSelectedWorkspaceId("repo-two");
    });
    await harness.waitFor((state) => state.getCatalogForRuntime("opencode") !== null);

    expect(loadRepoRuntimeCatalog).toHaveBeenCalledTimes(1);
    expect(loadRepoRuntimeCatalog).toHaveBeenCalledWith({
      runnerId: TEST_RUNNER_ID,
      workspaceId: "repo-two",
      runtimeKind: "opencode",
      workingDirectory: "/repo-two",
    });

    await harness.unmount();
  });

  test("keeps role edits local until Save Settings and discards them on Cancel", async () => {
    saveSettingsSnapshot = mock(async () => savedSettingsResult());
    const harness = createHookHarness(true);
    const role = { id: "review", name: "Reviewer", systemPrompt: "Review code." };
    try {
      await harness.mount();
      await harness.waitFor((state) => state.snapshotDraft !== null);
      await harness.run((state) => state.updateCustomAgentRoles(() => [role]));
      expect(harness.getLatest().snapshotDraft?.customAgentRoles).toEqual([role]);
      expect(saveSettingsSnapshot).not.toHaveBeenCalled();
      await harness.run((state) => state.discardDraft());
      await harness.update({ isOpen: false, shouldLoad: false });
      await harness.update({ isOpen: true, shouldLoad: false });
      await harness.waitFor((state) => state.snapshotDraft !== null);
      expect(harness.getLatest().snapshotDraft?.customAgentRoles).toEqual([]);
      await harness.run((state) => state.updateCustomAgentRoles(() => [role]));
      let saved = false;
      await harness.run(async (state) => {
        saved = await state.submit();
      });
      expect(saved).toBe(true);
      expect(saveSettingsSnapshot).toHaveBeenCalledWith(
        expect.objectContaining({ customAgentRoles: { create: [role] } }),
        undefined,
        undefined,
      );
    } finally {
      await harness.unmount();
    }
  });

  test("discards a confirmed role deletion on Cancel", async () => {
    const role = { id: "review", name: "Reviewer", systemPrompt: "Review code." };
    settingsSnapshotFactory = () => ({ ...createSettingsSnapshot(), customAgentRoles: [role] });
    saveSettingsSnapshot = mock(async () => savedSettingsResult());
    const harness = createHookHarness(true);
    try {
      await harness.mount();
      await harness.waitFor((state) => state.snapshotDraft !== null);
      await harness.run((state) => state.updateCustomAgentRoles(() => []));
      expect(harness.getLatest().snapshotDraft?.customAgentRoles).toEqual([]);
      expect(saveSettingsSnapshot).not.toHaveBeenCalled();
      await harness.run((state) => state.discardDraft());
      await harness.update({ isOpen: false, shouldLoad: false });
      await harness.update({ isOpen: true, shouldLoad: false });
      await harness.waitFor((state) => state.snapshotDraft !== null);
      expect(harness.getLatest().snapshotDraft?.customAgentRoles).toEqual([role]);
      expect(saveSettingsSnapshot).not.toHaveBeenCalled();
    } finally {
      await harness.unmount();
    }
  });

  test("blocks Save Settings for invalid roles and retains the draft after a failed save", async () => {
    saveSettingsSnapshot = mock(async () => {
      throw new Error("Settings write failed");
    });
    const harness = createHookHarness(true);
    try {
      await harness.mount();
      await harness.waitFor((state) => state.snapshotDraft !== null);
      await harness.run((state) =>
        state.updateCustomAgentRoles(() => [{ id: "one", name: "", systemPrompt: "" }]),
      );
      expect(harness.getLatest().settingsSectionErrorCountById["custom-agent-roles"]).toBe(2);
      await harness.run(async (state) => {
        expect(await state.submit()).toBe(false);
      });
      expect(saveSettingsSnapshot).not.toHaveBeenCalled();
      const role = { id: "one", name: "Reviewer", systemPrompt: "Review." };
      await harness.run((state) => state.updateCustomAgentRoles(() => [role]));
      await harness.run(async (state) => {
        expect(await state.submit()).toBe(false);
      });
      expect(harness.getLatest().saveError).toBe("Settings write failed");
      expect(harness.getLatest().snapshotDraft?.customAgentRoles).toEqual([role]);
      expect(harness.getLatest().isSaving).toBe(false);
    } finally {
      await harness.unmount();
    }
  });

  test("blocks invalid OpenCode drafts and retains ordered rules after a failed save", async () => {
    saveSettingsSnapshot = mock(async () => {
      throw new Error("Config write failed");
    });
    const harness = createHookHarness(true);
    try {
      await harness.mount();
      await harness.waitFor((state) => state.snapshotDraft !== null);
      await harness.run((state) =>
        state.updateAgentRuntimes((current) => ({
          ...current,
          opencode: {
            ...current.opencode,
            defaults: {
              rules: [
                { permission: "bash", pattern: "*", action: "deny" },
                { permission: "bash", pattern: " ", action: "allow" },
              ],
            },
          },
        })),
      );
      expect(harness.getLatest().openCodePermissionErrorCount).toBe(1);
      await harness.run(async (state) => {
        expect(await state.submit()).toBe(false);
      });
      expect(saveSettingsSnapshot).not.toHaveBeenCalled();
      expect(harness.getLatest().saveError).toContain("Defaults rule 2");
      await harness.run((state) =>
        state.updateAgentRuntimes((current) => ({
          ...current,
          opencode: {
            ...current.opencode,
            defaults: {
              rules: current.opencode.defaults.rules.map((rule, index) =>
                index === 1 ? { ...rule, pattern: "git *" } : rule,
              ),
            },
          },
        })),
      );
      expect(harness.getLatest().openCodePermissionErrorCount).toBe(0);
      await harness.run(async (state) => {
        expect(await state.submit()).toBe(false);
      });
      expect(harness.getLatest().saveError).toBe("Config write failed");
      expect(harness.getLatest().snapshotDraft?.agentRuntimes.opencode.defaults.rules).toEqual([
        { permission: "bash", pattern: "*", action: "deny" },
        { permission: "bash", pattern: "git *", action: "allow" },
      ]);
      expect(harness.getLatest().isSaving).toBe(false);
    } finally {
      await harness.unmount();
    }
  });

  test("a partial save acknowledges a cleared workspace path and retries only preferences", async () => {
    settingsSnapshotFactory = () => {
      const snapshot = createSettingsSnapshot();
      snapshot.workspaces.repo!.checkouts = [
        {
          runnerId: TEST_RUNNER_ID,
          checkout: {
            repoPath: "/repo",
            worktreeBasePath: "/custom/worktrees",
          },
        },
      ];
      return snapshot;
    };
    saveSettingsSnapshot = mock(async () => savedSettingsResult()).mockResolvedValueOnce({
      type: "partial",
      shared: "saved",
      preferences: { message: "Preferences file is read-only." },
      workspaces: [],
      runtimeApplications: [],
      refreshError: null,
    });
    const harness = createHookHarness(true);
    try {
      await harness.mount();
      await harness.waitFor((state) => state.snapshotDraft !== null);
      await harness.run((state) => {
        state.updateSelectedRepoConfig((repo) => ({
          ...repo,
          checkouts: [
            { runnerId: TEST_RUNNER_ID, checkout: { repoPath: "/repo", worktreeBasePath: "" } },
          ],
        }));
        state.updateGlobalChatSettings((chat) => ({ ...chat, showThinkingMessages: true }));
      });
      await harness.run(async (state) => expect(await state.submit()).toBe(false));
      expect(saveSettingsSnapshot.mock.calls[0]?.[0]?.workspaces).toEqual({
        repo: {
          checkout: {
            runnerId: TEST_RUNNER_ID,
            expectedRepoPath: "/repo",
            worktreeBasePath: { type: "clear" },
          },
        },
      });
      expect(harness.getLatest().saveError).toBeNull();
      expect(
        harness.getLatest().snapshotDraft?.workspaces.repo?.checkouts[0]?.checkout
          ?.worktreeBasePath,
      ).toBeUndefined();
      expect(harness.getLatest().snapshotDraft?.chat.showThinkingMessages).toBe(true);
      await harness.run(async (state) => expect(await state.submit()).toBe(true));
      expect(saveSettingsSnapshot.mock.calls[1]?.[0]).toEqual({
        global: { chat: { showThinkingMessages: true } },
      });
    } finally {
      await harness.unmount();
    }
  });

  test("saves chat-only edits through the settings snapshot query path", async () => {
    refreshChecks = mock(async () => {});
    saveSettingsSnapshot = mock(async () => savedSettingsResult());
    loadSettingsSnapshot.mockClear();

    const harness = createHookHarness(true);
    await harness.mount();
    await harness.waitFor((state) => state.snapshotDraft !== null);

    await harness.run((state) => {
      state.updateGlobalChatSettings((chat) => ({
        ...chat,
        showThinkingMessages: true,
      }));
      state.updateGlobalAppearanceSettings((appearance) => ({
        ...appearance,
        horizontalScrollbarVisibility: "hide",
      }));
    });

    let didSave = false;
    await harness.run(async (state) => {
      didSave = await state.submit();
    });

    expect(didSave).toBe(true);
    expect(saveSettingsSnapshot).toHaveBeenCalledWith(
      {
        global: {
          chat: { showThinkingMessages: true },
          appearance: { horizontalScrollbarVisibility: "hide" },
        },
      },
      undefined,
      undefined,
    );
    expect(refreshChecks).not.toHaveBeenCalled();
    await harness.unmount();
  });

  test("keeps action edits in the draft until Save Settings and discards them on Cancel", async () => {
    saveSettingsSnapshot = mock(async () => savedSettingsResult());
    const actions = {
      items: [
        {
          id: "test",
          icon: "test" as const,
          name: "Test",
          command: "bun test",
          runOnWorktreeCreate: false,
          waitBeforeAgentStart: false,
        },
      ],
      defaultActionId: "test",
    };
    const harness = createHookHarness(true);

    try {
      await harness.mount();
      await harness.waitFor((state) => state.snapshotDraft !== null);
      await harness.run((state) => {
        state.updateSelectedRepoConfig((repoConfig) => ({ ...repoConfig, actions }));
      });
      expect(harness.getLatest().selectedRepoConfig?.actions).toEqual(actions);
      expect(saveSettingsSnapshot).not.toHaveBeenCalled();

      await harness.run((state) => state.discardDraft());
      await harness.update({ isOpen: false, shouldLoad: false });
      await harness.update({ isOpen: true, shouldLoad: false });
      await harness.waitFor((state) => state.snapshotDraft !== null);
      expect(harness.getLatest().selectedRepoConfig?.actions).toEqual({
        items: [],
        defaultActionId: null,
      });

      await harness.run((state) => {
        state.updateSelectedRepoConfig((repoConfig) => ({ ...repoConfig, actions }));
      });
      let saved = false;
      await harness.run(async (state) => {
        saved = await state.submit();
      });

      expect(saved).toBe(true);
      expect(saveSettingsSnapshot.mock.calls[0]?.[0].workspaces?.repo?.actions).toEqual(actions);
    } finally {
      await harness.unmount();
    }
  });

  test("surfaces agent default runtime validation errors before saving", async () => {
    saveSettingsSnapshot = mock(async () => savedSettingsResult());

    const harness = createHookHarness(true);

    try {
      await harness.mount();
      await harness.waitFor((state) => state.snapshotDraft !== null);

      await harness.run((state) => {
        state.updateSelectedRepoConfig((repoConfig) => ({
          ...repoConfig,
          agentDefaults: {
            ...repoConfig.agentDefaults,
            // @ts-expect-error This negative test verifies that configured defaults require a runtime kind.
            spec: {
              providerId: "openai",
              modelId: "gpt-5",
              variant: "",
              profileId: "",
            },
          },
        }));
      });

      let didSave = true;
      await harness.run(async (state) => {
        didSave = await state.submit();
      });

      expect(didSave).toBe(false);
      expect(harness.getLatest().saveError).toBe(
        "spec agent default runtime kind is required when provider and model are configured.",
      );
      expect(saveSettingsSnapshot).toHaveBeenCalledTimes(0);
    } finally {
      await harness.unmount();
    }
  });
});
