import type { HostClient } from "@openducktor/host-client";
import { describe, expect, mock, test } from "bun:test";
import {
  DEFAULT_AGENT_RUNTIMES,
  diffSettingsSnapshot,
  type RepositoryGitProviderContext,
  type SettingsSnapshot,
  type SettingsSnapshotSaveResult,
  type RepoActions,
  type WorkspaceRecord,
} from "@openducktor/contracts";
import { QueryObserver } from "@tanstack/react-query";
import { renderHook } from "@testing-library/react";
import { createTestClientConnection } from "@openducktor/frontend-core/test-support/test-client-connection";
import { QueryProvider } from "@/test-utils/query-provider";
import { restoreAfterTestBody } from "@/test-utils/restore-after-test-body";
import {
  createGitProviderConfigFixture,
  createGitProviderContextFixture,
  createRepoSettingsConfigFixture,
  createSettingsSnapshotFixture,
  createWorkspaceRecordFixture,
  createWireTaskCardFixture,
  toWireTaskCard,
} from "@/test-utils/shared-test-fixtures";
import { checksQueryKeys } from "@openducktor/frontend-core/queries/checks";
import {
  repositoryGitProviderContextQueryKeys,
  repositoryGitProviderContextQueryOptions,
} from "@openducktor/frontend-core/queries/git-provider-context";
import { gitlabQueryKeys } from "@openducktor/frontend-core/queries/gitlab";
import { runtimeQueryKeys } from "@openducktor/frontend-core/queries/runtime";
import {
  usageReportQueryOptions,
  usageSourcesQueryOptions,
} from "@openducktor/frontend-core/queries/usage";
import {
  repoTaskDataQueryOptions,
  type RepoTaskData,
  taskQueryKeys,
} from "@openducktor/frontend-core/queries/tasks";
import {
  repoConfigQueryOptions,
  settingsSnapshotQueryOptions,
  workspaceQueryKeys,
  writeWorkspaceListToQuery,
} from "@openducktor/frontend-core/queries/workspace";
import { customAgentRolesQueryOptions } from "@openducktor/frontend-core/queries/workspace-sessions";
import { effectiveRepoConfigFixture } from "@openducktor/frontend-core/test-support/repo-config-fixture";
import { useWorkspaceRepositorySettings } from "@/state/queries/use-workspace-repository-settings";
import { useRepoSettingsOperations } from "./use-repo-settings-operations";
import {
  TEST_RUNNER_ID,
  testWorkspaceRecordCheckouts,
} from "@openducktor/frontend-core/test-support/runner-fixture";
import { SPEC_PLAN_BUILD_PROMPT_OVERRIDE_KEYS } from "@openducktor/workflows/test-support";

const savedResult = (workspaces: WorkspaceRecord[]): SettingsSnapshotSaveResult => ({
  type: "saved",
  shared: "saved",
  preferences: "saved",
  workspaces,
  runtimeApplications: [],
});

const workspace = (workspaceId = "repo-a", repoPath = `/${workspaceId}`) =>
  createWorkspaceRecordFixture({
    workspaceId,
    workspaceName: workspaceId,
    checkouts: testWorkspaceRecordCheckouts(repoPath),
  });

const mountOperations = (
  client: Partial<HostClient>,
  args: Partial<Parameters<typeof useRepoSettingsOperations>[0]> = {},
) => {
  const connection = createTestClientConnection({ client });
  const view = renderHook(
    () =>
      useRepoSettingsOperations({
        applyWorkspaceRecords: () => {},
        ...args,
      }),
    {
      wrapper: ({ children }) => <QueryProvider connection={connection}>{children}</QueryProvider>,
    },
  );
  const unmount = restoreAfterTestBody(view.unmount);
  return {
    ...view.result.current,
    queryClient: connection.queryClient,
    cleanup: async () => {
      unmount();
      await connection.dispose();
    },
  };
};

