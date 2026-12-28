import { describe, expect, mock, test } from "bun:test";
import type { EffectiveRepoConfig, RepositoryGitProviderContext } from "@openducktor/contracts";
import { createTestClientConnection } from "@openducktor/frontend-core/test-support/test-client-connection";
import { createHookHarness as createSharedHookHarness } from "@openducktor/frontend-core/test-support/react-hook-harness";
import { createGitProviderContextFixture } from "@/test-utils/shared-test-fixtures";
import { QueryProvider } from "@/test-utils/query-provider";
import {
  GIT_PROVIDER_READ,
  readFailureId,
  useReadFailureDismissalStore,
} from "@/features/git-notices/read-failure-dismissals";
import { useWorkspaceRepositorySettings } from "./use-workspace-repository-settings";
import { TEST_RUNNER_ID } from "@openducktor/frontend-core/test-support/runner-fixture";

type HookArgs = Parameters<typeof useWorkspaceRepositorySettings>[0];

const createRepoConfig = (overrides: Partial<EffectiveRepoConfig> = {}): EffectiveRepoConfig => ({
  workspaceId: "repo",
  blockedSharedSettings: null,
  workspaceName: "Repo",
  environment: {},
  checkouts: [
    { runnerId: TEST_RUNNER_ID, checkout: { repoPath: "/repo", worktreeBasePath: "/worktrees" } },
  ],
  branchPrefix: "codex/",
  defaultTargetBranch: { remote: "origin", branch: "main" },
  git: {},
  hooks: { beforeWorktreeRemoval: [] },
  actions: { items: [], defaultActionId: null },
  worktreeCopyPaths: [],
  promptOverrides: {},
  promptAppends: {},
  agentStudioState: { openTaskIds: [] },
  agentDefaults: {},
  ...overrides,
});

const createRepoConfigHost = (
  loadRepoConfig: (workspaceId: string) => Promise<EffectiveRepoConfig> = async () =>
    createRepoConfig(),
  loadProviderContext: (
    scope: import("@openducktor/contracts").WorkspaceProviderScope,
  ) => Promise<RepositoryGitProviderContext> = async () => null,
) => ({
  workspaceGetRepoConfig: mock(loadRepoConfig),
  workspaceGetGitProviderContext: mock(loadProviderContext),
});

const createHookHarness = (
  initialProps: HookArgs,
  hostClient: ReturnType<typeof createRepoConfigHost>,
) => {
  const connection = createTestClientConnection({ client: hostClient });
  return createSharedHookHarness(useWorkspaceRepositorySettings, initialProps, {
    wrapper: ({ children }) => <QueryProvider connection={connection}>{children}</QueryProvider>,
  });
};