const settingsBeforeSave = () =>
  createSettingsSnapshotFixture({
    workspaces: {
      "repo-a": createRepoSettingsConfigFixture("repo-a", "/repo-a"),
      "repo-b": createRepoSettingsConfigFixture(
        "repo-b",
        "/repo-b",
        createGitProviderConfigFixture({ name: "repo-b" }),
      ),
    },
  });

const mountSettingsSave = (
  before: SettingsSnapshot,
  after: SettingsSnapshot,
  client: Partial<HostClient> = {},
) => {
  const { queryClient, saveSettingsSnapshot, cleanup } = mountOperations({
    workspaceSaveSettingsSnapshot: async () => savedResult([workspace()]),
    workspaceGetSettingsSnapshot: async (id) => (id === TEST_RUNNER_ID ? after : before),
    ...client,
  });
  const selected = workspaceQueryKeys.settingsSnapshot(TEST_RUNNER_ID);
  const server = workspaceQueryKeys.settingsSnapshot();
  const otherRunner = workspaceQueryKeys.settingsSnapshot(crypto.randomUUID());
  for (const key of [selected, server, otherRunner]) queryClient.setQueryData(key, before);

  const reads = {
    roles: customAgentRolesQueryOptions().queryKey,
    repo: workspaceQueryKeys.repoConfig("repo-a", TEST_RUNNER_ID),
    gitlab: gitlabQueryKeys.accounts("https://gitlab.example"),
    checks: checksQueryKeys.git(TEST_RUNNER_ID),
    definitions: runtimeQueryKeys.definitions(),
    discovery: runtimeQueryKeys.discovery(TEST_RUNNER_ID),
  };
  for (const key of Object.values(reads)) queryClient.setQueryData(key, []);
  return {
    queryClient,
    selected,
    server,
    otherRunner,
    expectStaleReads: (expected: string[]) => {
      for (const [name, key] of Object.entries(reads)) {
        expect(queryClient.getQueryState(key)?.isInvalidated, name).toBe(expected.includes(name));
      }
    },
    save: () =>
      saveSettingsSnapshot(diffSettingsSnapshot(before, after), undefined, TEST_RUNNER_ID),
    cleanup,
  };
};

const createRepoActions = (): RepoActions => ({
  items: [
    {
      id: "test",
      icon: "test",
      name: "Test",
      command: "bun test",
      runOnWorktreeCreate: true,
      waitBeforeAgentStart: true,
    },
  ],
  defaultActionId: "test",
});

const createRepoConfig = () =>
  effectiveRepoConfigFixture({
    workspaceId: "repo-a",
    workspaceName: "repo-a",
    checkouts: [{ runnerId: TEST_RUNNER_ID, checkout: { repoPath: "/repo-a" } }],
    branchPrefix: "codex/",
    hooks: { beforeWorktreeRemoval: ["b"] },
    actions: createRepoActions(),
    agentDefaults: {
      spec: { runtimeKind: "opencode", providerId: "openai", modelId: "gpt-5" },
      build: {
        runtimeKind: "opencode",
        providerId: "anthropic",
        modelId: "claude-4",
        variant: "v1",
      },
      qa: {
        runtimeKind: "opencode",
        providerId: "xai",
        modelId: "grok",
        profileId: "qa",
      },
    },
  });

describe("use-repo-settings-operations", () => {
  test("a favorite edit goes to its runner without loading settings and a failed edit preserves the cache", async () => {
    const target = {
      runnerId: crypto.randomUUID(),
      runtimeKind: "opencode" as const,
      providerId: "openai",
      modelId: "gpt-5",
    };
    const read = mock(async () => createSettingsSnapshotFixture());
    const { saveAgentModelFavorites, queryClient, cleanup } = mountOperations({
      workspaceGetSettingsSnapshot: read,
      workspaceUpdateAgentModelFavorites: async (change) => {
        if (!change.favorite) throw new Error("Could not save favorites");
        return [change.target];
      },
    });
    try {
      expect(await saveAgentModelFavorites({ target, favorite: true })).toEqual([target]);
      const prior = createSettingsSnapshotFixture({ agentModelFavorites: [target] });
      const key = workspaceQueryKeys.settingsSnapshot();
      queryClient.setQueryData(key, prior);
      await expect(saveAgentModelFavorites({ target, favorite: false })).rejects.toThrow(
        "Could not save favorites",
      );
      expect(queryClient.getQueryData(key)).toEqual(prior);
      expect(read).not.toHaveBeenCalled();
    } finally {
      await cleanup();
    }
  });

  test("loads the selected runner's settings into normalized form values", async () => {
    const workspaceGetRepoConfig = mock(async () => createRepoConfig());
    const connection = createTestClientConnection({
      client: { workspaceGetRepoConfig, workspaceGetGitProviderContext: async () => null },
    });
    const view = renderHook(
      () =>
        useWorkspaceRepositorySettings({ activeWorkspaceId: "repo-a", runnerId: TEST_RUNNER_ID }),
      {
        wrapper: ({ children }) => (
          <QueryProvider connection={connection}>{children}</QueryProvider>
        ),
      },
    );
    const unmount = restoreAfterTestBody(view.unmount);
    try {
      const loaded = await view.result.current.loadRepoSettings();
      expect(workspaceGetRepoConfig).toHaveBeenCalledWith("repo-a", TEST_RUNNER_ID);
      expect(loaded).toEqual({
        worktreeBasePath: "",
        branchPrefix: "codex/",
        defaultModel: null,
        defaultTargetBranch: { remote: "origin", branch: "main" },
        beforeWorktreeRemovalHooks: ["b"],
        actions: createRepoActions(),
        worktreeCopyPaths: [],
        agentDefaults: {
          spec: {
            runtimeKind: "opencode",
            providerId: "openai",
            modelId: "gpt-5",
            variant: "",
            profileId: "",
          },
          planner: null,
          build: {
            runtimeKind: "opencode",
            providerId: "anthropic",
            modelId: "claude-4",
            variant: "v1",
            profileId: "",
          },
          qa: {
            runtimeKind: "opencode",
            providerId: "xai",
            modelId: "grok",
            variant: "",
            profileId: "qa",
          },
        },
      });
    } finally {
      unmount();
      await connection.dispose();
    }
  });

  test("saves prompt and checkout edits together and publishes the runner's normalized path", async () => {
    const prompts = (scope: "global" | "repo") =>
      Object.fromEntries(
        SPEC_PLAN_BUILD_PROMPT_OVERRIDE_KEYS.map((id) => [
          id,
          { template: `${scope} ${id}`, baseVersion: 1, enabled: scope === "global" },
        ]),
      );
    const before = settingsBeforeSave();
    const draft = structuredClone(before);
    draft.globalPromptOverrides = prompts("global");
    draft.chat.steerMessagesByDefault = !before.chat.steerMessagesByDefault;
    draft.chat.composerPredictions = !before.chat.composerPredictions;
    draft.autopilot.alwaysStartQaReviewsFresh = !before.autopilot.alwaysStartQaReviewsFresh;
    const repo = draft.workspaces["repo-a"]!;
    repo.promptOverrides = prompts("repo");
    repo.checkouts[0]!.checkout!.repoPath = "/repo-a-link";
    const saved = structuredClone(draft);
    saved.workspaces["repo-a"]!.checkouts[0]!.checkout!.repoPath = "/canonical-repo-a";
    const workspaces = [workspace("repo-a", "/canonical-repo-a")];
    const applyWorkspaceRecords = mock(() => {});
    const save = mock(async () => savedResult(workspaces));
    const { queryClient, saveSettingsSnapshot, cleanup } = mountOperations(
      {
        workspaceSaveSettingsSnapshot: save,
        workspaceGetSettingsSnapshot: async () => saved,
      },
      { applyWorkspaceRecords },
    );
    try {
      const key = workspaceQueryKeys.settingsSnapshot(TEST_RUNNER_ID);
      queryClient.setQueryData(key, before);
      await saveSettingsSnapshot(diffSettingsSnapshot(before, draft), "reviewed", TEST_RUNNER_ID);
      expect(save).toHaveBeenCalledTimes(1);
      expect(save).toHaveBeenCalledWith(
        {
          global: {
            chat: {
              steerMessagesByDefault: draft.chat.steerMessagesByDefault,
              composerPredictions: draft.chat.composerPredictions,
            },
            globalPromptOverrides: { create: draft.globalPromptOverrides },
          },
          autopilot: { alwaysStartQaReviewsFresh: draft.autopilot.alwaysStartQaReviewsFresh },
          workspaces: {
            "repo-a": {
              checkout: {
                runnerId: TEST_RUNNER_ID,
                expectedRepoPath: "/repo-a",
                repoPath: "/repo-a-link",
              },
              promptOverrides: { create: repo.promptOverrides },
            },
          },
        },
        "reviewed",
        TEST_RUNNER_ID,
      );
      expect(applyWorkspaceRecords).toHaveBeenCalledWith(workspaces);
      expect(queryClient.getQueryData(key)).toEqual(saved);
    } finally {
      await cleanup();
    }
  });

  test("a retention change replaces a pending task read and marks a closed workspace stale", async () => {
    const started = Promise.withResolvers<void>();
    const old = Promise.withResolvers<Awaited<ReturnType<HostClient["tasksList"]>>>();
    const refreshedTasks = [createWireTaskCardFixture({ title: "New retention" })];
    const tasksList = mock(async () => refreshedTasks).mockImplementationOnce(() => {
      started.resolve();
      return old.promise;
    });
    const run = mountSettingsSave(
      createSettingsSnapshotFixture(),
      createSettingsSnapshotFixture({ kanban: { doneVisibleDays: 7 } }),
      { tasksList },
    );
    const options = repoTaskDataQueryOptions({ workspaceId: "repo-a" });
    const closed = taskQueryKeys.repoData({ workspaceId: "repo-b" });
    const { queryClient } = run;
    try {
      queryClient.setQueryData(closed, { tasks: [] });
      const pending = queryClient.prefetchQuery(options);
      await started.promise;
      await run.save();
      const tasks = () =>
        queryClient.getQueryData<RepoTaskData>(options.queryKey)?.tasks.map(toWireTaskCard);
      expect(tasks()).toEqual(refreshedTasks);
      expect(queryClient.getQueryState(closed)?.isInvalidated).toBe(true);
      old.resolve([createWireTaskCardFixture({ title: "Old retention" })]);
      await pending;
      expect(tasks()).toEqual(refreshedTasks);
    } finally {
      old.resolve([]);
      await run.cleanup();
    }
  });

  test("a failed refresh on the rebound workspace preserves the save and refreshes the other open workspace", async () => {
    const before = settingsBeforeSave();
    const after = structuredClone(before);
    after.kanban.doneVisibleDays = 7;
    after.workspaces["repo-a"]!.checkouts[0]!.checkout!.repoPath = "/moved";
    const open = [workspace("repo-a", "/moved"), { ...workspace("repo-b"), isActive: false }];
    const refreshed = [createWireTaskCardFixture({ title: "New retention" })];
    const run = mountSettingsSave(before, after, {
      workspaceSaveSettingsSnapshot: async () => savedResult(open),
      tasksList: async ({ workspaceId }) => {
        if (workspaceId === "repo-a") throw new Error("Task refresh failed");
        return refreshed;
      },
    });
    try {
      const current = taskQueryKeys.repoData({ workspaceId: "repo-a" });
      const other = taskQueryKeys.repoData({ workspaceId: "repo-b" });
      run.queryClient.setQueryData(current, { tasks: [] });
      run.queryClient.setQueryData(other, { tasks: [] });
      const result = await run.save();
      expect(result).toMatchObject({ type: "saved", refreshError: null });
      expect(run.queryClient.getQueryData(run.selected)).toEqual(after);
      expect(run.queryClient.getQueryState(current)).toMatchObject({
        error: { message: "Task refresh failed" },
        status: "error",
      });
      expect(run.queryClient.getQueryData<RepoTaskData>(other)?.tasks.map(toWireTaskCard)).toEqual(
        refreshed,
      );
    } finally {
      await run.cleanup();
    }
  });

  test.each([
    { type: "saved", cached: false },
    { type: "saved", cached: true },
    { type: "partial", cached: true },
  ] as const)(
    "reports a reload failure after a $type result and preserves the previous snapshot (cached $cached)",
    async ({ type, cached }) => {
      const workspaces = [workspace()];
      const applyWorkspaceRecords = mock((records: WorkspaceRecord[]) => {
        writeWorkspaceListToQuery(queryClient, records);
      });
      const { queryClient, saveSettingsSnapshot, cleanup } = mountOperations(
        {
          workspaceSaveSettingsSnapshot: async () => ({
            ...(type === "saved"
              ? { type, preferences: "saved" as const }
              : { type, preferences: { message: "Preferences could not be written." } }),
            shared: "saved",
            workspaces,
            runtimeApplications: [
              { kind: "opencode", effect: "replace", outcome: "failed", message: "missing binary" },
            ],
          }),
          workspaceGetSettingsSnapshot: async () => {
            throw new Error("Settings could not reload.");
          },
        },
        { applyWorkspaceRecords },
      );
      try {
        const initial = createSettingsSnapshotFixture();
        const key = workspaceQueryKeys.settingsSnapshot();
        if (cached) queryClient.setQueryData(key, initial);
        const outcome = await saveSettingsSnapshot({
          global: { git: { defaultMergeMethod: "squash" }, chat: { steerMessagesByDefault: true } },
        });
        expect(outcome).toMatchObject({
          type,
          refreshError: "Settings could not reload.",
          runtimeApplications: [{ kind: "opencode", outcome: "failed" }],
        });
        if (type === "partial")
          expect(outcome).toHaveProperty(
            "preferences.message",
            "Preferences could not be written.",
          );
        expect(applyWorkspaceRecords).toHaveBeenCalledWith(workspaces);
        expect(queryClient.getQueryData(workspaceQueryKeys.list())).toEqual(workspaces);
        expect(queryClient.getQueryState(key)).toMatchObject({
          data: cached ? initial : undefined,
          error: { message: "Settings could not reload." },
          isInvalidated: true,
        });
      } finally {
        await cleanup();
      }
    },
  );

  test("cancels the older read and publishes saved preferences to mounted observers", async () => {
    const initial = createSettingsSnapshotFixture();
    const saved = createSettingsSnapshotFixture({
      chat: { steerMessagesByDefault: !initial.chat.steerMessagesByDefault },
      system: { preferredOpenInToolId: "zed" },
    });
    const oldRead = Promise.withResolvers<SettingsSnapshot>();
    const refresh = Promise.withResolvers<SettingsSnapshot>();
    const refreshStarted = Promise.withResolvers<void>();
    const { queryClient, saveSettingsSnapshot, cleanup } = mountOperations({
      workspaceGetSettingsSnapshot: mock(() => {
        refreshStarted.resolve();
        return refresh.promise;
      }).mockImplementationOnce(() => oldRead.promise),
      workspaceSaveSettingsSnapshot: async () => savedResult([]),
    });
    const options = settingsSnapshotQueryOptions();
    queryClient.setQueryData(options.queryKey, initial);
    const observer = new QueryObserver(queryClient, options);
    const unsubscribe = observer.subscribe(() => {});
    try {
      const pendingRead = queryClient.prefetchQuery({ ...options, staleTime: 0 });
      const save = saveSettingsSnapshot(diffSettingsSnapshot(initial, saved));
      await refreshStarted.promise;
      oldRead.resolve({ ...initial, theme: "dark" });
      await pendingRead;
      expect(observer.getCurrentResult().data).toEqual(initial);
      refresh.resolve(saved);
      await save;
      expect(observer.getCurrentResult().data).toEqual(saved);
    } finally {
      oldRead.resolve(initial);
      refresh.resolve(saved);
      unsubscribe();
      await cleanup();
    }
  });

  test("keeps the previous settings when a runtime change requires a new review", async () => {
    const before = createSettingsSnapshotFixture();
    const run = mountSettingsSave(
      before,
      createSettingsSnapshotFixture({
        chat: { steerMessagesByDefault: !before.chat.steerMessagesByDefault },
      }),
      {
        workspaceSaveSettingsSnapshot: async () => ({
          type: "runtime_impact_changed",
          impact: { confirmation: "changed", kinds: [], workspaces: [] },
        }),
      },
    );
    try {
      const result = await run.save();
      expect(result).toMatchObject({
        type: "runtime_impact_changed",
        impact: { confirmation: "changed" },
      });
      expect(run.queryClient.getQueryData(run.selected)).toEqual(before);
      expect(run.queryClient.getQueryState(run.server)?.isInvalidated).toBe(false);
    } finally {
      await run.cleanup();
    }
  });

  test.each([
    { change: "theme", edit: { theme: "dark" }, stale: [] },
    {
      change: "custom roles",
      edit: { customAgentRoles: [{ id: "reviewer", name: "Reviewer", systemPrompt: "Review." }] },
      stale: ["roles"],
    },
    {
      change: "agent runtimes",
      edit: {
        agentRuntimes: {
          ...DEFAULT_AGENT_RUNTIMES,
          codex: { ...DEFAULT_AGENT_RUNTIMES.codex, enabled: true },
        },
      },
      stale: ["checks", "definitions"],
    },
  ] satisfies { change: string; edit: Partial<SettingsSnapshot>; stale: string[] }[])(
    "saving $change refreshes only the selected snapshot and marks dependent reads stale",
    async ({ edit, stale }) => {
      const before = settingsBeforeSave();
      const after = { ...before, ...edit };
      const run = mountSettingsSave(before, after);
      try {
        await run.save();
        expect(run.queryClient.getQueryData(run.selected)).toEqual(after);
        expect(run.queryClient.getQueryState(run.selected)?.isInvalidated).toBe(false);
        for (const key of [run.server, run.otherRunner]) {
          expect(run.queryClient.getQueryState(key)?.isInvalidated).toBe(true);
        }
        run.expectStaleReads(stale);
      } finally {
        await run.cleanup();
      }
    },
  );

  test("a save does not wait for the snapshot of another runner that hangs", async () => {
    const before = settingsBeforeSave();
    const after = { ...before, theme: "dark" as const };
    const reads: (string | undefined)[] = [];
    const run = mountSettingsSave(before, after, {
      workspaceGetSettingsSnapshot: async (id) => {
        reads.push(id);
        if (id && id !== TEST_RUNNER_ID) return new Promise(() => {});
        return after;
      },
    });
    const stops = [run.server, run.otherRunner].map((queryKey) =>
      new QueryObserver(run.queryClient, {
        ...settingsSnapshotQueryOptions(queryKey === run.server ? null : queryKey.at(-1)),
        staleTime: Infinity,
      }).subscribe(() => {}),
    );
    try {
      await run.save();
      // The shell shows the saved settings when the save ends. The other runner reads on.
      expect(run.queryClient.getQueryData(run.server)).toEqual(after);
      expect(reads).toEqual([TEST_RUNNER_ID, undefined, run.otherRunner.at(-1)]);
    } finally {
      for (const stop of stops) stop();
      await run.cleanup();
    }
  });

  test("saving a repository action refreshes mounted config and keeps provider data", async () => {
    const before = settingsBeforeSave();
    const after = structuredClone(before);
    after.workspaces["repo-a"]!.actions = createRepoActions();
    const run = mountSettingsSave(before, after, {
      workspaceGetRepoConfig: async () => createRepoConfig(),
    });
    const options = repoConfigQueryOptions("repo-a");
    const providerKey = repositoryGitProviderContextQueryKeys.repo({ workspaceId: "repo-a" });
    const context = createGitProviderContextFixture();
    run.queryClient.setQueryData(providerKey, context);
    run.queryClient.setQueryData(options.queryKey, {
      ...createRepoConfig(),
      actions: { items: [], defaultActionId: null },
    });
    const observer = new QueryObserver(run.queryClient, options);
    const unsubscribe = observer.subscribe(() => {});
    try {
      expect(observer.getCurrentResult().data?.actions.items).toEqual([]);
      await run.save();
      expect(observer.getCurrentResult().data?.actions).toEqual(createRepoActions());
      run.expectStaleReads(["repo"]);
      expect(run.queryClient.getQueryData(providerKey)).toEqual(context);
    } finally {
      unsubscribe();
      await run.cleanup();
    }
  });

  test("a provider change clears only the affected context and lets the save finish before its new read", async () => {
    const before = settingsBeforeSave();
    const after = structuredClone(before);
    after.workspaces["repo-b"]!.git.provider = createGitProviderConfigFixture({ name: "renamed" });
    const refresh = Promise.withResolvers<RepositoryGitProviderContext>();
    const run = mountSettingsSave(before, after, {
      workspaceGetGitProviderContext: () => refresh.promise,
    });
    const context = createGitProviderContextFixture();
    const unchanged = repositoryGitProviderContextQueryKeys.repo({ workspaceId: "repo-a" });
    const changed = repositoryGitProviderContextQueryOptions({ workspaceId: "repo-b" });
    run.queryClient.setQueryData(unchanged, context);
    run.queryClient.setQueryData(changed.queryKey, context);
    const observer = new QueryObserver(run.queryClient, changed);
    const unsubscribe = observer.subscribe(() => {});
    try {
      await run.save();
      expect(observer.getCurrentResult()).toMatchObject({ isFetching: true, data: undefined });
      expect(run.queryClient.getQueryData(unchanged)).toEqual(context);
      run.expectStaleReads(["repo", "gitlab"]);
    } finally {
      refresh.resolve(context);
      unsubscribe();
      await run.cleanup();
    }
  });

  test("propagates a host save failure without touching the cache", async () => {
    const before = settingsBeforeSave();
    const run = mountSettingsSave(
      before,
      { ...before, theme: "dark" },
      {
        workspaceSaveSettingsSnapshot: async () => {
          throw new Error("host save failed");
        },
      },
    );
    try {
      await expect(run.save()).rejects.toThrow("host save failed");
      for (const key of [run.selected, run.server, run.otherRunner]) {
        expect(run.queryClient.getQueryData(key)).toEqual(before);
        expect(run.queryClient.getQueryState(key)?.isInvalidated).toBe(false);
      }
      run.expectStaleReads([]);
    } finally {
      await run.cleanup();
    }
  });

  test("refreshes usage filters for the saved runner and clears reports when a runtime is disabled", async () => {
    const baselineRuntimes = structuredClone(DEFAULT_AGENT_RUNTIMES);
    baselineRuntimes.codex = {
      ...baselineRuntimes.codex,
      enabled: true,
      executablePath: "/bin/codex",
    };
    const baseline = createSettingsSnapshotFixture({ agentRuntimes: baselineRuntimes });
    const nextRuntimes = structuredClone(baselineRuntimes);
    nextRuntimes.codex = { ...nextRuntimes.codex, enabled: false };
    const next = createSettingsSnapshotFixture({ agentRuntimes: nextRuntimes });

    const run = mountSettingsSave(baseline, next, { usageSourcesList: async () => [] });
    try {
      const sources = usageSourcesQueryOptions(TEST_RUNNER_ID);
      run.queryClient.setQueryData(sources.queryKey, [
        { id: "codex", runtimeKind: "codex", runtimeProfileNames: ["Work"] },
      ]);
      const usageKey = usageReportQueryOptions({ range: { kind: "last_30_days" }, runtime: null }, [
        "codex",
      ]).queryKey;
      run.queryClient.setQueryData(usageKey, {
        report: null,
        incomplete: true,
        contributors: [],
        missing: [],
      });
      await run.save();
      expect(run.queryClient.getQueryData(usageKey)).toBeUndefined();
      expect(await run.queryClient.fetchQuery(sources)).toEqual([]);
    } finally {
      await run.cleanup();
    }
  });
});