describe("useWorkspaceRepositorySettings", () => {
  test("exposes repo settings loading while the canonical config query is pending", async () => {
    const config = Promise.withResolvers<EffectiveRepoConfig>();
    const hostClient = createRepoConfigHost(() => config.promise);
    const harness = createHookHarness(
      {
        runnerId: TEST_RUNNER_ID,
        activeWorkspaceId: "workspace-repo",
      },
      hostClient,
    );

    await harness.mount();

    expect(harness.getLatest()).toMatchObject({
      repoSettings: null,
      isLoadingRepoSettings: true,
    });

    config.resolve(createRepoConfig());
    await harness.waitFor((state) => state.repoSettings !== null);

    expect(harness.getLatest().isLoadingRepoSettings).toBe(false);

    await harness.unmount();
  });

  test("loads repo settings from the canonical repo config query", async () => {
    const hostClient = createRepoConfigHost();
    const harness = createHookHarness(
      {
        runnerId: TEST_RUNNER_ID,
        activeWorkspaceId: "workspace-repo",
      },
      hostClient,
    );

    await harness.mount();
    await harness.waitFor((state) => state.repoSettings !== null);

    expect(hostClient.workspaceGetRepoConfig).toHaveBeenCalledWith(
      "workspace-repo",
      TEST_RUNNER_ID,
    );
    expect(harness.getLatest().repoSettings).toEqual({
      worktreeBasePath: "/worktrees",
      branchPrefix: "codex/",
      defaultModel: null,
      defaultTargetBranch: { remote: "origin", branch: "main" },
      beforeWorktreeRemovalHooks: [],
      actions: { items: [], defaultActionId: null },
      worktreeCopyPaths: [],
      agentDefaults: {
        spec: null,
        planner: null,
        build: null,
        qa: null,
      },
    });

    await harness.unmount();
  });

  test.each([
    ["no configured provider", null],
    ["healthy GitHub", createGitProviderContextFixture()],
  ])("loads %s context through its repository query", async (_label, context) => {
    const hostClient = createRepoConfigHost(undefined, async () => context);
    const harness = createHookHarness(
      {
        runnerId: TEST_RUNNER_ID,
        activeWorkspaceId: "workspace-repo",
      },
      hostClient,
    );

    await harness.mount();
    await harness.waitFor((state) => state.gitProvider.context !== undefined);

    expect(hostClient.workspaceGetGitProviderContext).toHaveBeenCalledWith(
      { workspaceId: "workspace-repo", targetRunnerId: TEST_RUNNER_ID },
      { signal: expect.any(AbortSignal) },
    );
    expect(harness.getLatest().gitProvider.context).toEqual(context);

    await harness.unmount();
  });

  test("keeps pending, failed, and valid null provider reads distinct and supports retry", async () => {
    const pendingContext = Promise.withResolvers<RepositoryGitProviderContext>();
    const loadProviderContext = mock(() => pendingContext.promise);
    const hostClient = createRepoConfigHost(undefined, loadProviderContext);
    const harness = createHookHarness(
      {
        runnerId: TEST_RUNNER_ID,
        activeWorkspaceId: "workspace-repo",
      },
      hostClient,
    );

    await harness.mount();

    expect(harness.getLatest().gitProvider).toMatchObject({
      context: undefined,
      error: null,
    });

    pendingContext.reject(new Error("provider context read failed"));
    await harness.waitFor((state) => state.gitProvider.error !== null);

    expect(harness.getLatest().gitProvider.context).toBeUndefined();
    expect(harness.getLatest().gitProvider.error?.message).toBe("provider context read failed");

    loadProviderContext.mockImplementationOnce(async () => null);
    harness.getLatest().gitProvider.retry();
    await harness.waitFor((state) => state.gitProvider.context === null);

    expect(harness.getLatest().gitProvider.error).toBeNull();
    expect(loadProviderContext).toHaveBeenCalledTimes(2);

    await harness.unmount();
  });

  test("keeps cached provider data visible when a refresh fails", async () => {
    const context = createGitProviderContextFixture();
    let refreshFails = false;
    const loadProviderContext = mock(async () => {
      if (refreshFails) {
        throw new Error("provider context refresh failed");
      }
      return context;
    });
    const hostClient = createRepoConfigHost(undefined, loadProviderContext);
    const harness = createHookHarness(
      {
        runnerId: TEST_RUNNER_ID,
        activeWorkspaceId: "workspace-repo",
      },
      hostClient,
    );

    await harness.mount();
    await harness.waitFor((state) => state.gitProvider.context !== undefined);

    refreshFails = true;
    harness.getLatest().gitProvider.retry();
    await harness.waitFor((state) => state.gitProvider.error !== null);

    expect(harness.getLatest().gitProvider.context).toEqual(context);
    expect(harness.getLatest().gitProvider.error?.message).toBe("provider context refresh failed");

    await harness.unmount();
  });

  test("loads fresh provider context for an approval request", async () => {
    const cachedContext = createGitProviderContextFixture();
    const freshContext = createGitProviderContextFixture({ available: false });
    const loadProviderContext = mock(async () => cachedContext);
    const hostClient = createRepoConfigHost(undefined, loadProviderContext);
    const harness = createHookHarness(
      {
        runnerId: TEST_RUNNER_ID,
        activeWorkspaceId: "workspace-repo",
      },
      hostClient,
    );

    await harness.mount();
    await harness.waitFor((state) => state.gitProvider.context !== undefined);
    loadProviderContext.mockImplementationOnce(async () => freshContext);

    await expect(harness.getLatest().gitProvider.load()).resolves.toEqual(freshContext);
    expect(loadProviderContext).toHaveBeenCalledTimes(2);

    await harness.unmount();
  });

  test("resets settings when active repo becomes null", async () => {
    const hostClient = createRepoConfigHost();
    const harness = createHookHarness(
      {
        runnerId: TEST_RUNNER_ID,
        activeWorkspaceId: "workspace-repo",
      },
      hostClient,
    );

    await harness.mount();
    await harness.waitFor((state) => state.repoSettings !== null);
    expect(hostClient.workspaceGetGitProviderContext).toHaveBeenCalledTimes(1);

    await harness.update({ runnerId: TEST_RUNNER_ID, activeWorkspaceId: null });

    expect(harness.getLatest().repoSettings).toBeNull();
    expect(hostClient.workspaceGetGitProviderContext).toHaveBeenCalledTimes(1);

    await harness.unmount();
  });

  test("switches to the next repository key instead of reusing stale derived state", async () => {
    const hostClient = createRepoConfigHost(async (workspaceId) =>
      createRepoConfig({
        workspaceId,
        workspaceName: workspaceId === "workspace-a" ? "Repo A" : "Repo B",
        checkouts: [
          {
            runnerId: TEST_RUNNER_ID,
            checkout: {
              repoPath: workspaceId === "workspace-a" ? "/repo-a" : "/repo-b",
              worktreeBasePath: workspaceId === "workspace-a" ? "/worktrees/a" : "/worktrees/b",
            },
          },
        ],
        branchPrefix: workspaceId === "workspace-a" ? "feature-a/" : "feature-b/",
      }),
    );

    const harness = createHookHarness(
      {
        runnerId: TEST_RUNNER_ID,
        activeWorkspaceId: "workspace-a",
      },
      hostClient,
    );

    await harness.mount();
    await harness.waitFor((state) => state.repoSettings?.branchPrefix === "feature-a/");

    await harness.update({
      runnerId: TEST_RUNNER_ID,
      activeWorkspaceId: "workspace-b",
    });
    await harness.waitFor((state) => state.repoSettings?.branchPrefix === "feature-b/");

    expect(hostClient.workspaceGetRepoConfig).toHaveBeenCalledWith("workspace-a", TEST_RUNNER_ID);
    expect(hostClient.workspaceGetRepoConfig).toHaveBeenCalledWith("workspace-b", TEST_RUNNER_ID);
    expect(harness.getLatest().repoSettings?.worktreeBasePath).toBe("/worktrees/b");

    await harness.unmount();
  });

  test("keeps a failed provider read on screen while it runs again, only for its checkout", async () => {
    const first = { activeWorkspaceId: "workspace-a", runnerId: TEST_RUNNER_ID };
    const retry = Promise.withResolvers<RepositoryGitProviderContext>();
    let reads = 0;
    const hostClient = createRepoConfigHost(undefined, async (scope) => {
      if (scope.workspaceId === "workspace-b" || scope.targetRunnerId === "other-runner")
        return new Promise(() => {});
      reads += 1;
      if (reads === 1) throw new Error("Timed out after 15000ms");
      return retry.promise;
    });
    const harness = createHookHarness(first, hostClient);
    await harness.mount();
    await harness.waitFor((state) => state.gitProvider.error !== null);

    await harness.run((state) => state.gitProvider.retry());
    await harness.waitFor(() => reads === 2);
    expect(harness.getLatest().gitProvider.error?.message).toBe("Timed out after 15000ms");

    await harness.update({ ...first, runnerId: "other-runner" });
    expect(harness.getLatest().gitProvider.error).toBeNull();
    await harness.update({ ...first, activeWorkspaceId: "workspace-b" });
    expect(harness.getLatest().gitProvider.error).toBeNull();

    await harness.update(first);
    await harness.run(() => retry.resolve(createGitProviderContextFixture()));
    await harness.waitFor((state) => state.gitProvider.context != null);
    expect(harness.getLatest().gitProvider.error).toBeNull();
    await harness.unmount();
  });

  test("ends the dismissal of a provider failure when the provider works again", async () => {
    const workspaceId = "workspace-dismissal";
    const id = readFailureId(workspaceId, GIT_PROVIDER_READ);
    const dismissedText = () => useReadFailureDismissalStore.getState().texts[id];
    let available = false;
    const hostClient = createRepoConfigHost(undefined, async () =>
      createGitProviderContextFixture({ available }),
    );
    const harness = createHookHarness(
      { activeWorkspaceId: workspaceId, runnerId: TEST_RUNNER_ID },
      hostClient,
    );
    await harness.mount();
    await harness.waitFor((state) => state.gitProvider.context != null);
    await harness.run(() =>
      useReadFailureDismissalStore.getState().setDismissed(id, "Sign in to GitHub CLI."),
    );

    await harness.run(async (state) => void (await state.gitProvider.load()));
    expect(dismissedText()).toBe("Sign in to GitHub CLI.");

    available = true;
    await harness.run(async (state) => void (await state.gitProvider.load()));
    await harness.waitFor((state) => state.gitProvider.context?.health.available === true);
    expect(dismissedText()).toBeUndefined();
    await harness.unmount();
  });
});
